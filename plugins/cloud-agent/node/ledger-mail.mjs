import fs from 'node:fs'
import path from 'node:path'
import { ledgerAccept, ledgerBoot, ledgerMailbox, ledgerMark, ledgerPurge, ledgerReport, ledgerReported, ledgerSeats, ledgerSweep, ledgerSync, ledgerTake, ledgerTrim, ledgerWipe, isPerson } from './ledger-book.mjs'
import { isObj, Ledger } from './ledger-files.mjs'
import { askDir, mailOf, windowOf } from './ledger-local.mjs'
import { ensureDir, writeAtomic } from './lib.mjs'

const PAGE = 100
const PAGES = 50
const HISTORY = 200
const DAY_MS = 86_400_000
const SWEEP_MS = 15 * 60_000
const GAVE_UP = '交出去四次都沒有做完，不再重試'
const isText = v => typeof v === 'string' && v !== ''
class Trouble extends Error {}

function wholeViews(got) {
  const shared = new Map((got.messages ?? []).map(m => [m.seq, m]))
  return Object.fromEntries(got.views.map(v => [v.id, (v.messages ?? []).map(own => ({ ...shared.get(own.seq), ...own }))]))
}

const cursorOf = s => ({ read_seq: s.read_seq, delivered_seq: s.cursor?.delivered_seq ?? 0, acked_seq: s.cursor?.acked_seq ?? 0, acked_ahead: s.cursor?.acked_ahead ?? [] })
const cursorsOf = seats => Object.fromEntries(seats.filter(s => isObj(s.cursor)).map(s => [s.id, cursorOf(s)]))
const byId = seats => [...new Map(seats.map(s => [s.id, s])).values()]

export class LedgerMail {
  constructor({ api, log, onLeft = () => {}, ledger = new Ledger(), now = Date.now, arrived = () => {} }) {
    Object.assign(this, { api, log, onLeft, ledger, now, arrived, on: false, fresh: false, rooms: new Map(), held: new Set(), refused: new Set(), left: new Set(), told: new Map(), reporting: Promise.resolve(), sweepAt: 0, trimAt: 0 })
  }

  open() {
    if (this.ledger.writing) return true
    if (!this.ledger.openWriter()) { this.say('writer', '本機帳本有別的程式在寫，這支照舊收信'); return false }
    const boot = ledgerBoot(this.ledger)
    if (boot.error || Object.keys(boot.broken).length) this.log(`ledger boot: ${JSON.stringify(boot.error ?? boot.broken)}`)
    ensureDir(path.join(this.ledger.root, 'rooms'))
    this.serve()
    return true
  }

  close() {
    clearInterval(this.asking)
    this.watching?.close()
    this.ledger.closeWriter()
  }

  say(key, text) {
    if (this.told.get(key) !== text) this.log(text)
    this.told.set(key, text)
  }

  follow(list) {
    const asked = list?.dm_rooms === true, on = asked && this.open()
    if (list) this.remember(asked)
    if (on !== this.on) this.log(on ? 'ledger on: 兩人對話與群組改由本機帳本收' : 'ledger off: 照舊收信')
    if (!on) { this.rooms.clear(); this.left.clear() }
    this.held = new Set(asked && !on ? this.ledger.rooms() : [])
    this.fresh = on && (this.fresh || !this.on)
    this.on = on
    return on
  }

  has(room) { return this.rooms.has(room) || this.held.has(room) }

  remember(on) {
    const was = this.times()
    if (this.ledger.used() && was.on !== on) writeAtomic(path.join(this.ledger.root, 'times.json'), JSON.stringify({ ...was, on }))
  }

  times() {
    try { return JSON.parse(fs.readFileSync(path.join(this.ledger.root, 'times.json'), 'utf8')) ?? {} } catch (e) {
      if (e.code !== 'ENOENT') this.say('times', `ledger times.json 讀不到：${e.message}`)
      return {}
    }
  }

  hold() { this.held = new Set(this.times().on === false ? [] : this.ledger.rooms().filter(id => !this.refused.has(id))) }

  local(act, room, ...rest) {
    const got = act(this.ledger, { room }, ...rest)
    if (got.error) throw new Trouble(got.error)
    return got
  }

