import { createPacedQuery, paceOf, sinceMs, soonerAfterFails, wakeOnForeground } from './paced-query.mjs'

export const ROSTER_HIDDEN_MS = 5 * 60_000
export const OFFLINE_RETRY_MS = 5 * 60_000
export const FIRST_LIST_RETRY_MS = 10_000

export function createCoreTimers({ refreshList, pullInbox, syncReads, readsDue, failing, firstListFails = () => 0, inboxFails = () => 0, screen = null, network = null, listPace = null, mailRests = null, now, rosterMs = 60_000, pollMs = 120_000 }) {
  const clock = now ?? (() => Date.now())
  let slowMs = 0, slowAt = 0, slowSpan = 0
  let distrust = false, watching = false, live = false, readsAt = -Infinity, lastSeen = true
  const listMsNow = () => listPace?.ms(rosterMs) ?? rosterMs
  const online = () => !network || distrust || network.online()
  const shown = async () => {
    if (!screen) return lastSeen = true
    await screen.refresh?.()
    return lastSeen = screen.visible()
  }
  const list = createPacedQuery({ run: refreshList, shown, shownMs: () => { const n = firstListFails(); return soonerAfterFails(n, n > 0 ? rosterMs : listMsNow(), FIRST_LIST_RETRY_MS) }, hiddenMs: () => listPace?.hidden(listPace.floor(ROSTER_HIDDEN_MS)) ?? ROSTER_HIDDEN_MS, online, offlineMs: OFFLINE_RETRY_MS, now: clock })
  const mailMs = () => soonerAfterFails(inboxFails(), sinceMs(slowAt, clock()) < slowSpan ? Math.max(pollMs, slowMs) : pollMs)
  const inbox = createPacedQuery({ run: pullInbox, shown: mailRests ? shown : undefined, shownMs: mailMs, hiddenMs: () => (mailRests?.() ? Infinity : mailMs()), online, offlineMs: OFFLINE_RETRY_MS, now: clock })
  listPace?.onTurn(() => { if (live) void list.wake(true) })
  listPace?.onChanged('roster', () => { if (live) void list.wake(true) })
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
        const slowed = listMsNow() > rosterMs
        if (await list.tick()) { if (slowed && lastSeen) readsAt = clock(); return }
        if ((!lastSeen && listPace?.hidden(0) === Infinity) || (lastSeen && !slowed) || !online() || !readsDue() || sinceMs(readsAt, clock()) < (listPace?.floor(listMs) ?? listMs)) return
        readsAt = clock()
        await syncReads()
      }
      return [setInterval(() => void listTick(), Math.max(1, Math.min(10_000, listMs / 6))), setInterval(() => void inbox.tick(), Math.max(1, Math.min(10_000, inboxMs / 6)))]
    },
    setPace(p) {
      if (!paceOf(p)) return
      const ms = Number(p?.mail_ms), span = Number(p?.for_ms)
      const slow = ms > 0 && span > 0
      slowMs = slow ? ms : 0
      slowAt = clock()
      slowSpan = slow ? span : 0
      if (!slow && p?.pull === true && live) void inbox.wake(true)
    },
    reached() { if (network && !network.online()) distrust = true },
    stop() { live = false },
  }
}
