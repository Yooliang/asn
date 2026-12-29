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
      const away = seen ? 0 : await msOf(hiddenMs)
      if (away === Infinity) return false
      const every = !online() ? await msOf(offlineMs) : seen ? await msOf(shownMs) : away
      const since = sinceMs(at, t)
      if (since <= 0 || since < every - TICK_SLACK_MS) return false
      await go()
      return true
    },
    async wake(force = false) { if (force || sinceMs(at, now()) >= WAKE_GAP_MS) await go() },
  }
}

export const RESUME_FLOOR_MS = 2 * 60 * 60_000
export const paceOf = p => p != null && typeof p === 'object' && ('mail_ms' in p || 'for_ms' in p)
const resumeOf = p => Number(p?.resume_ms) > 0 && Number(p?.mail_ms) > 0 && Number(p?.for_ms) > 0
const keysOf = v => (Array.isArray(v) ? v.filter(k => typeof k === 'string') : [])

export function createListPace({ now = () => Date.now(), restHidden = false } = {}) {
  let slowMs = 0, slowAt = 0, slowSpan = 0, resume = false, rung = false
  const pulls = []
  const asks = new Map()
  const slowed = () => slowMs > 0 && sinceMs(slowAt, now()) < slowSpan
  const floor = base => (resume && slowed() ? Math.max(base, RESUME_FLOOR_MS) : base)
  const pace = p => {
    const ms = Number(p?.list_ms), span = Number(p?.for_ms), back = resumeOf(p)
    const slow = (ms > 0 || back) && span > 0
    const turned = slow ? !slowed() : slowMs > 0 && (p?.mail_ms > 0 || p?.pull === true)
    slowMs = slow ? (back ? RESUME_FLOOR_MS : ms) : 0
    resume = slow && back
    rung = resume && ms > 0
    slowAt = now()
    slowSpan = slow ? span : 0
    return turned
  }
  return {
    set(p) {
      const turned = paceOf(p) && pace(p)
      if (turned) for (const fn of pulls) fn()
      for (const key of new Set([...(turned ? [] : keysOf(p?.changed)), ...keysOf(p?.pending)])) for (const fn of asks.get(key) ?? []) fn()
    },
    ms: (base, slow = slowMs) => (slowed() ? Math.max(base, resume ? RESUME_FLOOR_MS : slow) : base),
    resuming: () => resume && slowed(),
    waiting: () => rung && slowed(),
    floor,
    hidden: ms => (restHidden ? Infinity : ms),
    onTurn(fn) { pulls.push(fn) },
    onChanged(key, fn) { asks.set(key, [...(asks.get(key) ?? []), fn]) },
  }
}

export function wakeOnForeground(screen, queries) {
  const wake = () => { for (const q of queries) void q.wake() }
  screen.onFocus(wake)
  let asking = false, again = false
  screen.onVisibility(async () => {
    again = true
    if (asking) return
    asking = true
    try {
      while (again && screen.refresh) { again = false; await screen.refresh() }
    } finally { asking = false }
    if (screen.visible()) wake()
  })
}
