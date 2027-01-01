import { AsnWebLoginGate } from '../../parts/web-login-gate.mjs'
import { AsnWebPinGate } from '../../parts/web-pin-gate.mjs'
import { authApi, webPinApi } from '../../lib/core/tauri.mjs'
import { inAppLoginOf, inAppOf, openedOutside } from '../../lib/web/in-app-browser.mjs'
import { pendingChatLink } from '../../lib/web/web-chat-link.mjs'
import { pendingInviteLink } from '../../lib/web/web-invite-link.mjs'
import { browserPage } from '../../shells/web-page.mjs'

export function inAppView({ ua = globalThis.navigator?.userAgent ?? '', page = null } = {}) {
  if (!inAppOf(ua)) return null
  const p = page ?? browserPage()
  return inAppLoginOf({ ua, tried: openedOutside(p.session), origin: p.origin(), pathname: p.pathname(), search: p.search(), hash: p.hash(), chat: pendingChatLink(p.session), invite: pendingInviteLink(p.session) })
}

export async function mountWebLogin({ vue = globalThis.Vue, auth = authApi, pins = webPinApi, ua, page } = {}) {
  if (globalThis.document.getElementById('web-login')) return null
  const status = await auth.status()
  if (globalThis.document.getElementById('web-login')) return null
  const host = globalThis.document.createElement('div')
  host.id = 'web-login'
  globalThis.document.body.appendChild(host)
  const root = globalThis.document.getElementById('app')
  if (root) root.style.display = 'none'
  const props = { notice: status?.notice ?? '', failure: status?.failure ?? '', start: key => auth.login(key), inApp: inAppView({ ua, page }), leave: url => (page ?? browserPage()).assign(url) }
  const pin = status?.pin ? { kind: status.pin.kind, seconds: status.pin.seconds, save: pins.save, open: pins.open, forget: pins.forgot, leave: () => auth.logout() } : null
  const app = vue.createApp({ render: () => (pin ? vue.h(AsnWebPinGate, pin) : vue.h(AsnWebLoginGate, props)) })
  app.mount(host)
  if (root && host.firstElementChild) root.removeAttribute('v-cloak')
  else if (root) console.warn('[ASN] 登入卡片沒有畫出來，保留「畫面載入失敗」提示')
  return app
}

export async function mountWebLoginIfSignedOut({ auth = authApi, mount = mountWebLogin } = {}) {
  const status = await auth.status()
  if (status?.signed_in === false) await mount()
}
