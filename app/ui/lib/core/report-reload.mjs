// 別台帳號回報的「自動重讀」（#2158，電腦版、手機版共用這一份判斷與排程；node 與瀏覽器都能跑）。
// 以前別台的回報只在第一次出現時讀一次，之後不重讀，開超過 15 分鐘（REPORT_FRESH_MS）每台在線的別台都變成「沒收到回報」。
// 現在：設備頁（含帳號頁）開著時，每 REPORT_RELOAD_MS（5 分鐘）把各台的回報重讀一次；讀失敗的照舊 REPORT_RETRY_MS（1 分鐘）後再讀。
// 排程只在頁面開著時跑，頁面關掉就停；同一台正在讀就不再發。畫面上的四種狀態看 device-state.mjs 的 deviceReportStatus。
import { REPORT_RELOAD_MS, REPORT_RETRY_MS, reportFreshness, shouldRetryReport } from '../device/device-state.mjs'
import { docVisible } from './report-bus.mjs'

/**
 * 讀完一台的回報，算出要存的新紀錄（純函式）。
 * prev：上一筆紀錄；outcome：{ value }（後台回的 { asn_online, reported_at, accounts }）或 { error }（給畫面的白話）
 * failCount＝連續沒讀到新回報的次數：讀失敗、或讀到的回報仍然過期（那台在線卻沒在回報）都算；讀到新的就歸零。
 * 計次要間隔：距上次計次滿 REPORT_RELOAD_MS（5 分鐘）才再 +1（countedAt 記上次計次的時間）。失敗後每分鐘照樣重試，讀到就恢復，
 * 但畫面要等第一次失敗後約 5 分鐘仍讀不到才說「讀不到」（設計定案），不會因為每分鐘重試而 2 分鐘就跳出來
 */
export function nextReport(prev, outcome, now) {
  const before = prev?.failCount ?? 0
  const due = !before || !Number.isFinite(prev?.countedAt) || now - prev.countedAt >= REPORT_RELOAD_MS
  const failCount = due ? before + 1 : before
  const countedAt = due ? now : prev.countedAt
  if (outcome?.error !== undefined) return { error: String(outcome.error) || '讀取失敗', failedAt: now, asnOnline: false, reportedAt: '', accounts: [], readAt: now, failCount, countedAt }
  const v = outcome?.value
  const rep = { error: '', asnOnline: v?.asn_online === true, reportedAt: v?.reported_at ?? '', accounts: v?.accounts ?? [], readAt: now }
  return reportFreshness(rep, now) === 'fresh' ? { ...rep, failCount: 0 } : { ...rep, failCount, countedAt }
}

const oldSoon = (rep, now, aheadMs) => reportFreshness(rep, now) === 'fresh' && reportFreshness(rep, now + aheadMs) !== 'fresh'

export function reportsDue({ nodes = [], reports = {}, now = Date.now(), retryMs = REPORT_RETRY_MS, reloadMs = REPORT_RELOAD_MS, force = false, failedOf = r => Boolean(r?.error), isOnline = () => true } = {}) {
  return [...new Set(nodes)].filter(n => {
    if (!n) return false
    const rep = reports[n]
    if (!rep) return true
    if (!isOnline(n)) return false
    if (rep.loading === true) return false
    if (failedOf(rep)) return force || shouldRetryReport({ read: true, failedAt: rep.failedAt ?? Number.NaN }, now, retryMs)
    return now - (rep.readAt ?? 0) >= reloadMs || oldSoon(rep, now, retryMs * 2)
  })
}

const docWatch = cb => {
  const d = globalThis.document
  if (!d?.addEventListener) return () => {}
  d.addEventListener('visibilitychange', cb)
  return () => d.removeEventListener('visibilitychange', cb)
}
export function createReportScheduler({ run, isOpen = () => true, everyMs = REPORT_RETRY_MS, setTimer = (f, ms) => setInterval(f, ms), clearTimer = id => clearInterval(id), log = (...a) => console.info(...a), isVisible = docVisible, onVisibleChange = docWatch } = {}) {
  let timer = null
  let running = false
  let unwatch = null
  const tick = async () => {
    if (!isOpen()) { stop(); return 0 }
    if (!isVisible()) return 0   // 背景：不讀，回到前景再補
    if (running) return 0
    running = true
    try { return (await run()) ?? 0 } catch (e) { log('[帳號回報] 自動重讀失敗：', String(e?.message ?? e)); return 0 } finally { running = false }
  }
  function stop() {
    if (timer !== null) { clearTimer(timer); timer = null }
    if (unwatch) { unwatch(); unwatch = null }
  }
  function start({ immediate = true } = {}) {
    if (timer !== null) return
    timer = setTimer(() => { void tick() }, everyMs)
    unwatch = onVisibleChange(() => { if (isVisible()) void tick() })   // 回到前景立刻補一次
    if (immediate) void tick()
  }
  return { start, stop, tick, get active() { return timer !== null } }
}
