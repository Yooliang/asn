import { msgOf } from '../notice/plain-errors.mjs'
import { webSessionsApi } from '../core/tauri.mjs'
import { newClientId } from '../core/client-id.mjs'
import { isWeb } from '../../shells/current-shell.mjs'
import { plainError } from './web-sessions.mjs'
import { PIN_DIGITS, PIN_TEXT, pinDigits, waitText } from '../web/web-pin.mjs'

export const WEB_PIN_SET_TEXT = Object.freeze({
  title: '網頁的 PIN',
  note: '網頁鎖住或換瀏覽器登入時要輸入。',
  start: '設新的 PIN',
  old: '現在的 PIN',
  fresh: '新的 PIN',
  again: '再輸入一次',
  save: '存起來',
  cancel: '取消',
  digits: `${PIN_DIGITS} 位數字`,
  done: '設好了，網頁要用新的 PIN 打開',
  doneWeb: '改好了，其他瀏覽器要用新的 PIN 打開',
  failed: 'PIN 沒有存成，請稍後再試。',
})

const blank = () => ({ old: '', fresh: '', again: '' })
export const newWebPinState = () => ({ open: false, busy: false, error: '', note: '', ...blank() })

export function createWebPinSet({ state, api = webSessionsApi, needOld = isWeb, log = console.info }) {
  let waiting = null
  const full = v => v.length === PIN_DIGITS
  const ready = () => !state.busy && full(state.fresh) && full(state.again) && (!needOld || full(state.old))
  const start = () => Object.assign(state, newWebPinState(), { open: true })
  const cancel = () => { if (!state.busy) Object.assign(state, newWebPinState()) }
  const type = (key, value) => { state[key] = pinDigits(value) }
  async function save() {
    if (!ready()) return false
    state.error = ''
    if (state.fresh !== state.again) { Object.assign(state, { fresh: '', again: '', error: PIN_TEXT.mismatch }); return false }
    state.busy = true
    try {
      if (needOld) waiting ??= newClientId()
      const said = await api.setPin(state.fresh, ...(needOld ? [state.old, waiting] : [null]))
      waiting = null
      if (said?.kind || said?.text) { Object.assign(state, blank(), { error: said.kind === 'wait' ? waitText(said.seconds) : said.text ?? WEB_PIN_SET_TEXT.failed }); return false }
      Object.assign(state, newWebPinState(), { note: needOld ? WEB_PIN_SET_TEXT.doneWeb : WEB_PIN_SET_TEXT.done })
      return true
    } catch (e) {
      log('[ASN] 網頁的 PIN 沒存成', msgOf(e))
      state.error = plainError(e, WEB_PIN_SET_TEXT.failed)
      return false
    } finally { state.busy = false }
  }
  return { ready, start, cancel, type, save, needOld }
}
