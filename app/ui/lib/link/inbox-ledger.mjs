import { roomCursorStep, ROOM_ACK_MAX } from './room-cursor.mjs'

export const LEDGER_VERSION = 1
export const LEDGER_LIMITS = Object.freeze({
  claim_ms: 600000, skew_ms: 60000, retry_ms: 60000, tries: 4,
  context: 10, fresh: 20,
  hot_days: 7, hold_days: 30, hot_rows: 5000, archive_days: 90,
})

const DAY_MS = 86400000
const SHARED_KEYS = ['at', 'from', 'from_node', 'from_name', 'from_kind', 'relation', 'from_label', 'from_display_label', 'from_owner_name', 'trust', 'body',
  'mentions', 'is_seed', 'expects_reply', 'reply_to_seq', 'legacy_id', 'voice', 'forwarded_from', 'about_partner_id', 'sys_topic']
const ATTACHMENT_KEYS = ['id', 'kind', 'name', 'mime', 'bytes', 'width', 'height', 'expired']
const CHANGING_KEYS = ['seq', 'attachments', 'pending', 'read_count', 'read_total', 'read_by', 'unread_by', 'wake_info']
const EVENTS = ['claimed', 'injected', 'done', 'failed', 'replied']
const AT_RE = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

const bad = () => ({ error: 'bad_request' })
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isText = (v) => typeof v === 'string' && v !== ''
const isCount = (v) => Number.isSafeInteger(v) && v >= 0
const isRowSeq = (v) => isCount(v) && v > 0
const pick = (from, keys) => Object.fromEntries(keys.filter((k) => from[k] !== undefined && from[k] !== null).map((k) => [k, from[k]]))
const inRanges = (ranges, seq) => ranges.some(([lo, hi]) => seq >= lo && seq <= hi)
const gapRow = (seq, to, unseen = false) => ({ v: LEDGER_VERSION, k: 'gap', seq, to, ...(unseen ? { unseen: true } : {}) })
const gapRows = (from, to, seen_from) => from > to ? [] : [
  ...(from <= seen_from ? [gapRow(from, Math.min(to, seen_from), true)] : []),
  ...(to > seen_from ? [gapRow(Math.max(from, seen_from + 1), to)] : []),
]
const rowEnd = (row) => row.k === 'gap' ? row.to : row.seq
const forMe = (row, member) => row.per[member]?.for_me === true

function messageMs(text) {
  if (typeof text !== 'string' || !AT_RE.test(text)) return null
  const day = new Date(`${text.slice(0, 10)}T00:00:00Z`)
  const ms = Date.parse(text)
  return Number.isNaN(ms) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== text.slice(0, 10) ? null : ms
}

function goodRow(row) {
  if (!isObj(row) || row.v !== LEDGER_VERSION || !isRowSeq(row.seq)) return false
  if (row.k === 'gap') return isCount(row.to) && row.to >= row.seq
  return row.k === 'msg' && isCount(row.at_ms) && isObj(row.msg) && isText(row.msg.from) && typeof row.msg.body === 'string'
    && isObj(row.per) && Object.values(row.per).every(isObj)
}

function goodRows(rows) {
  if (!Array.isArray(rows) || !rows.every(goodRow)) return false
  return rows.every((row, i) => i === 0 || row.seq > rowEnd(rows[i - 1]))
}

export function ledgerHotRow({ views }) {
  if (!isObj(views)) return bad()
  const members = Object.keys(views).sort()
  const first = views[members[0]]
  if (!members.every((m) => m !== '' && isObj(views[m]) && views[m].seq === first.seq)) return bad()
  if (!first || !isRowSeq(first.seq) || !isText(first.from) || typeof first.body !== 'string') return bad()
  const at_ms = messageMs(first.at)
  if (at_ms === null || at_ms < 0) return bad()
  const msg = pick(first, SHARED_KEYS)
  if (Array.isArray(first.attachments) && first.attachments.length) msg.attachments = first.attachments.filter(isObj).map((a) => pick(a, ATTACHMENT_KEYS))
  const shared = new Set([...SHARED_KEYS, ...CHANGING_KEYS])
  const per = Object.fromEntries(members.map((m) => [m, pick(views[m], Object.keys(views[m]).filter((k) => !shared.has(k)))]))
  return { ok: true, row: { v: LEDGER_VERSION, k: 'msg', seq: first.seq, at_ms, msg, per } }
}

