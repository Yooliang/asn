import { REPORT_RELOAD_MS, REPORT_RETRY_MS, reportFreshness, shouldRetryReport } from '../device/device-state.mjs'
import { docVisible } from './report-bus.mjs'
import { sinceMs } from './paced-query.mjs'

export function nextReport(prev, outcome, now) {
  const before = prev?.failCount ?? 0
  const due = !before || !Number.isFinite(prev?.countedAt) || sinceMs(prev.countedAt, now) >= REPORT_RELOAD_MS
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
    return sinceMs(rep.readAt ?? 0, now) >= reloadMs || oldSoon(rep, now, retryMs * 2)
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
