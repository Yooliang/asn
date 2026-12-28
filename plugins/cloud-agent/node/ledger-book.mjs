import fs from 'node:fs'
import path from 'node:path'
import { ledgerCut, ledgerFill, ledgerHotRow, ledgerIntake, ledgerLetterPhase, ledgerLetterStep, ledgerOldDays, LEDGER_LIMITS, LEDGER_VERSION } from './inbox-ledger.mjs'
import { answering, fileNames, isCount, isMsg, isObj, leftovers, note, number, passed, Refused, removeFile, rowEnd, syncDir } from './ledger-files.mjs'
import { ROOM_ACK_MAX } from './room-cursor.mjs'

const isText = v => typeof v === 'string' && v !== ''
export const isPerson = member => member.startsWith('u:')
const inside = (ranges, seq) => ranges.some(([lo, hi]) => seq >= lo && seq <= hi)
export const settled = (cursor, seq) => seq <= cursor.acked_seq || inside(cursor.acked_ahead, seq)
const phase = (letter, now) => ledgerLetterPhase({ letter, now }).phase
const eventOf = (e, seq, m, at, more) => ({ v: LEDGER_VERSION, e, seq, m, at, ...more })

function joinCursor(cursor, other) {
  cursor.delivered_seq = Math.max(cursor.delivered_seq, number(other.delivered_seq))
  const spans = [[0, Math.max(cursor.acked_seq, number(other.acked_seq))], ...cursor.acked_ahead, ...(other.acked_ahead ?? [])]
  const out = []
  for (const [lo, hi] of spans.sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1)
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi)
    else out.push([lo, hi])
  }
  cursor.acked_seq = out[0][1]
  cursor.acked_ahead = out.slice(1)
}

function newSeat(visible, cloud, letters) {
  const read_seq = Math.max(number(cloud?.read_seq), visible)
  const open = Object.entries(letters).filter(([, l]) => l.end === null).map(([seq]) => Number(seq))
  const acked_seq = Math.max(isCount(cloud?.acked_seq) ? cloud.acked_seq : Math.min(read_seq, ...open.map(seq => seq - 1)), visible)
  const cursor = { delivered_seq: 0, acked_seq, acked_ahead: [] }
  return { read_seq, visible_from_seq: visible, left_at_seq: null, cursor, reported: { read_seq, ...structuredClone(cursor) } }
}

function seatMembers(room, members, cursors, starts) {
  const unplaced = []
  for (const { id, visible_from_seq: visible, label } of members) {
    const seat = room.seats[id]
    if (!isCount(visible)) {
      if (!seat || seat.left_at_seq !== null) { note(`[ledger] ${room.id} 新成員沒有帶看得到的起點，先不入座`); unplaced.push(id) }
      continue
    }
    if (seat) Object.assign(seat, { visible_from_seq: visible, left_at_seq: null })
    else room.seats[id] = newSeat(visible, cursors[id] ?? starts[id], room.letters(id))
    if (label !== undefined) room.seats[id].label = label
  }
  const here = members.map(m => m.id)
  for (const id of room.live().filter(m => !here.includes(m))) room.seats[id].left_at_seq = room.end
  room.seatsLost &&= unplaced.length > 0
  return unplaced
}

function doneInCloud(room, member, cloud, now) {
  const seat = room.seat(member)
  const low = Math.max(seat.cursor.acked_seq, seat.visible_from_seq)
  const letters = room.letters(member)
  const theirs = { acked_seq: number(cloud.acked_seq), acked_ahead: cloud.acked_ahead ?? [] }
  return room.rowsAfter(low)
    .filter(r => isMsg(r) && r.seq > low && settled(theirs, r.seq) && (letters[r.seq]?.end ?? null) === null)
    .filter(r => r.per[member]?.for_me === true || letters[r.seq]?.tries > 0)
    .map(r => eventOf('done', r.seq, member, now, { by: 'cloud' }))
}

export const ledgerSeats = answering((ledger, book) => {
  const room = ledger.open(book, { look: true })
  return { ok: true, seats: room.live().map(id => ({ id, label: room.seats[id].label ?? null, acked_seq: room.seats[id].cursor.acked_seq })) }
})

function pullFrom(room) {
  if (room.end > 0) return room.end
  const starts = room.live().map(m => Math.max(room.seats[m].cursor.acked_seq - LEDGER_LIMITS.context, room.seats[m].visible_from_seq))
  return starts.length ? Math.min(...starts) : 0
}