export function ledgerScan({ lines }) {
  if (!Array.isArray(lines) || !lines.every((l) => typeof l === 'string')) return bad()
  const badLines = []
  const found = []
  lines.forEach((line, i) => {
    if (line.trim() === '') return
    let row = null
    try { row = JSON.parse(line) } catch { badLines.push(i + 1); return }
    if (goodRow(row)) found.push({ row, line: i + 1 })
    else badLines.push(i + 1)
  })
  found.sort((a, b) => a.row.seq - b.row.seq || a.line - b.line)
  const rows = []
  const repeated = []
  const holes = []
  for (const { row, line } of found) {
    const last = rows.length ? rowEnd(rows[rows.length - 1]) : row.seq - 1
    if (row.seq <= last) { repeated.push(line); continue }
    if (row.seq > last + 1) holes.push([last + 1, row.seq - 1])
    rows.push(row)
  }
  return { ok: true, rows, bad: badLines, repeated: repeated.sort((a, b) => a - b), holes, written_seq: rows.length ? rowEnd(rows[rows.length - 1]) : 0 }
}

export function ledgerIntake({ written_seq, since, seen_from, rows, last_seq, full, push }) {
  if (!isCount(written_seq) || !isCount(last_seq) || !Array.isArray(rows) || !rows.every((r) => goodRow(r) && r.k === 'msg')) return bad()
  const sorted = [...rows].sort((a, b) => a.seq - b.seq)
  if (sorted.some((r, i) => i > 0 && r.seq === sorted[i - 1].seq)) return bad()
  const out = []
  let at = written_seq
  if (push === true) {
    for (const row of sorted) {
      if (row.seq <= at) continue
      if (row.seq > at + 1) return { ok: true, rows: out, written_seq: at, pull: true }
      out.push(row)
      at = row.seq
    }
    return { ok: true, rows: out, written_seq: at, pull: at < last_seq }
  }
  if (!isCount(since) || !isCount(seen_from) || seen_from > since || (since > written_seq && written_seq > 0) || (full === true && !sorted.length) || sorted.some((r) => r.seq <= since)) return bad()
  if (last_seq < since) return { error: 'cloud_behind' }
  const unseen_to = written_seq === 0 ? since : seen_from
  for (const row of sorted) {
    if (row.seq <= at) continue
    out.push(...gapRows(at + 1, row.seq - 1, unseen_to))
    out.push(row)
    at = row.seq
  }
  if (full !== true && last_seq > at) {
    out.push(...gapRows(at + 1, last_seq, unseen_to))
    at = last_seq
  }
  return { ok: true, rows: out, written_seq: at, pull: at < last_seq }
}

export function ledgerFill({ rows, member, since, got, last_seq, full }) {
  if (!goodRows(rows) || !isText(member) || !isCount(since) || !isCount(last_seq) || !Array.isArray(got)) return bad()
  if (!got.every((r) => goodRow(r) && r.k === 'msg' && r.seq > since && isObj(r.per[member])) || (full === true && !got.length)) return bad()
  if (last_seq < since) return { error: 'cloud_behind' }
  const fresh = new Map(got.map((r) => [r.seq, r]))
  const end = rows.length ? rowEnd(rows[rows.length - 1]) : 0
  const upto = Math.min(end, full === true ? Math.max(...fresh.keys()) : last_seq)
  const out = []
  for (const row of rows) {
    if (row.k === 'msg') {
      const mine = row.per[member] ?? fresh.get(row.seq)?.per[member] ?? (row.seq > since && row.seq <= upto ? {} : null)
      out.push(mine ? { ...row, per: { ...row.per, [member]: mine } } : row)
      continue
    }
    const gap = (from, to) => {
      if (from > to) return
      if (row.unseen !== true) { out.push(gapRow(from, to)); return }
      out.push(...[[from, Math.min(to, since), true], [Math.max(from, since + 1), Math.min(to, upto), false], [Math.max(from, since + 1, upto + 1), to, true]]
        .filter(([lo, hi]) => lo <= hi).map(([lo, hi, unseen]) => gapRow(lo, hi, unseen)))
    }
    let from = row.seq
    for (const seq of [...fresh.keys()].filter((s) => s >= row.seq && s <= row.to).sort((a, b) => a - b)) {
      gap(from, seq - 1)
      out.push(fresh.get(seq))
      from = seq + 1
    }
    gap(from, row.to)
  }
  return { ok: true, rows: out, upto }
}

