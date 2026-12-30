import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ledgerAdvance, ledgerLetters, ledgerOldDays, ledgerScan, LEDGER_VERSION } from './inbox-ledger.mjs'
import { appendDurable, cfg, ensureDir, ID_RE, makeLog, writeAtomic } from './lib.mjs'

const ROWS = '.jsonl'
const LEFTOVER = /\.\d+\.tmp$/
export const note = makeLog()

export class Refused extends Error {
  constructor(code, more = {}) { super(code); this.answer = { error: code, ...more } }
}
export const answering = act => (...args) => {
  try { return act(...args) } catch (e) {
    if (e instanceof Refused) return e.answer
    if (typeof e?.code !== 'string') throw e
    note(`[ledger] ${e.code} ${e.syscall ?? ''}`)
    return { error: 'io' }
  }
}
export const passed = got => { if (got.error) throw new Refused(got.error, got); return got }

export const isCount = v => Number.isSafeInteger(v) && v >= 0
export const number = v => (isCount(v) ? v : 0)
export const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v)
export const isMsg = row => row.k === 'msg'
export const rowEnd = row => (row.k === 'gap' ? row.to : row.seq)
export const gapRow = (seq, to, unseen) => ({ v: LEDGER_VERSION, k: 'gap', seq, to, ...(unseen ? { unseen: true } : {}) })
const linesOf = rows => rows.map(r => JSON.stringify(r) + '\n').join('')

function readText(file) {
  try { return fs.readFileSync(file, 'utf8') } catch (e) { if (e.code === 'ENOENT') return null; throw e }
}
export function fileNames(dir) {
  try { return fs.readdirSync(dir) } catch (e) { if (e.code === 'ENOENT') return []; throw e }
}
let dirSyncTold = false
export function syncDir(dir) {
  const fd = fs.openSync(dir, 'r')
  try { fs.fsyncSync(fd) } catch (e) {
    if (process.platform !== 'win32' || e.code !== 'EPERM') throw e
    if (!dirSyncTold) note('[ledger] Windows 不能把資料夾寫進磁碟，略過這一步，帳本照常用')
    dirSyncTold = true
  } finally { fs.closeSync(fd) }
}
export const removeFile = file => fs.rmSync(file, { force: true })

function replaceFile(file, text) {
  writeAtomic(file, text)
  syncDir(path.dirname(file))
}

const startOf = pid => {
  try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ')[19] } catch { return null }
}
function lives({ pid, start }) {
  if (!Number.isInteger(pid) || pid < 1) return false
  try { process.kill(pid, 0) } catch (e) { if (e.code !== 'EPERM') return false }
  const now = startOf(pid)
  return now === null || start === null || now === start
}

export class Ledger {
  constructor({ root = path.join(cfg.home, 'ledger'), step = () => {} } = {}) {
    this.root = root
    this.step = step
    this.writing = false
  }
  file(id, kind) { return path.join(this.root, 'rooms', `${id}.${kind}`) }
  get writerFile() { return path.join(this.root, 'node.writer.pid') }
  archiveDir(id) { return path.join(this.root, 'archive', id) }
  archiveFile(id, day) { return path.join(this.archiveDir(id), day + ROWS) }
  archiveDays(id) {
    const days = fileNames(this.archiveDir(id)).filter(n => n.endsWith(ROWS)).map(n => n.slice(0, -ROWS.length))
    return days.filter(d => ledgerOldDays({ days: [d], now: 0 }).ok).sort()
  }
  used() { return fs.existsSync(path.join(this.root, 'rooms')) }

  rooms() {
    const ids = fileNames(path.join(this.root, 'rooms')).map(n => /^(.+?)\.(state\.json|jsonl)$/.exec(n)?.[1])
    return [...new Set(ids.filter(id => id && ID_RE.test(id)))].sort()
  }

  writer() {
    try {
      const at = JSON.parse(fs.readFileSync(this.writerFile, 'utf8'))
      return lives(at) ? at : null
    } catch { return null }
  }

  openWriter() {
    ensureDir(this.root)
    const mine = JSON.stringify({ pid: process.pid, start: startOf(process.pid) })
    const draft = `${this.writerFile}.${process.pid}.tmp`
    fs.writeFileSync(draft, mine, { mode: 0o600 })
    try {
      for (let i = 0; i < 3 && !this.writing; i++) {
        try { fs.linkSync(draft, this.writerFile); this.writing = true } catch (e) {
          if (e.code !== 'EEXIST') throw e
          if (!this.takeOver()) return false
        }
      }
    } finally { removeFile(draft) }
    return this.writing
  }