  jobs(list) {
    const jobs = new Map()
    for (const p of list.pairs ?? []) {
      if (!isText(p?.room) || !isText(p.key) || isPerson(p.key)) continue
      const job = jobs.get(p.room) ?? { kind: 'pair', last: 0, seats: [], starts: {} }
      job.seats.push({ ...p, id: p.key, label: undefined })
      job.last = Math.max(job.last, p.last_seq ?? 0)
      jobs.set(p.room, job)
    }
    for (const room of list.rooms ?? []) {
      const mine = (room.mine ?? []).filter(m => isText(m?.member) && !m.member.startsWith('~'))
      if (!mine.length) continue
      jobs.set(room.id, { kind: 'group', last: room.last_seq ?? 0, seats: mine.map(m => ({ label: m.member, read_seq: m.read_seq })), starts: {} })
    }
    return jobs
  }

  async pull(list, cursors) {
    const jobs = this.jobs(list)
    for (const id of this.ledger.rooms().filter(r => !jobs.has(r) && !this.left.has(r))) {
      const got = ledgerSync(this.ledger, { room: id }, { members: [] }, this.now())
      if (got.error) this.say(`leave ${id}`, `ledger room=${id} 退出沒有記到：${got.error}`)
      else this.left.add(id)
      this.rooms.delete(id)
    }
    let failed = null
    for (const [id, job] of jobs) {
      this.left.delete(id)
      try {
        const written = await this.collect(id, job.kind === 'group' ? await this.seatGroup(id, job, cursors) : job)
        this.rooms.set(id, job.kind)
        this.refused.delete(id)
        this.told.delete(`room ${id}`)
        if (job.kind === 'group') for (const s of job.seats) {
          const key = `${id}|${s.label}`
          cursors[key] = Math.max(cursors[key] ?? 0, written)
        }
      } catch (e) {
        const refused = e instanceof Trouble || [400, 403, 404, 409].includes(e.status)
        if (!refused) { failed = e; if (e.status === 401) break; continue }
        this.say(`room ${id}`, `ledger room=${id} 不能用（${e.message}），這個對話照舊收`)
        this.rooms.delete(id)
        this.refused.add(id)
      }
    }
    if (failed) throw failed
    if (this.fresh) this.importDone()
    this.fresh = false
    this.upkeep()
    for (const id of this.rooms.keys()) await this.report(id)
  }

  async seatGroup(room, { kind, last, seats: listed }, cursors) {
    const had = ledgerSeats(this.ledger, { room })
    const known = new Map((had.seats ?? []).map(s => [s.label, s]))
    const seats = listed.filter(s => known.has(s.label)).map(s => ({ ...known.get(s.label), ...s }))
    const fresh = listed.filter(s => !known.has(s.label)).map(s => {
      const from = cursors[`${room}|${s.label}`]
      return { ...s, first: from === undefined, acked_seq: Math.min(from ?? Math.max(s.read_seq ?? last, last - HISTORY), last) }
    })
    if (!fresh.length) return { kind, last, seats, starts: {} }
    const seen = await this.recentFrom(room, Math.min(...fresh.map(s => s.acked_seq)), fresh.some(s => s.first))
    const starts = {}
    for (const { id, agent, visible_from_seq } of seen.seats) {
      const mine = fresh.find(s => windowOf(s.label) === (agent ?? ''))
      if (!mine) continue
      seats.push({ id, label: mine.label, visible_from_seq })
      starts[id] = { read_seq: mine.read_seq, ...(had.error === 'broken_state' ? {} : { acked_seq: mine.first ? Math.max(mine.acked_seq, seen.old) : mine.acked_seq }) }
    }
    if (!seats.length) throw new Trouble('後台沒有列出這台的成員')
    return { kind, last: seen.last_seq, seats, starts }
  }

  async recentFrom(room, since, skipOld) {
    for (let old = since; ;) {
      const page = await this.readPage(room, old)
      const recent = page.all.find(m => this.now() - Date.parse(m.at) < DAY_MS)
      if (!skipOld || recent || !page.full) return { ...page, old: recent ? recent.seq - 1 : page.last_seq }
      old = page.all.at(-1).seq
    }
  }

