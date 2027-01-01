import { authApi } from '../core/tauri.mjs'
import { msgOf } from '../notice/plain-errors.mjs'
import { plainError } from '../device/web-sessions.mjs'
import { t } from '../i18n/t.mjs'
import { WEB_IDLE_TEXT } from '../device/web-idle-text.mjs'
import { phonePhotoLocation } from '../photo/phone-photo-location.mjs'

export const PHOTO_LOCATION_KEY = 'keep_photo_location'
export const ACCOUNT_SECURITY_POLL_MS = 60_000

export const ACCOUNT_SECURITY_API = authApi

export const ACCOUNT_SECURITY_TEXT = Object.freeze({
  get unread() { return t('settings.security_unread') },
  get saveFailed() { return t('settings.security_save_failed') },
  webOnly: WEB_IDLE_TEXT.webOnly,
})

export const securityValue = (all, key) => (all && typeof all === 'object' && !Array.isArray(all) && typeof all[key] === 'boolean' ? all[key] : null)

const shapeOk = all => Boolean(all) && typeof all === 'object' && !Array.isArray(all) && Object.values(all).every(v => typeof v === 'boolean')

export function accountSecurityState(ref, { api = authApi, editable = true, log = console.info } = {}) {
  const values = ref(null), busy = ref(false), msg = ref(''), msgKey = ref('')
  let edits = 0
  const load = async () => {
    try {
      const all = await api.getAccountSecurity()
      values.value = shapeOk(all) ? all : null
      msg.value = values.value ? '' : ACCOUNT_SECURITY_TEXT.unread
      msgKey.value = ''
    } catch (e) { log('[ASN] account security read failed', msgOf(e)); values.value = null; msgKey.value = ''; msg.value = plainError(e, ACCOUNT_SECURITY_TEXT.unread) }
  }
  const reload = async () => {
    if (busy.value) return
    const at = edits
    try {
      const all = await api.getAccountSecurity()
      if (at !== edits || !shapeOk(all)) return
      values.value = all
      if (!msgKey.value) msg.value = ''
    } catch (e) { log('[ASN] account security reread failed', msgOf(e)) }
  }
  const toggle = async (key, want) => {
    if (!editable || busy.value || securityValue(values.value, key) === null) return
    edits++
    busy.value = true; msg.value = ''; msgKey.value = key
    try {
      const all = await api.setAccountSecurity(key, want)
      if (securityValue(all, key) !== want) throw new Error(ACCOUNT_SECURITY_TEXT.saveFailed)
      values.value = all
    } catch (e) { log('[ASN] account security save failed', key, msgOf(e)); msg.value = plainError(e, ACCOUNT_SECURITY_TEXT.saveFailed) } finally { busy.value = false }
  }
  return { values, busy, msg, msgKey, load, reload, toggle, editable }
}

export async function photoLocationWanted({ api = authApi, log = console.warn, phone = phonePhotoLocation() } = {}) {
  try {
    const on = securityValue(await api.getAccountSecurity(), PHOTO_LOCATION_KEY) === true
    phone?.keep(on, on)
    return on
  } catch (e) {
    log('[ASN] keep_photo_location unreadable, sending this photo without its location', msgOf(e))
    return false
  }
}
