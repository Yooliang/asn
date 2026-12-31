export function createTabSeat({ name, locks, makeChannel, onTaken, onLeft, onNews, log = console.warn }) {
  const channel = makeChannel(name)
  channel.onmessage = ev => onNews(ev.data)
  let ticket = null
  const leave = () => {
    if (!ticket) return
    const mine = ticket
    ticket = null
    if (!mine.release) { mine.abort.abort(); return }
    onLeft()
    mine.release()
  }
  return {
    queue() {
      if (ticket) return
      const mine = { abort: new AbortController(), release: null }
      ticket = mine
      const hold = () => new Promise(release => {
        if (ticket !== mine) { release(); return }
        mine.release = release
        onTaken()
      })
      locks.request(name, { signal: mine.abort.signal }, hold).catch(e => {
        if (mine.abort.signal.aborted) return
        if (ticket === mine) ticket = null
        log('[ASN]', `網頁分頁排不進連線名額：${String(e?.message ?? e)}`)
      })
    },
    leave,
    tell: news => channel.postMessage(news),
    close() { leave(); channel.close() },
  }
}