  async collect(id, { kind, last, seats, starts }) {
    const sync = () => this.local(ledgerSync, id, { kind, members: seats, cursors: kind === 'pair' ? cursorsOf(seats) : {}, starts }, this.now())
    const seat = page => {
      if (kind === 'pair') { seats = byId([...seats, ...page.seats.map(s => ({ ...s, label: s.agent ?? undefined }))]); return }
      seats = seats.map(was => {
        const now = page.seats.find(s => (s.agent ?? '') === windowOf(was.label))
        if (now && now.id !== was.id) starts[now.id] = { read_seq: now.read_seq, acked_seq: was.acked_seq }
        return { ...was, ...now, label: was.label }
      })
    }
    let got = sync()
    for (let i = 0; i < PAGES && (got.written_seq < last || got.pull); i++) {
      const since = got.written_seq
      const page = await this.readPage(id, since)
      seat(page)
      sync()
      last = page.last_seq
      got = this.put(id, since, page)
    }
    let { missing } = got
    for (let i = 0; i < PAGES && Object.keys(missing).length; i++) {
      const [member, [[from]]] = Object.entries(missing)[0]
      const next = this.put(id, from - 1, await this.readPage(id, from - 1), member)
      if (JSON.stringify(next.missing) === JSON.stringify(missing)) throw new Trouble('補拉之後還是缺')
      missing = next.missing
    }
    return got.written_seq
  }

  async readPage(room, since) {
    const got = await this.api('room_read', { method: 'POST', body: { room, since, limit: PAGE, by_node: true, tips: 1 } })
    if (!Array.isArray(got?.views)) throw new Trouble('後台還不能照節點讀')
    for (const s of got.skipped ?? []) this.say(`skip ${room} ${s.id}`, `ledger room=${room} member=${s.id} 這次沒讀到：${s.error}`)
    return { ...got, all: got.messages ?? [], seats: got.views.map(({ messages, ...seat }) => seat), views: wholeViews(got) }
  }

  put(room, since, page, fill) {
    const seen_from = Math.min(since, ...page.seats.map(s => s.visible_from_seq ?? 0))
    const views = fill ? { [fill]: page.views[fill] ?? [] } : page.views
    const got = this.local(ledgerAccept, room, { since, seen_from, last_seq: page.last_seq, full: page.full === true, views, ...(fill ? { fill } : {}) })
    for (const [member, list] of Object.entries(got.woken)) {
      this.log(`ledger stored room=${room} member=${member} seq=${list.join('、')}`)
      this.arrived(room, member, page.views[member].filter(m => list.includes(m.seq)))
    }
    return got
  }

  report(room) {
    this.reporting = this.reporting.then(() => this.reportNow(room)).catch(e => { this.log(`ledger report failed room=${room}: ${e.message}`); this.onLeft() })
    return this.reporting
  }

  async reportNow(room) {
    const kind = this.rooms.get(room)
    if (!kind) return
    const { members } = this.local(ledgerReport, room)
    const sent = {}
    let again = false
    for (const [member, owe] of Object.entries(members)) {
      const agent = kind === 'pair' ? owe.label : windowOf(owe.label)
      if (member.startsWith('p:') && !isText(agent)) { this.say(`name ${member}`, `ledger room=${room} member=${member} 還不知道視窗名，先不回報`); continue }
      try {
        await this.tell(kind, { room, ...(isText(agent) ? { as_agent: agent } : {}) }, owe)
        sent[member] = owe
        again ||= owe.more
      } catch (e) { this.log(`ledger report failed room=${room} member=${member}: ${e.message}`); this.onLeft() }
    }
    if (Object.keys(sent).length) this.local(ledgerReported, room, sent)
    if (again) await this.reportNow(room)
  }

  async tell(kind, seat, { delivered, read, upto, seqs }) {
    const post = (action, more) => this.api(action, { method: 'POST', body: { ...seat, ...more } })
    if (kind === 'pair' && delivered !== null && (upto === null || upto < delivered)) await post('room_delivered', { upto: delivered })
    if (read !== null) await post('room_read', { since: read - 1, limit: 1, mark: true })
    if (kind === 'pair' && (upto !== null || seqs.length)) await post('room_ack', { ...(upto !== null ? { upto } : {}), seqs })
  }

  importDone() {
    const done = this.doneIds?.() ?? new Set()
    const got = ledgerMailbox(this.ledger, this.now())
    for (const letter of done.size && !got.error ? got.letters : []) {
      if (done.has(mailOf(letter).id)) ledgerMark(this.ledger, { room: letter.room }, letter.member, { step: 'done', by: 'import', seqs: [letter.seq] }, this.now())
    }
  }

