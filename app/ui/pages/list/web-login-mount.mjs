import { AsnWebLoginGate } from '../../parts/web-login-gate.mjs'
import { authApi } from '../../lib/core/tauri.mjs'

export async function mountWebLogin({ vue = globalThis.Vue, auth = authApi } = {}) {
  if (globalThis.document.getElementById('web-login')) return null
  const status = await auth.status()
  if (globalThis.document.getElementById('web-login')) return null
  const host = globalThis.document.createElement('div')
  host.id = 'web-login'
  globalThis.document.body.appendChild(host)
  const root = globalThis.document.getElementById('app')
  if (root) root.style.display = 'none'
  const props = { notice: status?.notice ?? '', failure: status?.failure ?? '', start: key => auth.login(key) }
  const app = vue.createApp({ render: () => vue.h(AsnWebLoginGate, props) })
  app.mount(host)
  if (root && host.firstElementChild) root.removeAttribute('v-cloak')
  else if (root) console.warn('[ASN] 登入卡片沒有畫出來，保留「畫面載入失敗」提示')
  return app
}

export async function mountWebLoginIfSignedOut({ auth = authApi, mount = mountWebLogin } = {}) {
  const status = await auth.status()
  if (status?.signed_in === false) await mount()
}
