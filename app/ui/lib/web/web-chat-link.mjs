import { t } from '../i18n/t.mjs'
import { isPartnerId } from '../partner-id.mjs'
import { roomChatId } from '../mobile/mobile-rooms.mjs'
import { activeFriends } from '../partner/archive.mjs'

export const CHAT_PARAM = 'chat'
export const CHAT_LINK_KEY = 'asnWebChatLink'
export const chatNotFound = () => t('web_chat_link.not_found')
export const chatOpenFailed = () => t('web_chat_link.open_failed')
const LINK_RE = /^[A-Za-z0-9_-]{1,64}$/
const RAW_MAX = 80

export const chatLinkOf = search => {
  const v = new URLSearchParams(String(search ?? '')).get(CHAT_PARAM)
  return v === null ? null : v.trim()
}

export const withoutChatParam = search => {
  const p = new URLSearchParams(String(search ?? ''))
  p.delete(CHAT_PARAM)
  const rest = p.toString()
  return rest ? `?${rest}` : ''
}

export const cleanedChatUrl = ({ pathname, search, hash }) => `${pathname}${withoutChatParam(search)}${hash ?? ''}`

export function takeChatLink({ search, storage, replace, log = console.info }) {
  const link = chatLinkOf(search)
  if (link === null) return null
  replace(withoutChatParam(search))
  if (!LINK_RE.test(link)) log('[ASN]', `網址的對話參數格式不對：${link.slice(0, RAW_MAX)}`)
  const kept = link.slice(0, RAW_MAX)
  if (!storage) { log('[ASN]', '分頁暫存打不開，網址指定的對話這次沒辦法開'); return kept }
  try { storage.setItem(CHAT_LINK_KEY, kept) } catch (e) { log('[ASN]', `網址的對話參數存不進分頁暫存：${String(e?.message ?? e)}`) }
  return kept
}

export function pendingChatLink(storage, log = console.info) {
  try { return storage?.getItem(CHAT_LINK_KEY) ?? null } catch (e) { log('[ASN]', `網址的對話參數讀不到：${String(e?.message ?? e)}`); return null }
}

export const isPartnerLink = link => isPartnerId(link)

export function resolveChatLink(link, { friends = [], roomIds = [] } = {}) {
  if (!link || !LINK_RE.test(link)) return ''
  if (isPartnerId(link)) return activeFriends([...friends]).map(f => f.id).find(id => String(id).endsWith(`/${link}`)) ?? ''
  const room = roomChatId(link)
  return [...roomIds].includes(room) ? room : ''
}

export function openChatLinkWhenReady({ storage, friendsReady, roomsReady, ids, open, fail, on, log = console.info }) {
  let done = false
  const tryOpen = () => {
    if (done) return
    const link = pendingChatLink(storage, log)
    if (link === null) { done = true; return }
    if (!(isPartnerLink(link) ? friendsReady() : friendsReady() && roomsReady())) return
    done = true
    try { storage?.removeItem(CHAT_LINK_KEY) } catch (e) { log('[ASN]', `網址的對話參數清不掉：${String(e?.message ?? e)}`) }
    const id = resolveChatLink(link, ids())
    if (!id) { log('[ASN]', `網址指定的對話找不到：${link}`); fail(chatNotFound()); return }
    Promise.resolve().then(() => open(id)).catch(e => { log('[ASN]', `網址指定的對話打不開：${id}：${String(e?.message ?? e)}`); fail(chatOpenFailed()) })
  }
  on(tryOpen)
  tryOpen()
}
