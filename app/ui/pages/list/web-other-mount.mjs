import { AsnLoginShell } from '../../parts/login-shell.mjs'
import { AsnOtherAccountChoice } from '../../parts/other-account-choice.mjs'
import { authApi } from '../../lib/core/tauri.mjs'
import { otherAccountText } from '../../lib/account/login-text.mjs'
import { clearRosterCache } from '../../lib/account/roster-cache.mjs'
import { forgetAccountLocals } from '../../lib/settings/local-prefs.mjs'

const DEVICE = 'browser'

export function mountWebOther({ vue = globalThis.Vue, auth = authApi, forget = forgetAccountLocals, clearCache = clearRosterCache, reload = () => globalThis.location.reload() } = {}) {
  const host = globalThis.document.createElement('div')
  host.id = 'web-other'
  globalThis.document.body.appendChild(host)
  const root = globalThis.document.getElementById('app')
  if (root) root.style.display = 'none'
  const props = { device: DEVICE, back: async () => { clearCache(); await auth.logout(false); reload() }, take: async () => { forget(); reload() } }
  const app = vue.createApp({ render: () => vue.h(AsnLoginShell, { heading: otherAccountText(DEVICE).title }, () => vue.h(AsnOtherAccountChoice, props)) })
  app.mount(host)
  if (root && host.firstElementChild) root.removeAttribute('v-cloak')
  return app
}
