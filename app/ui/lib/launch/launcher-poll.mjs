// 查各電腦啟動設定（launchers）的節奏與失敗說明（#380）。純邏輯，node 也能載入（測試）。
// 列表輪詢（#2161 3a）只是保底：每 60 秒一次，收到 relay-bell 時另外刷新（節流 5 秒）。
// 被後台擋（401／403）時不要一直打：連續被擋就把間隔加倍，最長 5 分鐘；查到一次就恢復 60 秒。
// 畫面只說使用者能做什麼，HTTP 狀態碼與後台原文留在 console。

import { t } from '../i18n/t.mjs'
import { msgOf, isSignedOut } from '../notice/plain-errors.mjs'

export const LAUNCHERS_LIST_POLL_MS = 60_000
export const LAUNCHERS_TICK_MS = 10_000
export const LAUNCH_TRACK_POLL_MS = 15_000
export const BELL_REFRESH_MIN_GAP_MS = 30_000
export const LAUNCHERS_POLL_MAX_MS = 300_000
export const LAUNCHERS_HIDDEN_POLL_MS = 300_000

export const isAuthDenied = e => /\b40[13]\b|forbidden|unauthori[sz]ed/i.test(msgOf(e))

export function nextLaunchersDelay(prevMs, err) {
  if (!err || !isAuthDenied(err)) return LAUNCHERS_LIST_POLL_MS
  return Math.min(LAUNCHERS_POLL_MAX_MS, Math.max(LAUNCHERS_LIST_POLL_MS, Number(prevMs) || 0) * 2)
}

// relay-bell 時要不要順便刷新啟動設定：距上次刷新至少隔 minGapMs（避免寄信門鈴一直刷）
export function shouldRefreshOnBell(lastAt, now, minGapMs = BELL_REFRESH_MIN_GAP_MS) {
  return !(Number(lastAt) > 0) || now - lastAt >= minGapMs
}

// 給畫面的說明（接在「查不到這台電腦的設定：」後面）
export function launchersErrorText(e) {
  if (isAuthDenied(e)) return t('launchers.no_access')
  if (isSignedOut(e)) return t('launchers.sign_in')
  return t('launchers.offline')
}
