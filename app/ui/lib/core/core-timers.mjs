import { createPacedQuery, wakeOnForeground } from './paced-query.mjs'

export const ROSTER_HIDDEN_MS = 5 * 60_000
export const OFFLINE_RETRY_MS = 5 * 60_000
export const FIRST_LIST_RETRY_MS = 10_000
const sooner = (fails, everyMs) => (fails > 0 ? Math.min(everyMs, FIRST_LIST_RETRY_MS * 2 ** (fails - 1)) : everyMs)

export function createCoreTimers({ refreshList, pullInbox, syncReads, readsDue, failing, firstListFails = () => 0, inboxFails = () => 0, screen = null, network = null, now, rosterMs = 60_000, pollMs = 120_000 }) {
  const clock = now ?? (() => Date.now())
  let distrust = false, watching = false, live = false, readsAt = -Infinity, lastSeen = true
  const online = () => !network || distrust || network.online()
  const shown = async () => {
    if (!screen) return lastSeen = true
    await screen.refresh?.()
    return lastSeen = screen.visible()
  }
  const list = createPacedQuery({ run: refreshList, shown, shownMs: () => sooner(firstListFails(), rosterMs), hiddenMs: ROSTER_HIDDEN_MS, online, offlineMs: OFFLINE_RETRY_MS, now: clock })
  const inbox = createPacedQuery({ run: pullInbox, shownMs: () => sooner(inboxFails(), pollMs), online, offlineMs: OFFLINE_RETRY_MS, now: clock })
  const whileLive = q => ({ wake: async force => { if (live) await q.wake(force) } })
  const watch = () => {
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
    start(listMs, inboxMs) {
      live = true
      watch()
      const listTick = async () => {
        if (await list.tick() || lastSeen || !online() || !readsDue() || clock() - readsAt < listMs) return
        readsAt = clock()
        await syncReads()
      }
      return [setInterval(() => void listTick(), Math.max(1, Math.min(10_000, listMs / 6))), setInterval(() => void inbox.tick(), Math.max(1, Math.min(10_000, inboxMs / 6)))]
    },
    reached() { if (network && !network.online()) distrust = true },
    stop() { live = false },
  }
}