  takeOver() {
    const seen = readText(this.writerFile)
    if (seen === null) return true
    if (this.writer()) return false
    const aside = `${this.writerFile}.${process.pid}.${crypto.randomUUID()}.tmp`
    try { fs.renameSync(this.writerFile, aside) } catch (e) { if (e.code === 'ENOENT') return true; throw e }
    const moved = readText(aside)
    if (moved !== seen) { try { fs.linkSync(aside, this.writerFile) } catch {} }
    removeFile(aside)
    return moved === seen
  }

  closeWriter() {
    if (!this.writing) return
    this.writing = false
    removeFile(this.writerFile)
  }

  open(book, { make = false, look = false } = {}) {
    if (book === 'accounts') throw new Refused('not_supported')
    const id = book?.room
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new Refused('bad_request')
    if (!look) {
      if (!this.writing) throw new Refused('not_writer')
      if (make) { ensureDir(path.join(this.root, 'rooms')) }
      return new Room(this, id, { make, look })
    }
    for (let tries = 0; ; tries++) {
      const before = readText(this.file(id, 'state.json'))
      const room = new Room(this, id, { make, look })
      if (tries >= 4 || readText(this.file(id, 'state.json')) === before) return room
    }
  }
}

export function readRows(file) {
  const scan = ledgerScan({ lines: (readText(file) ?? '').split('\n') })
  if (scan.bad.length) note(`[ledger] ${path.basename(file)} 有讀不懂的行：${scan.bad.slice(0, 20).join('、')}`)
  return { rows: scan.rows, dirty: scan.bad.length > 0 || scan.repeated.length > 0 }
}

function readEvents(file) {
  const events = []
  let bad = 0
  for (const line of (readText(file) ?? '').split('\n')) {
    if (line.trim() === '') continue
    try { events.push(JSON.parse(line)) } catch { bad++ }
  }
  if (bad) note(`[ledger] ${path.basename(file)} 有 ${bad} 筆讀不懂的事件`)
  return events
}

function cover(rows, from, to) {
  const out = []
  let next = from
  for (const row of rows) {
    const lo = Math.max(row.seq, next), hi = Math.min(rowEnd(row), to)
    if (lo > hi) continue
    if (lo > next) out.push(gapRow(next, lo - 1, true))
    out.push(isMsg(row) ? row : gapRow(lo, hi, row.unseen === true))
    next = hi + 1
  }
  if (next <= to) out.push(gapRow(next, to, true))
  return out
}

const goodCursor = c => isObj(c) && isCount(c.delivered_seq) && isCount(c.acked_seq) && Array.isArray(c.acked_ahead)
const goodSeat = s => isObj(s) && isCount(s.read_seq) && isCount(s.visible_from_seq) && goodCursor(s.cursor) && goodCursor(s.reported) && isCount(s.reported.read_seq)
const goodSpan = a => isObj(a) && typeof a.day === 'string' && isCount(a.from) && isCount(a.to)

function readState(raw, id) {
  let v = null
  try { v = JSON.parse(raw) } catch { return null }
  if (isCount(v?.v) && v.v !== LEDGER_VERSION) throw new Refused('unknown_version')
  if (typeof v?.room === 'string' && v.room !== id) throw new Refused('bad_request')
  const good = isCount(v?.written_seq) && Array.isArray(v.archives) && v.archives.every(goodSpan) && isObj(v.seats) && Object.values(v.seats).every(goodSeat)
  return good ? { kind: v.kind ?? null, written_seq: v.written_seq, cleared_to: number(v.cleared_to), archives: v.archives, seats: v.seats } : null
}

export class Room {
  constructor(ledger, id, { make }) {
    const raw = readText(ledger.file(id, 'state.json'))
    const { rows, dirty } = readRows(ledger.file(id, 'jsonl'))
    if (raw === null && !make) throw new Refused(rows.length ? 'broken_state' : 'not_member')
    const saved = raw === null ? null : readState(raw, id)
    if (!saved && !make) throw new Refused('broken_state')
    if (!saved && raw !== null) note(`[ledger] ${id} 的狀態檔讀不懂，照熱檔與歸檔重建`)
    Object.assign(this, { ledger, id, raw, seatsLost: !saved && (raw !== null || rows.length > 0) }, saved ?? this.rebuild(ledger, id, rows))
    const floor = this.archives.at(-1)?.to ?? this.cleared_to
    this.end = Math.max(rows.length ? rowEnd(rows.at(-1)) : floor, floor)
    if (this.written_seq > this.end) note(`[ledger] ${id} 少了第 ${this.end + 1} 到第 ${this.written_seq} 號，重新拉`)
    this.hot = cover(rows, floor + 1, this.end)
    this.dirty = dirty || JSON.stringify(this.hot) !== JSON.stringify(rows)
    this.events = readEvents(ledger.file(id, 'ledger.jsonl'))
  }

