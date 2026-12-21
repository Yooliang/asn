import { AsnWebLoginGate } from '../../parts/web-login-gate.mjs'
import { authApi } from '../../lib/core/tauri.mjs'

export async function mountWebLogin({ doc = document, vue = globalThis.Vue, auth = authApi } = {}) {
  const status = await auth.status()
  const host = doc.createElement('div')
  host.id = 'web-login'
  doc.body.appendChild(host)
  const props = { notice: status?.notice ?? '', failure: status?.failure ?? '', start: key => auth.login(key) }
  const app = vue.createApp({ render: () => vue.h(AsnWebLoginGate, props) })
  app.mount(host)
  return app
}