  settledIds() {
    const got = ledgerMailbox(this.ledger, this.now(), { all: true })
    return (got.letters ?? []).filter(l => l.phase === 'done' || l.phase === 'failed').map(l => mailOf(l).id)
  }

  waiting() {
    return (ledgerMailbox(this.ledger, this.now()).letters ?? []).map(l => ({ ...mailOf(l), at: { room: l.room, member: l.member, seq: l.seq } }))
  }

  upkeep() {
    const now = this.now()
    if (now >= this.sweepAt) {
      this.sweepAt = now + SWEEP_MS
      const over = ledgerSweep(this.ledger, now)
      for (const [room, members] of Object.entries(over.rooms ?? {})) for (const [member, seqs] of Object.entries(members)) this.gaveUp(room, member, seqs)
    }
    if (now < this.trimAt) return
    this.trimAt = now + DAY_MS
    for (const room of this.ledger.rooms()) {
      const got = ledgerTrim(this.ledger, { room }, now)
      if (got.error || got.files.length || got.lagging.length) this.log(`ledger trim room=${room}: ${JSON.stringify(got)}`)
    }
    const purged = ledgerPurge(this.ledger, now)
    if (purged.error || Object.keys(purged.rooms).length || Object.keys(purged.broken).length) this.log(`ledger purge: ${JSON.stringify(purged)}`)
  }

  gaveUp(room, member, seqs) {
    this.log(`ledger room=${room} member=${member} 第 ${seqs.join('、')} 號${GAVE_UP}`)
    const all = ledgerMailbox(this.ledger, this.now(), { all: true }).letters ?? []
    for (const letter of all.filter(l => l.kind === 'pair' && l.room === room && l.member === member && seqs.includes(l.seq) && !l.own.letter?.kind)) {
      const { id, from_node, from_agent, to_agent } = mailOf(letter)
      const body = `[收發室] 轉交給 ${to_agent ?? ''} 失敗：${GAVE_UP}`
      this.api('send', { method: 'POST', body: { to_node: from_node, ...(from_agent ? { to_agent: from_agent } : {}), body, reply_to: id, from_agent: to_agent ?? undefined, expects_reply: false } })
        .catch(e => this.log(`ledger gave-up notice failed id=${id}: ${e.message}`))
    }
  }

  serve() {
    const dir = askDir(this.ledger)
    ensureDir(dir)
    for (const name of fs.readdirSync(dir)) fs.rmSync(path.join(dir, name), { force: true })
    const look = () => { try { this.answerAll(dir) } catch (e) { this.say('ask', `ledger ask failed: ${e.message}`) } }
    try { this.watching = fs.watch(dir, look) } catch (e) { this.log(`ledger ask watch unavailable: ${e.code}`) }
    this.asking = setInterval(look, 500)
  }

  answerAll(dir) {
    for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.answer'))) {
      const file = path.join(dir, name)
      if (this.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? this.now()) > 60_000) fs.rmSync(file, { force: true })
    }
    for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
      const file = path.join(dir, name), work = file.replace(/\.json$/, '.work')
      try { fs.renameSync(file, work) } catch { continue }
      writeAtomic(file.replace(/\.json$/, '.answer'), JSON.stringify(this.answer(fs.readFileSync(work, 'utf8'))))
      fs.rmSync(work, { force: true })
    }
  }

  answer(text) {
    let ask
    try { ask = JSON.parse(text) } catch { return { error: 'bad_request' } }
    const { op, room, member, seq, by, mark } = ask ?? {}
    if (!isText(room) || !isText(member)) return { error: 'bad_request' }
    const got = op === 'take' ? ledgerTake(this.ledger, { room }, member, seq, by, this.now())
      : op === 'mark' && isObj(mark) ? ledgerMark(this.ledger, { room }, member, mark, this.now()) : { error: 'bad_request' }
    if (got.gave_up?.length) this.gaveUp(room, member, got.gave_up)
    if (got.ok) void this.report(room)
    return got
  }

  wipe() { return this.open() ? ledgerWipe(this.ledger) : { error: 'not_writer' } }
}