const newLetter = () => ({ tries: 0, by: null, claimed_at: 0, until: 0, retry_at: 0, injected: false, replied: false, end: null, why: null })
const isHeld = (letter, now) => letter.by !== null && now <= letter.until && now >= letter.claimed_at - LEDGER_LIMITS.skew_ms
const retryWait = (letter) => LEDGER_LIMITS.retry_ms * 2 ** Math.max(letter.tries - 1, 0)
const isWaiting = (letter, now) => now < letter.retry_at && now >= letter.retry_at - retryWait(letter) - LEDGER_LIMITS.skew_ms

function goodEvent(ev) {
  if (!isObj(ev) || ev.v !== LEDGER_VERSION || !EVENTS.includes(ev.e) || !isRowSeq(ev.seq) || !isText(ev.m) || !isCount(ev.at)) return false
  if (ev.e === 'claimed') return isText(ev.by) && isCount(ev.until) && ev.until > ev.at
  return ev.e !== 'injected' || isText(ev.by)
}

const refuse = (letter, refused) => ({ letter, refused })

function claimLetter(letter, ev) {
  const held = isHeld(letter, ev.at)
  if (held && letter.by !== ev.by) return refuse(letter, 'taken')
  if (held) return { letter: { ...letter, claimed_at: ev.at, until: ev.until } }
  if (letter.tries >= LEDGER_LIMITS.tries) return refuse(letter, 'spent')
  if (isWaiting(letter, ev.at)) return refuse(letter, 'wait')
  return { letter: { ...letter, tries: letter.tries + 1, by: ev.by, claimed_at: ev.at, until: ev.until, injected: false } }
}

function failLetter(letter, ev) {
  const spent = letter.tries >= LEDGER_LIMITS.tries
  const holder = letter.by !== null && letter.by === ev.by
  if (!holder && !(ev.final === true && spent && !isHeld(letter, ev.at))) return refuse(letter, 'not_holder')
  const why = isText(ev.why) ? ev.why : null
  if (ev.final === true || spent) return { letter: { ...letter, by: null, end: 'failed', why } }
  return { letter: { ...letter, by: null, injected: false, why, retry_at: ev.soon === true ? ev.at : ev.at + retryWait(letter) } }
}

function stepLetter(letter, ev) {
  if (ev.e === 'replied') return { letter: { ...letter, replied: true } }
  if (letter.end !== null) return refuse(letter, 'settled')
  if (ev.e === 'done') return { letter: { ...letter, by: null, end: 'done' } }
  if (ev.e === 'claimed') return claimLetter(letter, ev)
  if (ev.e === 'failed') return failLetter(letter, ev)
  return letter.by === ev.by ? { letter: { ...letter, injected: true } } : refuse(letter, 'not_holder')
}

export function ledgerLetterStep({ letter, event }) {
  if (!goodEvent(event)) return bad()
  const r = stepLetter(letter ?? newLetter(), event)
  return { ok: r.refused === undefined, ...r }
}

export function ledgerLetters({ events, member }) {
  if (!Array.isArray(events) || !isText(member)) return bad()
  const letters = {}
  const badEvents = []
  events.forEach((ev, i) => {
    if (!goodEvent(ev)) { badEvents.push(i + 1); return }
    if (ev.m !== member) return
    const r = stepLetter(letters[ev.seq] ?? newLetter(), ev)
    if (r.refused === undefined) letters[ev.seq] = r.letter
  })
  return { ok: true, letters, bad: badEvents }
}

