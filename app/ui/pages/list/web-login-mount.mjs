import { AsnWebLoginGate } from '../../parts/web-login-gate.mjs'
import { authApi } from '../../lib/core/tauri.mjs'

export async function mountWebLogin({ doc = document, vue = globalThis.Vue, auth = authApi } = {}) {
  const status = await auth.status()
  const host = doc.createElement('div')
  host.id = 'web-login'
  doc.body.appendChild(host)
  const app = vue.createApp({
    components: { AsnWebLoginGate },
    setup: () => ({ notice: status?.notice ?? '', failure: status?.failure ?? '', start: key => auth.login(key) }),
    template: `<asn-web-login-gate :notice="notice" :failure="failure" :start="start"></asn-web-login-gate>`,
  })
  app.mount(host)
  return app
}
