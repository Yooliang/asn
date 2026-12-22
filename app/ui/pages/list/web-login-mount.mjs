import { AsnWebLoginGate } from '../../parts/web-login-gate.mjs'
import { authApi } from '../../lib/core/tauri.mjs'

export async function mountWebLogin({ vue = globalThis.Vue, auth = authApi } = {}) {
  if (globalThis.document.getElementById('web-login')) return null
  const status = await auth.status()
  const host = globalThis.document.createElement('div')
  host.id = 'web-login'
  globalThis.document.body.appendChild(host)
  const root = globalThis.document.getElementById('app')
  if (root) {
    root.style.display = 'none'
    root.removeAttribute('v-cloak')
  }
  const props = { notice: status?.notice ?? '', failure: status?.failure ?? '', start: key => auth.login(key) }
  const app = vue.createApp({ render: () => vue.h(AsnWebLoginGate, props) })
  app.mount(host)
  return app
}