export function ledgerLetterPhase({ letter, now }) {
  if (!isCount(now)) return bad()
  const l = letter ?? newLetter()
  const phase = l.end ?? (isHeld(l, now) ? 'held' : l.tries >= LEDGER_LIMITS.tries ? 'spent' : isWaiting(l, now) ? 'wait' : 'open')
  return { ok: true, phase }
}

const owes = (row, member, letters) => forMe(row, member) || letters[row.seq]?.tries > 0 || Boolean(letters[row.seq]?.end)
const phaseOf = (letters, seq, now) => ledgerLetterPhase({ letter: letters[seq], now }).phase

function uncovered(rows, from, last) {
  let next = from + 1
  for (const row of rows) {
    if (rowEnd(row) < next) continue
    if (row.seq > next) return [next, Math.min(row.seq - 1, last)]
    next = rowEnd(row) + 1
  }
  return next <= last ? [next, last] : null
}

function unknownTo(rows, member, seat, last) {
  const from = Math.max(seat.cursor.acked_seq, seat.visible_from_seq) + 1
  const out = []
  for (const row of rows) {
    const lo = Math.max(row.seq, from)
    const hi = Math.min(rowEnd(row), last)
    if (lo > hi || !(row.k === 'gap' ? row.unseen === true : row.per[member] === undefined && !inRanges(seat.cursor.acked_ahead, row.seq))) continue
    const tail = out[out.length - 1]
    if (tail && tail[1] === lo - 1) tail[1] = hi
    else out.push([lo, hi])
  }
  return out.length ? out : null
}

function readSeat(seat) {
  if (!isObj(seat) || !isCount(seat.read_seq) || !isCount(seat.visible_from_seq) || !isObj(seat.cursor) || !isCount(seat.cursor.acked_seq)) return null
  const { acked_ahead } = seat.cursor
  return Array.isArray(acked_ahead) && acked_ahead.every((r) => Array.isArray(r) && r.length === 2 && r.every(isCount)) ? seat : null
}

export function ledgerAdvance({ rows, letters, member, seat, last_seq }) {
  const s = readSeat(seat)
  if (!s || !goodRows(rows) || !isObj(letters) || !isText(member) || !isCount(last_seq)) return bad()
  const acked = s.cursor.acked_seq
  if (acked > last_seq || s.cursor.acked_ahead.some(([, hi]) => hi > last_seq)) return { error: 'need_pull' }
  const missing = uncovered(rows, Math.max(acked, s.visible_from_seq), last_seq)
  if (missing) return { error: 'need_archive', range: missing }
  const unknown = unknownTo(rows, member, s, last_seq)
  if (unknown) return { error: 'need_views', ranges: unknown }
  const mine = rows.filter((r) => r.k === 'msg' && r.seq > Math.max(acked, s.visible_from_seq) && r.seq <= last_seq)
  const spans = (list) => list.map((r) => [r.seq, r.seq])
  const room = { last_seq, todo: spans(mine.filter((r) => owes(r, member, letters))), other: spans(mine.filter((r) => !owes(r, member, letters))) }
  const handled = mine.filter((r) => letters[r.seq]?.end && !inRanges(s.cursor.acked_ahead, r.seq)).map((r) => r.seq)
  let step = roomCursorStep(s.cursor, room, { t: 'delivered', upto: last_seq })
  for (let i = 0; !step.error && i < handled.length; i += ROOM_ACK_MAX) step = roomCursorStep(step.cursor, room, { t: 'ack', seqs: handled.slice(i, i + ROOM_ACK_MAX) })
  if (step.error) return bad()
  const now = step.cursor
  return { ok: true, cursor: now, room, report: {
    delivered: now.delivered_seq > s.cursor.delivered_seq ? now.delivered_seq : null,
    upto: now.acked_seq > acked ? now.acked_seq : null,
    seqs: handled.filter((seq) => seq > now.acked_seq),
  } }
}

