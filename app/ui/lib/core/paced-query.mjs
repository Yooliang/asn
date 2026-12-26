export const WAKE_GAP_MS = 30_000
const TICK_SLACK_MS = 5_000
const FAIL_RETRY_MS = 10_000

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
      const every = msOf(!online() ? offlineMs : seen ? shownMs : hiddenMs)
      if (at >= t) return false
      if (t - at < every - TICK_SLACK_MS) return false
      await go()
      return true
    },
    async wake(force = false) { if (force || now() - at >= WAKE_GAP_MS) await go() },
  }
}

/** 回到前景立刻補查。screen：shells/page-screen.mjs；取得焦點一定是看得到（視窗藏起來再叫回來時網頁的可見狀態不一定會變） */
export function wakeOnForeground(screen, queries) {
  const wake = () => { for (const q of queries) void q.wake() }
  screen.onFocus(wake)
  screen.onVisibility(() => { if (screen.visible()) wake() })
}
