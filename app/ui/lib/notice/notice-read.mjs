export const NOTICE_SLOTS = 100
const SLOT = /^notice:\d{1,2}$/
const slotKeys = Array.from({ length: NOTICE_SLOTS }, (_, i) => `notice:${i}`)

export const isNoticeSlot = key => SLOT.test(key)
export const noticeReadTimes = marks => new Set(slotKeys.map(k => marks[k]).filter(Boolean))

export function noticeSlots(times, marks) {
  const known = noticeReadTimes(marks)
  const todo = [...new Set(times)].filter(t => t > 0 && !known.has(t)).sort((a, b) => a - b).slice(-NOTICE_SLOTS)
  const free = slotKeys.map(k => [k, marks[k] ?? 0]).sort((a, b) => a[1] - b[1])
  const out = {}
  for (const t of todo) if (free[0][1] < t) out[free.shift()[0]] = t
  return out
}

export function unreadNotices(log, n) {
  const out = []
  for (let i = log.length - 1; i >= 0 && out.length < n; i--) if (log[i]?.k === 'them' && log[i].seen !== true) out.push(log[i])
  return out
}

export function createNoticeReads({ marks, dirty, queue, moved }) {
  const has = t => noticeReadTimes(marks()).has(t)
  const note = times => {
    const slots = noticeSlots(times, marks())
    if (!Object.keys(slots).length) return
    Object.assign(marks(), slots)
    Object.assign(dirty(), slots)
    queue()
  }
  const take = (f, log, pick) => {
    const rows = unreadNotices(log, f.unread)
    const mine = rows.filter(pick)
    for (const m of mine) m.seen = true
    const left = rows.length - mine.length
    if (left !== f.unread) { f.unread = left; moved() }
    return mine.map(m => m.t)
  }
  return {
    has,
    note,
    read: (f, log, shows = () => true) => note(take(f, log, shows)),
    settle: (f, log) => { const times = noticeReadTimes(marks()); take(f, log, m => times.has(m.t)) },
    resend: (sent, remote) => note(sent.filter(m => isNoticeSlot(m.key) && remote[m.key] > m.at).map(m => m.at)),
  }
}
