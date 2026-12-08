// 核心的兩支定時查詢（名單 list、收信 inbox）的節奏（#2161 第②塊）：看不到時名單放慢、離線時兩支暫停、恢復連線與回到前景立刻補查。
// 節奏沿用 paced-query.mjs；不碰 DOM：看不看得到（screen）與網路狀態（network）由入口交進來，沒給就照舊每一輪都查。
//
// 新訊息的提示只靠收信與門鈴，所以收信只看有沒有網路、不看看不看得到。
// 網路狀態（navigator.onLine）可能誤報離線，兩道保底：離線時仍每 OFFLINE_RETRY_MS 試一次；
// 它說離線、請求卻成功＝它報錯了，之後不信它，直到它下一次發出離線事件。
import { createPacedQuery, wakeOnForeground } from './paced-query.mjs'

export const ROSTER_HIDDEN_MS = 5 * 60_000   // 看不到時名單兩次定時查詢的間隔
export const OFFLINE_RETRY_MS = 5 * 60_000   // 判斷為離線時仍試一次的間隔

/**
 * refreshList／pullInbox：真的去查；syncReads／readsDue：名單這一輪跳過、但還有紅點等別台的已讀來消時，只同步已讀（後台對已讀不敲門鈴）
 * failing：() => 上一次請求是不是失敗的（是的話恢復連線時不受 30 秒防重限制）
 * screen：shells/page-screen.mjs 的形狀（可帶 refresh）；network：{ online(), onOnline(fn), onOffline(fn) }
 */
export function createCoreTimers({ refreshList, pullInbox, syncReads, readsDue, failing, screen = null, network = null, now }) {
  let distrust = false, watching = false, live = false
  const online = () => !network || distrust || network.online()
  const shown = async () => {
    if (!screen) return true
    await screen.refresh?.()
    return screen.visible()
  }
  const list = createPacedQuery({ run: refreshList, shown, hiddenMs: ROSTER_HIDDEN_MS, online, offlineMs: OFFLINE_RETRY_MS, now })
  const inbox = createPacedQuery({ run: pullInbox, online, offlineMs: OFFLINE_RETRY_MS, now })
  const whileLive = q => ({ wake: async force => { if (live) await q.wake(force) } })
  const watch = () => {   // 只掛一次
    if (watching) return
    watching = true
    const queries = [whileLive(list), whileLive(inbox)]
    if (screen) wakeOnForeground(screen, queries)
    network?.onOffline(() => { distrust = false })
    network?.onOnline(() => { const force = failing(); for (const q of queries) void q.wake(force) })
  }
  return {
    list,
    inbox,
    /** 開兩支定時器（回編號給呼叫端清），並掛上前景與網路事件 */
    start(listMs, inboxMs) {
      live = true
      watch()
      const listTick = async () => { if (!(await list.tick()) && online() && readsDue()) await syncReads() }
      return [setInterval(() => void listTick(), listMs), setInterval(() => void inbox.tick(), inboxMs)]
    },
    /** 有請求成功了 */
    reached() { if (network && !network.online()) distrust = true },
    stop() { live = false },
  }
}
