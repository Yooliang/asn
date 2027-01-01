import { msgOf } from '../notice/plain-errors.mjs'
import { authApi } from '../core/tauri.mjs'
import { isWeb } from '../../shells/current-shell.mjs'
import { WEB_IDLE_TEXT } from './web-idle-text.mjs'
import { plainError } from './web-sessions.mjs'

export const WEB_IDLE_OPTIONS = Object.freeze([60, 240, 720, 1440, 4320, 10080])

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
