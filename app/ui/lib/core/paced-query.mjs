// 定時查詢的節奏（#2161）：定時器照舊每 60 秒叫 tick()，這裡決定這一輪要不要真的打後台；回到前景或打開用得到的頁面叫 wake() 立刻補查。
// 純邏輯，不碰 DOM、不開定時器（node 也能載入）。
export const WAKE_GAP_MS = 30_000   // 距上次查詢不到這麼久，wake() 不再打（來回切換視窗不會連打）
const TICK_SLACK_MS = 5_000         // 定時器的抖動：差幾毫秒不要多等一整輪

/**
 * run：真的去查；shown：() => 看得到嗎（可回 Promise）；shownMs／hiddenMs：看得到／看不到時兩次定時查詢至少隔多久（0＝每一輪都查）
 * online：() => 有沒有網路；沒有時不管看不看得到，定時查詢改成至少隔 offlineMs
 * tick() 回這一輪有沒有查；別的來源（門鈴、手動重抓）也查了同一支時叫 mark()，免得緊接著又補查一次；wake(true)＝不受 30 秒限制
 */
export function createPacedQuery({ run, shown = () => true, shownMs = 0, hiddenMs = shownMs, online = () => true, offlineMs = hiddenMs, now = () => Date.now() }) {
  let at = -Infinity
  const mark = () => { at = now() }
  const go = async () => { mark(); await run() }
  return {
    mark,
    async tick() {
      const t = now()
      const seen = await shown()
      const every = !online() ? offlineMs : seen ? shownMs : hiddenMs
      if (at >= t) return false   // 等 shown() 的期間 wake() 已經查過了（問到視窗叫回來時就是這樣）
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
