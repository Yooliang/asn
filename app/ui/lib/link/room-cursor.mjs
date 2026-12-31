export const ROOM_ACK_MAX = 100
export const ROOM_PENDING_MAX = 50

const BAD = Object.freeze({ error: 'bad_request' })
const isInt = (v) => Number.isSafeInteger(v)
const isSeq = (v) => isInt(v) && v >= 0

function norm(ranges) {
  const sorted = ranges.filter(([lo, hi]) => lo <= hi).map(([lo, hi]) => [lo, hi]).sort((a, b) => a[0] - b[0])
  const out = []
  for (const [lo, hi] of sorted) {
    const last = out[out.length - 1]
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi)
    else out.push([lo, hi])
  }
  return out
}

const clip = (ranges, lo, hi) => norm(ranges.map(([a, b]) => [Math.max(a, lo), Math.min(b, hi)]))
const has = (ranges, seq) => ranges.some(([lo, hi]) => seq >= lo && seq <= hi)

function minus(ranges, cut) {
  const out = []
  for (const [lo, hi] of ranges) {
    let from = lo
    for (const [a, b] of cut) {
      if (b < from || a > hi) continue
      if (a > from) out.push([from, a - 1])
      from = Math.max(from, b + 1)
      if (from > hi) break
    }
    if (from <= hi) out.push([from, hi])
  }
  return out
}

function readRanges(v) {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) return null
  const out = []
  for (const r of v) {
    if (!Array.isArray(r) || r.length !== 2 || !isSeq(r[0]) || !isSeq(r[1]) || r[0] > r[1]) return null
    out.push([r[0], r[1]])
  }
  return out
}

function readCursor(c) {
  if (!c || !isSeq(c.delivered_seq) || !isSeq(c.acked_seq)) return null
  const ahead = readRanges(c.acked_ahead)
  if (!Array.isArray(c.acked_ahead) || !ahead) return null
  return { delivered_seq: c.delivered_seq, acked_seq: c.acked_seq, acked_ahead: norm(ahead) }
}

function readRoom(r) {
  if (!r || !isSeq(r.last_seq)) return null
  const todo = readRanges(r.todo)
  const other = readRanges(r.other)
  if (!todo || !other) return null
  return { last_seq: r.last_seq, todo: norm(todo), all: norm([...todo, ...other]) }
}

function readBoth(cursor, room) {
  const c = readCursor(cursor)
  const r = readRoom(room)
  if (!c || !r) return null
  const top = c.acked_ahead.length ? c.acked_ahead[c.acked_ahead.length - 1][1] : -1
  if (c.acked_seq > r.last_seq || top > r.last_seq) return null
  return { c, r }
}

function advance(c, r, newlyHandled, delivered) {
  const last = r.last_seq
  const handled = norm([...clip([...c.acked_ahead, ...newlyHandled], 0, last), [0, c.acked_seq]])
  const open = minus(clip(r.todo, c.acked_seq + 1, last), handled)
  const acked = Math.max(c.acked_seq, open.length ? open[0][0] - 1 : last)
  const ahead = clip(handled, acked + 1, Number.MAX_SAFE_INTEGER)
  const aheadTop = ahead.length ? ahead[ahead.length - 1][1] : -1
  const deliveredSeq = Math.max(c.delivered_seq, delivered === null ? -1 : Math.min(delivered, last), acked, aheadTop)
  const ackedMoved = acked !== c.acked_seq || JSON.stringify(ahead) !== JSON.stringify(c.acked_ahead)
  return {
    ok: true,
    cursor: { delivered_seq: deliveredSeq, acked_seq: acked, acked_ahead: ahead },
    moved: { acked: ackedMoved, delivered: deliveredSeq > c.delivered_seq },
  }
}

export function roomCursorStep(cursor, room, event) {
  const both = readBoth(cursor, room)
  if (!both || !event) return BAD
  const { c, r } = both
  if (event.t === 'delivered') return isSeq(event.upto) ? advance(c, r, [], event.upto) : BAD
  if (event.t !== 'ack') return BAD
  const seqs = event.seqs ?? null
  const upto = event.upto ?? null
  if (seqs === null && upto === null) return BAD
  if (seqs !== null && (!Array.isArray(seqs) || seqs.length > ROOM_ACK_MAX || !seqs.every(isInt))) return BAD
  if (upto !== null && !isSeq(upto)) return BAD
  const newlyHandled = (seqs ?? []).filter((seq) => has(r.all, seq)).map((seq) => [seq, seq])
  if (upto > 0) newlyHandled.push([1, upto])
  return advance(c, r, newlyHandled, null)
}

export function roomCursorPending(cursor, room, limit) {
  const both = readBoth(cursor, room)
  if (!both) return BAD
  const { c, r } = both
  const n = Math.min(Math.max(isInt(limit) ? limit : ROOM_PENDING_MAX, 1), ROOM_PENDING_MAX)
  const seqs = []
  for (const [lo, hi] of minus(clip(r.todo, c.acked_seq + 1, Number.MAX_SAFE_INTEGER), c.acked_ahead)) {
    for (let seq = lo; seq <= hi && seqs.length < n; seq++) seqs.push(seq)
    if (seqs.length >= n) break
  }
  return { ok: true, seqs }
}
