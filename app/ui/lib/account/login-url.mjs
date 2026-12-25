import { createWindowHub } from '../core/tauri.mjs'
import { COPIED_TEXT } from '../chat/copy-actions.mjs'
import { copyText } from '../rooms/groups.mjs'

export const LOGIN_URL_EVENT = 'auth-login-url'
export const NO_BROWSER_TEXT = '打不開瀏覽器。複製登入網址，貼到瀏覽器登入，完成後會自動接下去。'
export const COPY_LOGIN_URL = '複製登入網址'
const COPY_LOGIN_URL_FAILED = '複製不了，再按一次試試。'

export function createLoginUrl({ reactive, hub = createWindowHub(), copy = copyText }) {
  const st = reactive({ url: '', note: '' })
  const clear = () => { st.url = ''; st.note = '' }
  const off = hub.subscribe(LOGIN_URL_EVENT, url => { st.url = String(url ?? ''); st.note = '' })
  const press = async () => {
    try { await copy(st.url); st.note = COPIED_TEXT } catch (e) { st.note = COPY_LOGIN_URL_FAILED; console.info('[ASN] 登入網址複製失敗', e?.name) }
  }
  return { st, clear, press, off }
}
