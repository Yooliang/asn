import { PROVIDERS } from '../account/login.mjs'
import { CHAT_PARAM } from './web-chat-link.mjs'
import { INVITE_PARAM } from './web-invite-link.mjs'

export const OPEN_OUTSIDE_PARAM = 'openExternalBrowser'
export const OPENED_OUTSIDE_KEY = 'asnOpenedOutside'
export const OPEN_OUTSIDE_LABEL = '改用 Safari 或 Chrome 打開'
export const COPY_URL_LABEL = '複製網址'
export const COPY_URL_HINT = '要用 Google 登入，請複製網址，貼到 Safari 或 Chrome 打開。'
export const STAYED_HINT = '沒能換到手機的瀏覽器。要用 Google 登入，請複製網址，貼到 Safari 或 Chrome 打開。'
export const noGoogleText = app => `${app} 裡的瀏覽器不能用 Google 登入。`

const APPS = [
  { key: 'line', name: 'LINE', re: /(?:^|\s)Line\/\d/ },
  { key: 'instagram', name: 'Instagram', re: /(?:^|\s)Instagram \d/ },
  { key: 'messenger', name: 'Messenger', re: /\[(?:FBAN\/Messenger|FB_IAB\/Orca-Android)/ },
  { key: 'facebook', name: 'Facebook', re: /\[(?:FBAN|FB_IAB)\// },
]

export function inAppOf(ua) {
  const s = typeof ua === 'string' ? ua : ''
  const hit = APPS.find(a => a.re.test(s))
  return hit ? { key: hit.key, name: hit.name } : null
}

export const withoutOutsideParam = search => {
  const p = new URLSearchParams(String(search ?? ''))
  p.delete(OPEN_OUTSIDE_PARAM)
  const rest = p.toString()
  return rest ? `?${rest}` : ''
}

export function pageUrl({ origin, pathname, search, hash, chat, invite, outside = false }) {
  const p = new URLSearchParams(withoutOutsideParam(search))
  if (chat && !p.has(CHAT_PARAM)) p.set(CHAT_PARAM, chat)
  if (invite && !p.has(INVITE_PARAM)) p.set(INVITE_PARAM, invite)
  if (outside) p.set(OPEN_OUTSIDE_PARAM, '1')
  const q = p.toString()
  return `${origin ?? ''}${pathname ?? '/'}${q ? `?${q}` : ''}${hash ?? ''}`
}

export function takeOpenedOutside({ search, storage, replace, log = console.info }) {
  if (!new URLSearchParams(String(search ?? '')).has(OPEN_OUTSIDE_PARAM)) return false
  replace(withoutOutsideParam(search))
  try { storage?.setItem(OPENED_OUTSIDE_KEY, '1') } catch (e) { log('[ASN]', `換瀏覽器的記號存不進分頁暫存：${String(e?.message ?? e)}`) }
  return true
}

export function openedOutside(storage, log = console.info) {
  try { return storage?.getItem(OPENED_OUTSIDE_KEY) === '1' } catch (e) { log('[ASN]', `換瀏覽器的記號讀不到：${String(e?.message ?? e)}`); return false }
}

export function inAppLoginOf({ ua, tried = false, origin, pathname, search, hash, chat, invite }) {
  const app = inAppOf(ua)
  if (!app) return null
  const offer = app.key === 'line' && tried !== true
  const where = { origin, pathname, search, hash, chat, invite }
  return {
    app: app.name,
    note: noGoogleText(app.name),
    hint: offer ? '' : app.key === 'line' ? STAYED_HINT : COPY_URL_HINT,
    openUrl: offer ? pageUrl({ ...where, outside: true }) : '',
    copyUrl: offer ? '' : pageUrl(where),
    providers: PROVIDERS.filter(p => p.key !== 'google'),
  }
}
