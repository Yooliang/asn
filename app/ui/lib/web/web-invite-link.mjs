import { parseInviteInput } from '../rooms/groups.mjs'
import { t } from '../i18n/t.mjs'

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
  try { return storage?.getItem(INVITE_LINK_KEY) ?? null } catch (e) { log('[ASN]', t('web.invite_read_failed', { why: String(e?.message ?? e) })); return null }
}

export const pendingInviteLink = (storage, log = console.info) => parseInviteInput(storedInvite(storage, log)) || null

export function createInviteBox({ storage, log = console.info }) {
  let kept = null
  const put = code => {
    kept = code
    if (!storage) { log('[ASN]', t('web.invite_no_session')); return }
    try { storage.setItem(INVITE_LINK_KEY, code) } catch (e) { log('[ASN]', t('web.invite_save_failed', { why: String(e?.message ?? e) })) }
  }
  const take = () => {
    let code = kept
    kept = null
    if (storage) {
      code = storedInvite(storage, log) ?? code
      try { storage.removeItem(INVITE_LINK_KEY) } catch (e) { log('[ASN]', t('web.invite_clear_failed', { why: String(e?.message ?? e) })) }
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
  if (!code) { log('[ASN]', t('web.invite_bad_code', { n: raw.length })); return null }
  box.put(code)
  return code
}