export function ledgerWindow({ rows, letters, member, seat, last_seq, now }) {
  if (!isObj(seat) || (seat.left_at_seq !== undefined && seat.left_at_seq !== null)) return { error: 'not_member' }
  const s = readSeat(seat)
  if (!s || !goodRows(rows) || !isObj(letters) || !isText(member) || !isCount(last_seq) || !isCount(now)) return bad()
  const { acked_seq: acked, acked_ahead: ahead } = s.cursor
  const missing = uncovered(rows, Math.max(Math.min(acked, s.read_seq), s.visible_from_seq), last_seq)
  if (missing) return { error: 'need_archive', range: missing }
  const unknown = unknownTo(rows, member, s, last_seq)
  if (unknown) return { error: 'need_views', ranges: unknown }
  const seen = rows.filter((r) => r.k === 'msg' && r.seq > s.visible_from_seq && r.seq <= last_seq)
  const settled = (seq) => seq <= acked || inRanges(ahead, seq)
  const waiting = seen.filter((r) => r.seq <= s.read_seq && !settled(r.seq) && owes(r, member, letters) && phaseOf(letters, r.seq, now) === 'open')
  const again = waiting.slice(0, LEDGER_LIMITS.fresh)
  const fresh = []
  let read_to = last_seq
  for (const r of seen.filter((x) => x.seq > s.read_seq)) {
    if (again.length + fresh.length >= LEDGER_LIMITS.fresh) {
      read_to = fresh.length ? fresh[fresh.length - 1].seq : s.read_seq
      break
    }
    if (!owes(r, member, letters) || (!settled(r.seq) && phaseOf(letters, r.seq, now) === 'open')) fresh.push(r)
  }
  const again_seqs = again.map((r) => r.seq)
  const context = seen.filter((r) => r.seq <= s.read_seq && !again_seqs.includes(r.seq)).slice(-LEDGER_LIMITS.context)
  const start = rows.length ? rows[0].seq : last_seq + 1
  return {
    ok: true,
    context: context.map((r) => r.seq),
    again: again_seqs,
    fresh: fresh.map((r) => r.seq),
    claim: [...again_seqs, ...fresh.filter((r) => owes(r, member, letters)).map((r) => r.seq)],
    read_to: Math.max(read_to, s.read_seq),
    more: waiting.length > again.length || read_to < last_seq,
    context_short: context.length < LEDGER_LIMITS.context && start > s.visible_from_seq + 1,
  }
}

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10)
const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && messageMs(`${v}T00:00:00Z`) !== null

export function ledgerCut({ rows, seats, last_day, now }) {
  if (!goodRows(rows) || !isObj(seats) || !Object.values(seats).every(readSeat) || !isCount(now) || !(last_day === null || last_day === undefined || isDay(last_day))) return bad()
  const live = Object.entries(seats).filter(([, s]) => s.left_at_seq === undefined || s.left_at_seq === null)
  const floor = Math.min(...live.map(([, s]) => Math.min(s.read_seq, s.cursor.acked_seq)), Number.MAX_SAFE_INTEGER)
  const older = (row, days) => now - row.at_ms >= days * DAY_MS
  let left = rows.filter((r) => r.k === 'msg').length
  let cut = 0
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (row.k !== 'msg') continue
    if (!(left > LEDGER_LIMITS.hot_rows || older(row, LEDGER_LIMITS.hold_days) || (older(row, LEDGER_LIMITS.hot_days) && row.seq <= floor))) break
    left -= 1
    cut = i + 1
  }
  const files = []
  let day = last_day ?? ''
  let from = null
  for (const row of rows.slice(0, cut)) {
    from ??= row.seq
    if (row.k !== 'msg') continue
    const own = dayOf(row.at_ms)
    if (own > day) day = own
    const tail = files[files.length - 1]
    if (tail?.day === day) tail.to = row.seq
    else files.push({ day, from, to: row.seq })
    from = null
  }
  const lagging = live.filter(([, s]) => rows.some((r) => r.k === 'msg' && older(r, LEDGER_LIMITS.hot_days) && r.seq > s.cursor.acked_seq)).map(([id]) => id).sort()
  return { ok: true, files, keep_from: files.length ? files[files.length - 1].to + 1 : null, lagging }
}

export function ledgerOldDays({ days, now }) {
  if (!Array.isArray(days) || !days.every(isDay) || !isCount(now)) return bad()
  return { ok: true, days: days.filter((d) => now - (Date.parse(`${d}T00:00:00Z`) + DAY_MS) >= LEDGER_LIMITS.archive_days * DAY_MS) }
}
