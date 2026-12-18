import { shellConfirm } from '../../shells/android-confirm.mjs'
export const NO_LOCK_TEXT = '這支手機沒有設定螢幕鎖，請先設定再查看終端'
export const CONFIRM_TIMEOUT_MS = 120_000

export async function confirmViewer(win = globalThis, timeoutMs = CONFIRM_TIMEOUT_MS) {
  return shellConfirm(win, timeoutMs, 'confirmViewer')
}

export async function confirmWithToken(challenge, win = globalThis, timeoutMs = CONFIRM_TIMEOUT_MS) {
  if (!/^[0-9a-f]{64}$/.test(String(challenge ?? ''))) return 'cancel'
  return shellConfirm(win, timeoutMs, 'confirmWithToken', String(challenge))
}
