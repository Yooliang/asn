import { AsnWebNameGate } from '../../parts/web-name-gate.mjs'
import { plainMessage } from '../../lib/notice/plain-errors.mjs'

export function webNameApi(auth) {
  return {
    setAccountName: async name => {
      try { return await auth.setAccountName(name) } catch (e) {
        console.info('[ASN] 網頁取名字沒成功', String(e?.message ?? e))
        throw new Error(plainMessage(e))
      }
    },
  }
}

export function mountWebName({ auth, finish, vue = globalThis.Vue } = {}) {
  return new Promise(resolve => {
    const host = globalThis.document.createElement('div')
    host.id = 'web-name'
    globalThis.document.body.appendChild(host)
    const root = globalThis.document.getElementById('app')
    if (root) root.style.display = 'none'
    let app = null
    let closed = false
    const close = async () => {
      if (closed) return
      closed = true
      const status = await auth.status().catch(e => { console.info('[ASN] 取名畫面收尾時讀不到登入狀態', String(e?.message ?? e)); return null })
      const signedIn = status?.signed_in === true
      if (signedIn) {
        try { await finish() } catch (e) { console.info('[ASN] 網頁取名字的旗標沒存下來', String(e?.message ?? e)) }
      }
      app?.unmount()
      host.remove()
      if (root) {
        root.setAttribute('v-cloak', '')
        root.style.display = ''
      }
      resolve(signedIn)
    }
    const props = { api: webNameApi(auth), onDone: close, onSkip: close }
    app = vue.createApp({ render: () => vue.h(AsnWebNameGate, props) })
    app.mount(host)
    if (root && host.firstElementChild) root.removeAttribute('v-cloak')
  })
}
