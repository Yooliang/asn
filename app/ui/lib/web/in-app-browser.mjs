import { CHAT_PARAM, pendingChatLink } from './web-chat-link.mjs'

export const OUTSIDE_PARAM = 'openExternalBrowser'
export const OUTSIDE_ACTION = '改用 Safari 或 Chrome 打開'
export const OUTSIDE_COPY = '複製網址'
export const OUTSIDE_COPIED = '已複製，到 Safari 或 Chrome 的網址列貼上。'
const APPS = [
  ['LINE', /\bLine\//],
  ['Messenger', /MessengerForiOS|Orca-Android/],
  ['Facebook', /\bFB(AN|AV|_IAB)\b/],
  ['Instagram', /\bInstagram\b/],
  ['Threads', /\bBarcelona\b/],
  ['微信', /\bMicroMessenger\//],
  ['', /; wv\)/],
]

export const inAppText = host => `${host || '這個 App'} 裡的瀏覽器不能用 Google 登入。`
export const inAppCopyHint = '請複製網址，到 Safari 或 Chrome 打開。'

export function inAppBrowser(ua) {
  const hit = APPS.find(([, re]) => re.test(String(ua ?? '')))
  return hit ? { host: hit[0] } : null
}

export const withoutOutsideParam = search => {
  const p = new URLSearchParams(String(search ?? ''))
  p.delete(OUTSIDE_PARAM)
  const rest = p.toString()
  return rest ? `?${rest}` : ''
}

export const askedOutside = search => new URLSearchParams(String(search ?? '')).has(OUTSIDE_PARAM)

export function loginOutside({ ua, page }) {
  const inApp = inAppBrowser(ua)
  if (!inApp) return null
  const chat = pendingChatLink(page.session)
  const link = extra => {
    const q = new URLSearchParams({ ...(chat ? { [CHAT_PARAM]: chat } : {}), ...extra }).toString()
    return `${page.origin()}/${q ? `?${q}` : ''}`
  }
  const canOpen = inApp.host === 'LINE' && !askedOutside(page.search())
  return { text: inAppText(inApp.host), url: link({}), open: canOpen ? () => page.assign(link({ [OUTSIDE_PARAM]: '1' })) : null }
}
