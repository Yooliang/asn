export const WAKE_GAP_MS = 30_000
const TICK_SLACK_MS = 5_000
const FAIL_RETRY_MS = 10_000

export const sinceMs = (at, t) => at - t > TICK_SLACK_MS ? Infinity : t - at
export const soonerAfterFails = (fails, everyMs, firstMs = FAIL_RETRY_MS) => (fails > 0 ? Math.min(everyMs, firstMs * 2 ** (fails - 1)) : everyMs)

export function createPacedQuery({ run, shown = () => true, shownMs = 0, hiddenMs = shownMs, online = () => true, offlineMs = hiddenMs, now = () => Date.now() }) {
  let at = -Infinity
  const msOf = v => typeof v === 'function' ? v() : v
  const mark = () => { at = now() }
  const go = async () => { mark(); await run() }
  return {
    mark,
    async tick() {
      const t = now()
      const seen = await shown()
      const every = await msOf(!online() ? offlineMs : seen ? shownMs : hiddenMs)
      if (at >= t) return false
      if (t - at < every - TICK_SLACK_MS) return false
      await go()
      return true
    },
    async wake(force = false) { if (force || now() - at >= WAKE_GAP_MS) await go() },
  }
}

export function createListPace({ now = () => Date.now() } = {}) {
  let slowMs = 0, slowAt = 0, slowSpan = 0
  const pulls = []
  const slowed = () => slowMs > 0 && sinceMs(slowAt, now()) < slowSpan
  return {
    set(p) {
      const ms = Number(p?.list_ms), span = Number(p?.for_ms)
      const slow = ms > 0 && span > 0
      const turned = slow ? !slowed() : slowMs > 0 && (p?.mail_ms > 0 || p?.pull === true)
      slowMs = slow ? ms : 0
      slowAt = now()
      slowSpan = slow ? span : 0
      if (turned) for (const fn of pulls) fn()
    },
    ms: (base, slow = slowMs) => (slowed() ? Math.max(base, slow) : base),
    onTurn(fn) { pulls.push(fn) },
  }
}

export function wakeOnForeground(screen, queries) {
  const wake = () => { for (const q of queries) void q.wake() }
  screen.onFocus(wake)
  screen.onVisibility(() => { if (screen.visible()) wake() })
}
