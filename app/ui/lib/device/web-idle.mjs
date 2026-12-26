import { msgOf } from '../notice/plain-errors.mjs'
import { authApi } from '../core/tauri.mjs'
import { isWeb } from '../../shells/current-shell.mjs'
import { WEB_LOCK_TEXT } from '../settings/web-lock.mjs'
import { plainError } from './web-sessions.mjs'

export const WEB_IDLE_OPTIONS = Object.freeze([60, 240, 720, 1440, 4320, 10080])

export const WEB_IDLE_TEXT = Object.freeze({
  title: '網頁自動鎖住',
  label: '網頁沒在使用多久就鎖住畫面',
  note: '網頁超過這段時間沒有人使用，畫面就會鎖住，要重新登入才能繼續用，夥伴照常工作。不管有沒有在使用，最長 14 天要重新登入一次。',
  webOnly: WEB_LOCK_TEXT.readOnly,
  readFailed: '讀不到自動鎖住的時間，請稍後再試。',
  saveFailed: '沒有存成，請稍後再試。',
  options: Object.freeze({ 60: '1 小時', 240: '4 小時', 720: '12 小時', 1440: '1 天', 4320: '3 天', 10080: '7 天' }),
})

export const webIdleChoices = () => WEB_IDLE_OPTIONS.map(m => ({ value: m, label: WEB_IDLE_TEXT.options[m] }))

export const newWebIdleState = () => ({ value: null, loaded: false, busy: false, error: '' })

export function createWebIdle({ state, api = authApi, editable = !isWeb, log = console.info }) {
  const known = v => (WEB_IDLE_OPTIONS.includes(v) ? v : null)
  async function load() {
    state.error = ''
    try {
      state.value = known(await api.getWebIdle())
      if (state.value === null) state.error = WEB_IDLE_TEXT.readFailed
    } catch (e) {
      log('[ASN] 讀不到網頁自動鎖住的時間', msgOf(e))
      state.value = null
      state.error = plainError(e, WEB_IDLE_TEXT.readFailed)
    }
    state.loaded = true
  }
  async function choose(raw) {
    const minutes = Number(raw)
    if (!editable || state.busy || state.value === null || !WEB_IDLE_OPTIONS.includes(minutes)) return false
    state.busy = true; state.error = ''
    try {
      const saved = known(await api.setWebIdle(minutes))
      if (saved !== minutes) throw new Error(WEB_IDLE_TEXT.saveFailed)
      state.value = saved
      return true
    } catch (e) {
      log('[ASN] 網頁自動鎖住的時間沒存成', msgOf(e))
      state.error = plainError(e, WEB_IDLE_TEXT.saveFailed)
      return false
    } finally { state.busy = false }
  }
  return { load, choose, editable }
}
