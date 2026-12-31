import { COPIED_TEXT } from '../chat/copy-actions.mjs'
import { t } from '../i18n/t.mjs'
import { copyText } from '../rooms/groups.mjs'

export const LOGIN_URL_HUB = Symbol('loginUrlHub')
export const LOGIN_URL_EVENT = 'auth-login-url'

export function createLoginUrl({ reactive, hub, copy = copyText }) {
  const st = reactive({ url: '', note: '' })
  const clear = () => { st.url = ''; st.note = '' }
  const off = hub?.subscribe(LOGIN_URL_EVENT, url => { st.url = String(url ?? ''); st.note = '' })
  const press = async () => {
    try { await copy(st.url); st.note = COPIED_TEXT } catch (e) { st.note = t('login.copy_url_failed'); console.info('[ASN] login url copy failed', e?.name) }
  }
  return { st, clear, press, off: () => off?.() }
}