export const ledgerSync = answering((ledger, book, { kind, members, cursors = {}, starts = {} }, now) => {
  const room = ledger.open(book, { make: true })
  if (kind) room.kind = kind
  const unplaced = members ? seatMembers(room, members, cursors, starts) : []
  const events = [], backfilled = {}
  for (const member of room.live()) {
    const theirs = cursors[member]
    if (!isObj(theirs)) continue
    const done = doneInCloud(room, member, theirs, now)
    if (done.length) { backfilled[member] = done.map(e => e.seq); events.push(...done) }
    const seat = room.seats[member]
    seat.read_seq = Math.max(seat.read_seq, number(theirs.read_seq))
    seat.reported.read_seq = Math.max(seat.reported.read_seq, number(theirs.read_seq))
    joinCursor(seat.cursor, theirs)
    joinCursor(seat.reported, theirs)
  }
  if (room.dirty) room.rewriteHot()
  room.addEvents(events)
  const missing = room.missing()
  room.save()
  return { ok: true, written_seq: pullFrom(room), backfilled, missing, unplaced }
})

function pageOf(room, batch) {
  if (!isObj(batch.views) || !isCount(batch.last_seq)) throw new Refused('bad_request')
  const seen = new Map()
  for (const [member, list] of Object.entries(batch.views)) {
    if (!Array.isArray(list)) throw new Refused('bad_request')
    for (const view of list) {
      if (!isCount(view?.seq) || view.seq < 1) throw new Refused('bad_request')
      const one = seen.get(view.seq) ?? {}
      if (one[member]) throw new Refused('bad_request')
      seen.set(view.seq, { ...one, [member]: view })
    }
  }
  const rows = []
  let topLost = null
  for (const seq of [...seen.keys()].sort((a, b) => a - b)) {
    const made = ledgerHotRow({ views: seen.get(seq) })
    topLost = made.ok ? null : seq
    if (made.ok) rows.push(made.row)
    else note(`[ledger] ${room.id} 第 ${seq} 號缺必要欄位，先佔位`)
  }
  const full = batch.full === true
  return topLost !== null && full ? { rows, last: topLost, full: false } : { rows, last: batch.last_seq, full }
}

function takeRows(room, page, batch) {
  const got = passed(ledgerIntake({
    written_seq: room.end, since: batch.since, seen_from: batch.seen_from, push: batch.push === true, rows: page.rows, last_seq: page.last, full: page.full,
  }))
  room.addRows(got.rows)
  return got.rows
}

function fillRows(room, member, page, batch) {
  const { since } = batch
  if (!isCount(since) || since < room.seat(member).visible_from_seq) throw new Refused('bad_request')
  const fresh = []
  const patch = rows => {
    const got = passed(ledgerFill({ rows, member, since, got: page.rows, last_seq: page.last, full: page.full }))
    const had = new Set(rows.filter(r => r.per?.[member]).map(r => r.seq))
    fresh.push(...got.rows.filter(r => r.per?.[member]?.for_me === true && !had.has(r.seq)))
    return JSON.stringify(got.rows) === JSON.stringify(rows) ? null : got.rows
  }
  const hot = patch(room.hot)
  for (const span of room.archives.filter(a => a.to > since)) {
    const rows = patch(room.archiveRows(span))
    if (rows) { room.rewriteArchive(span.day, rows); room.ledger.step('archive') }
  }
  if (hot) { room.hot = hot; room.rewriteHot() }
  return fresh.sort((a, b) => a.seq - b.seq)
}

function toWake(room, rows, only) {
  const woken = {}
  for (const member of room.live().filter(m => !only || m === only)) {
    const seat = room.seats[member], letters = room.letters(member)
    const fresh = rows.filter(r => r.per?.[member]?.for_me === true && r.seq > seat.visible_from_seq && !settled(seat.cursor, r.seq) && !letters[r.seq]?.end)
    if (fresh.length) woken[member] = fresh.map(r => r.seq)
  }
  return woken
}

export const ledgerAccept = answering((ledger, book, batch) => {
  const room = ledger.open(book)
  if (!room.live().length) throw new Refused('not_member')
  const page = pageOf(room, batch)
  const fresh = batch.fill ? fillRows(room, batch.fill, page, batch) : takeRows(room, page, batch)
  const missing = room.missing()
  room.save()
  const pull = batch.fill ? Boolean(missing[batch.fill]) : batch.last_seq > room.end
  return { ok: true, written_seq: room.end, pull, woken: toWake(room, fresh, batch.fill), missing }
})