  rebuild(ledger, id, hot) {
    const top = hot.length ? hot[0].seq - 1 : Number.MAX_SAFE_INTEGER
    const archives = []
    for (const day of ledger.archiveDays(id)) {
      const { rows } = readRows(ledger.archiveFile(id, day))
      if (!rows.length) continue
      const from = archives.length ? archives.at(-1).to + 1 : rows[0].seq
      const to = Math.min(rowEnd(rows.at(-1)), top)
      if (from <= to) archives.push({ day, from, to })
    }
    return { kind: null, written_seq: 0, cleared_to: archives.length ? archives[0].from - 1 : 0, archives, seats: {} }
  }

  save() {
    if (this.seatsLost && !Object.keys(this.seats).length) return
    const text = JSON.stringify({ v: LEDGER_VERSION, room: this.id, kind: this.kind, written_seq: this.end, cleared_to: this.cleared_to, archives: this.archives, seats: this.seats })
    if (text !== this.raw) { replaceFile(this.ledger.file(this.id, 'state.json'), text); this.raw = text }
    this.ledger.step('state')
  }

  append(file, rows) {
    const fresh = !fs.existsSync(file)
    appendDurable(file, linesOf(rows).trimEnd())
    if (fresh) syncDir(path.dirname(file))
  }

  addRows(rows) {
    this.hot.push(...rows)
    if (this.hot.length) this.end = Math.max(this.end, rowEnd(this.hot.at(-1)))
    if (this.dirty) return this.rewriteHot()
    if (rows.length) this.append(this.ledger.file(this.id, 'jsonl'), rows)
    this.ledger.step('hot')
  }

  rewriteHot() {
    replaceFile(this.ledger.file(this.id, 'jsonl'), linesOf(this.hot))
    this.dirty = false
    this.ledger.step('hot')
  }

  addEvents(events) {
    if (events.length) { this.append(this.ledger.file(this.id, 'ledger.jsonl'), events); this.events.push(...events) }
    this.ledger.step('ledger')
  }

  dropEvents(over) {
    const keep = this.events.filter(ev => !over(ev))
    if (keep.length < this.events.length) { replaceFile(this.ledger.file(this.id, 'ledger.jsonl'), linesOf(keep)); this.events = keep }
    this.ledger.step('ledger')
  }

  archiveRows({ day, from, to }) { return cover(readRows(this.ledger.archiveFile(this.id, day)).rows, from, to) }

  rewriteArchive(day, rows) { replaceFile(this.ledger.archiveFile(this.id, day), linesOf(rows)) }

  addArchive(span, rows) {
    const file = this.ledger.archiveFile(this.id, span.day)
    const known = this.archives.at(-1)?.day === span.day ? this.archives.at(-1) : null
    ensureDir(this.ledger.archiveDir(this.id))
    const disk = readRows(file)
    const top = disk.rows.length ? rowEnd(disk.rows.at(-1)) : 0
    if (!disk.dirty && top === (known?.to ?? 0)) this.append(file, rows)
    else this.rewriteArchive(span.day, [...(known ? this.archiveRows(known) : []), ...rows])
    if (known) known.to = span.to
    else this.archives.push(span)
    this.ledger.step('archive')
  }

  rowsAfter(seq) {
    return [
      ...(this.cleared_to > Math.max(seq, 0) ? [gapRow(1, this.cleared_to)] : []),
      ...this.archives.filter(a => a.to > seq).flatMap(a => this.archiveRows(a)),
      ...this.hot,
    ]
  }

  letters(member) { return ledgerLetters({ events: this.events, member }).letters }

  live() { return Object.keys(this.seats).filter(m => (this.seats[m].left_at_seq ?? null) === null).sort() }

  seat(member) {
    if (!this.live().includes(member)) throw new Refused('not_member')
    return this.seats[member]
  }

  advance(member) {
    const seat = this.seat(member)
    const low = Math.max(seat.cursor.acked_seq, seat.visible_from_seq)
    const rows = this.rowsAfter(low).filter(r => rowEnd(r) > low)
    return ledgerAdvance({ rows, letters: this.letters(member), member, seat, last_seq: this.end })
  }

  settle(member) {
    const got = this.advance(member)
    if (got.error === 'need_views') return got.ranges
    if (got.error === 'need_pull') return null
    this.seats[member].cursor = passed(got).cursor
    return null
  }

  missing() {
    const out = {}
    for (const member of this.live()) {
      const ranges = this.settle(member)
      if (ranges) out[member] = ranges
    }
    return out
  }
}

export function leftovers(ledger, wanted = name => LEFTOVER.test(name)) {
  const rooms = path.join(ledger.root, 'rooms'), archive = path.join(ledger.root, 'archive')
  return [
    ...fileNames(rooms).filter(wanted).map(n => path.join(rooms, n)),
    ...fileNames(archive).filter(id => ID_RE.test(id)).flatMap(id => fileNames(path.join(archive, id)).filter(wanted).map(n => path.join(archive, id, n))),
  ]
}
