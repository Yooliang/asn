import { parseInviteInput } from '../rooms/groups.mjs'

export const INVITE_PARAM = 'invite'
export const INVITE_LINK_KEY = 'asnWebInviteLink'

export const inviteParamOf = search => new URLSearchParams(String(search ?? '')).get(INVITE_PARAM)

export const withoutInviteParam = search => {
  const p = new URLSearchParams(String(search ?? ''))
  p.delete(INVITE_PARAM)
  const rest = p.toString()
  return rest ? `?${rest}` : ''
}

export const cleanedInviteUrl = ({ pathname, search, hash }) => `${pathname}${withoutInviteParam(search)}${hash ?? ''}`

const storedInvite = (storage, log) => {
  try { return storage?.getItem(INVITE_LINK_KEY) ?? null } catch (e) { log('[ASN]', `網址帶的邀請讀不到：${String(e?.message ?? e)}`); return null }
}

export const pendingInviteLink = (storage, log = console.info) => parseInviteInput(storedInvite(storage, log)) || null

export function createInviteBox({ storage, log = console.info }) {
  let kept = null
  const put = code => {
    kept = code
    if (!storage) { log('[ASN]', '分頁暫存打不開，網址帶的邀請只留在這一頁，登入跳轉後就沒了'); return }
    try { storage.setItem(INVITE_LINK_KEY, code) } catch (e) { log('[ASN]', `網址帶的邀請存不進分頁暫存：${String(e?.message ?? e)}`) }
  }
  const take = () => {
    let code = kept
    kept = null
    if (storage) {
      code = storedInvite(storage, log) ?? code
      try { storage.removeItem(INVITE_LINK_KEY) } catch (e) { log('[ASN]', `網址帶的邀請清不掉：${String(e?.message ?? e)}`) }
    }
    const ok = parseInviteInput(code)
    return ok || null
  }
  return { put, take }
}

export function takeInviteLink({ search, box, replace, log = console.info }) {
  const raw = inviteParamOf(search)
  if (raw === null) return null
  replace(withoutInviteParam(search))
  const code = parseInviteInput(raw)
  if (!code) { log('[ASN]', `網址帶的邀請碼格式不對，當作沒帶（長度 ${raw.length}）`); return null }
  box.put(code)
  return code
}