export const ledgerReport = answering((ledger, book) => {
  const room = ledger.open(book)
  const members = {}
  for (const member of room.live()) {
    const { cursor, reported: told, read_seq, label } = room.seats[member]
    const above = key => (cursor[key] > told[key] ? cursor[key] : null)
    const read = read_seq > told.read_seq ? room.rowsAfter(told.read_seq).filter(r => isMsg(r) && r.seq > told.read_seq && r.seq <= read_seq).at(-1)?.seq ?? null : null
    const seqs = cursor.acked_ahead.flatMap(([lo, hi]) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)).filter(seq => !settled(told, seq))
    const owe = { delivered: above('delivered_seq'), read, upto: above('acked_seq'), seqs: seqs.slice(0, ROOM_ACK_MAX) }
    if (owe.delivered !== null || owe.read !== null || owe.upto !== null || seqs.length) members[member] = { ...owe, more: seqs.length > ROOM_ACK_MAX, label: label ?? null }
  }
  return { ok: true, members }
})

export const ledgerReported = answering((ledger, book, sent) => {
  const room = ledger.open(book)
  for (const [member, told] of Object.entries(sent)) {
    const seat = room.seats[member]
    if (!seat) continue
    seat.reported.read_seq = Math.max(seat.reported.read_seq, Math.min(number(told.read), seat.read_seq))
    joinCursor(seat.reported, {
      delivered_seq: Math.min(number(told.delivered), seat.cursor.delivered_seq), acked_seq: Math.min(number(told.upto), seat.cursor.acked_seq),
      acked_ahead: (told.seqs ?? []).filter(isCount).map(seq => [seq, seq]),
    })
  }
  room.save()
  return { ok: true }
})

const shown = (row, member) => ({ seq: row.seq, at_ms: row.at_ms, msg: row.msg, own: row.per[member] ?? {} })

export const ledgerMailbox = answering((ledger, now, { all = false } = {}) => {
  const letters = [], broken = {}
  for (const id of ledger.rooms()) {
    let room
    try { room = ledger.open({ room: id }, { look: true }) } catch (e) {
      if (!(e instanceof Refused)) throw e
      if (e.answer.error !== 'not_member') broken[id] = e.answer.error
      continue
    }
    for (const member of room.live().filter(m => !isPerson(m))) {
      const { visible_from_seq: visible, cursor, label } = room.seats[member]
      const mine = room.letters(member)
      const from = Math.max(cursor.acked_seq, visible)
      for (const row of room.rowsAfter(from).filter(r => isMsg(r) && r.seq > (all ? visible : from))) {
        const letter = mine[row.seq]
        if (row.per[member]?.for_me !== true && !(letter?.tries > 0)) continue
        const over = letter?.end ?? (settled(cursor, row.seq) ? 'done' : null)
        if (over && !all) continue
        letters.push({ room: id, kind: room.kind, member, label: label ?? null, phase: over ?? phase(letter, now), by: letter?.by ?? null, ...shown(row, member) })
      }
    }
  }
  return { ok: true, letters: letters.sort((a, b) => a.at_ms - b.at_ms || a.seq - b.seq), broken }
})

export const ledgerTake = answering((ledger, book, member, seq, by, now) => {
  if (!isText(by) || isPerson(member)) throw new Refused('bad_request')
  const room = ledger.open(book)
  const seat = room.seat(member)
  passed(room.advance(member))
  const { visible_from_seq: visible, cursor } = seat
  const letters = room.letters(member)
  const owed = room.rowsAfter(Math.max(cursor.acked_seq, visible))
    .filter(r => isMsg(r) && r.seq > visible && !settled(cursor, r.seq) && !letters[r.seq]?.end && (r.per[member]?.for_me === true || letters[r.seq]?.tries > 0)).map(r => r.seq)
  if (!owed.includes(seq)) throw new Refused('no_message')
  const event = eventOf('claimed', seq, member, now, { by, until: now + LEDGER_LIMITS.claim_ms })
  const step = ledgerLetterStep({ letter: letters[seq], event })
  if (!step.ok) throw new Refused(step.refused ?? 'bad_request')
  room.addEvents([event])
  const next = owed.find(s => s !== seq && !letters[s]?.by)
  seat.read_seq = Math.max(seat.read_seq, next === undefined ? room.end : next - 1)
  room.save()
  return { ok: true, read_seq: seat.read_seq }
})

