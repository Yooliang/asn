import { msgOf, isSignedOut } from '../notice/plain-errors.mjs'
import { SUSPENDED_TEXT, isSuspended } from '../notice/suspended.mjs'
import { sinceMs } from '../core/paced-query.mjs'

export const LAUNCHERS_LIST_POLL_MS = 60_000
export const LAUNCHERS_TICK_MS = 10_000
export const LAUNCH_TRACK_POLL_MS = 15_000
export const BELL_REFRESH_MIN_GAP_MS = 30_000
export const LAUNCHERS_POLL_MAX_MS = 300_000
export const LAUNCHERS_HIDDEN_POLL_MS = 300_000

export const isAuthDenied = e => isSuspended(e) || /\b40[13]\b|forbidden|unauthori[sz]ed/i.test(msgOf(e))

export function nextLaunchersDelay(prevMs, err) {
  if (!err || !isAuthDenied(err)) return LAUNCHERS_LIST_POLL_MS
  return Math.min(LAUNCHERS_POLL_MAX_MS, Math.max(LAUNCHERS_LIST_POLL_MS, Number(prevMs) || 0) * 2)
}

export function shouldRefreshOnBell(lastAt, now, minGapMs = BELL_REFRESH_MIN_GAP_MS) {
  return !(Number(lastAt) > 0) || sinceMs(lastAt, now) >= minGapMs
}

export function launchersErrorText(e) {
  if (isSuspended(e)) return SUSPENDED_TEXT
  if (isAuthDenied(e)) return '這台電腦還沒有權限查看，請到「設定」確認已登入本人帳號'
  if (isSignedOut(e)) return '請先到「設定」登入本人帳號'
  return '暫時連不上，請稍後再試'
}
