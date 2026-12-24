import { INVITE_CODE_RE } from '../rooms/groups.mjs'

export const INVITE_PARAM = 'invite'
export const INVITE_LINK_KEY = 'asnWebInviteLink'

export const inviteLinkOf = search => {
  const v = new URLSearchParams(String(search ?? '')).get(INVITE_PARAM)
  return v === null ? null : v.trim()
}

export const withoutInviteParam = search => {
  const p = new URLSearchParams(String(search ?? ''))
  p.delete(INVITE_PARAM)
  const rest = p.toString()
  return rest ? `?${rest}` : ''
}

export const cleanedInviteUrl = ({ pathname, search, hash }) => `${pathname}${withoutInviteParam(search)}${hash ?? ''}`

export function takeInviteLink({ search, storage, replace, log = console.info }) {
  const code = inviteLinkOf(search)
  if (code === null) return null
  replace()
  if (!INVITE_CODE_RE.test(code)) { log('[ASN]', `網址的邀請碼格式不對（長度 ${code.length}）`); return null }
  if (!storage) { log('[ASN]', '分頁暫存打不開，網址裡的邀請這次沒辦法開'); return null }
  try { storage.setItem(INVITE_LINK_KEY, code) } catch (e) { log('[ASN]', `網址的邀請碼存不進分頁暫存：${String(e?.message ?? e)}`); return null }
  return code
}

export function pendingInviteLink(storage, log = console.info) {
  try {
    const code = storage?.getItem(INVITE_LINK_KEY) ?? null
    if (code !== null) storage.removeItem(INVITE_LINK_KEY)
    return code !== null && INVITE_CODE_RE.test(code) ? code : null
  } catch (e) { log('[ASN]', `網址的邀請碼讀不到：${String(e?.message ?? e)}`); return null }
}