export const ledgerMark = answering((ledger, book, member, mark, now) => {
  const room = ledger.open(book)
  const seat = room.seat(member)
  const { step, seqs, by, why, reply_seq, replied } = mark
  if (!['injected', 'done', 'failed', 'replied'].includes(step) || !Array.isArray(seqs) || !seqs.length || !seqs.every(isCount)) throw new Refused('bad_request')
  const letters = room.letters(member)
  const rows = room.rowsAfter(Math.min(...seqs) - 1)
  const events = [], marked = [], refused = [], gave_up = []
  for (const seq of seqs) {
    if (seq <= seat.visible_from_seq || !rows.some(r => isMsg(r) && r.seq === seq)) { refused.push([seq, 'no_message']); continue }
    for (const kind of step === 'done' && (replied === true || isCount(reply_seq)) ? ['done', 'replied'] : [step]) {
      if (kind === 'replied' && letters[seq]?.replied) continue
      const event = eventOf(kind, seq, member, now, {
        ...(isText(by) ? { by } : {}), ...(kind === 'replied' && isCount(reply_seq) ? { reply_seq } : {}),
        ...(kind === 'failed' ? { ...(isText(why) ? { why: [...why].slice(0, 80).join('') } : {}), ...(mark.final === true ? { final: true } : {}), ...(mark.soon === true ? { soon: true } : {}) } : {}),
      })
      const got = ledgerLetterStep({ letter: letters[seq], event })
      if (!got.ok) { refused.push([seq, got.refused ?? 'bad_request']); continue }
      letters[seq] = got.letter
      events.push(event)
      marked.push([seq, kind])
      if (kind === 'failed' && got.letter.end === 'failed') gave_up.push(seq)
    }
  }
  room.addEvents(events)
  room.settle(member)
  room.save()
  return { ok: true, acked_seq: seat.cursor.acked_seq, marked, refused, gave_up }
})

function eachRoom(ledger, act) {
  const rooms = {}, broken = {}
  for (const id of ledger.rooms()) {
    const got = answering(() => act({ room: id }, id))()
    if (got?.error) broken[id] = got.error
    else if (got) rooms[id] = got
  }
  return { ok: true, rooms, broken }
}

export const ledgerBoot = answering(ledger => {
  for (const file of leftovers(ledger)) removeFile(file)
  return eachRoom(ledger, book => {
    const room = ledger.open(book, { make: true })
    if (room.dirty) room.rewriteHot()
    room.missing()
    room.save()
    return null
  })
})

export const ledgerTrim = answering((ledger, book, now) => {
  const room = ledger.open(book)
  const cut = passed(ledgerCut({ rows: room.hot, seats: room.seats, last_day: room.archives.at(-1)?.day ?? null, now }))
  for (const { day, from, to } of cut.files) room.addArchive({ day, from, to }, room.hot.filter(r => r.seq >= from && rowEnd(r) <= to))
  room.save()
  if (cut.keep_from !== null) { room.hot = room.hot.filter(r => r.seq >= cut.keep_from); room.rewriteHot() }
  const cutTo = room.archives.at(-1)?.to ?? room.cleared_to
  room.dropEvents(ev => isObj(ev) && room.seats[ev.m] && ev.seq <= Math.min(room.seats[ev.m].cursor.acked_seq, cutTo))
  return { ok: true, files: cut.files, lagging: cut.lagging }
})

export const ledgerPurge = answering((ledger, now) => eachRoom(ledger, (book, id) => {
  const room = ledger.open(book)
  const days = [...new Set([...ledger.archiveDays(id), ...room.archives.map(a => a.day)])]
  const old = passed(ledgerOldDays({ days, now })).days
  if (!old.length) return null
  room.cleared_to = Math.max(room.cleared_to, ...room.archives.filter(a => old.includes(a.day)).map(a => a.to))
  room.archives = room.archives.filter(a => !old.includes(a.day))
  room.save()
  for (const day of old) { removeFile(ledger.archiveFile(id, day)); ledger.step('deleted') }
  return old
}))

export const ledgerSweep = answering((ledger, now) => eachRoom(ledger, book => {
  const room = ledger.open(book)
  const events = [], gave_up = {}
  for (const member of room.live()) {
    for (const [seq, letter] of Object.entries(room.letters(member)).filter(([, l]) => phase(l, now) === 'spent')) {
      const event = eventOf('failed', Number(seq), member, now, { by: 'sweep', why: 'spent', final: true })
      if (!ledgerLetterStep({ letter, event }).ok) continue
      events.push(event)
      gave_up[member] = [...(gave_up[member] ?? []), event.seq]
    }
  }
  if (!events.length) return null
  room.addEvents(events)
  room.missing()
  room.save()
  return gave_up
}))

export const ledgerWipe = answering(ledger => {
  if (!ledger.writing) throw new Refused('not_writer')
  const files = leftovers(ledger, name => !name.endsWith('.lock'))
  for (const file of files.sort((a, b) => Number(b.endsWith('.state.json')) - Number(a.endsWith('.state.json')))) removeFile(file)
  removeFile(path.join(ledger.root, 'accounts.json'))
  for (const id of fileNames(path.join(ledger.root, 'archive'))) fs.rmdirSync(path.join(ledger.root, 'archive', id))
  if (ledger.used()) syncDir(path.join(ledger.root, 'rooms'))
  return { ok: true }
})
