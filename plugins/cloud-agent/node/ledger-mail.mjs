import fs from 'node:fs'
import path from 'node:path'
import { ledgerAccept, ledgerBoot, ledgerMailbox, ledgerMark, ledgerPurge, ledgerReport, ledgerReported, ledgerSweep, ledgerSync, ledgerTake, ledgerTrim, ledgerWipe, isPerson } from './ledger-book.mjs'
import { isObj, Ledger } from './ledger-files.mjs'
import { askDir, mailOf, windowOf } from './ledger-local.mjs'
import { ensureDir, writeAtomic } from './lib.mjs'

const PAGE = 100
const PAGES = 50
const SWEEP_MS = 15 * 60_000
const TRIM_MS = 86_400_000
const GAVE_UP = '交出去四次都沒有做完，不再重試'
const isText = v => typeof v === 'string' && v !== ''
class Trouble extends Error {}

function wholeViews(got) {
  const shared = new Map((got.messages ?? []).map(m => [m.seq, m]))
  return Object.fromEntries(got.views.map(v => [v.id, (v.messages ?? []).map(own => ({ ...shared.get(own.seq), ...own }))]))
}

const cursorOf = s => ({ read_seq: s.read_seq, delivered_seq: s.cursor?.delivered_seq ?? 0, acked_seq: s.cursor?.acked_seq ?? 0, acked_ahead: s.cursor?.acked_ahead ?? [] })
const cursorsOf = seats => Object.fromEntries(seats.filter(s => isObj(s.cursor)).map(s => [s.id, cursorOf(s)]))
const identityOf = m => (isText(m.partner_id) ? `p:${m.partner_id}` : `n:${m.member.replace('~', '/')}`)

export class LedgerMail {
  constructor({ api, log, ledger = new Ledger(), now = Date.now }) {
    Object.assign(this, { api, log, ledger, now, on: false, fresh: false, first: false, rooms: new Map(), left: new Set(), told: new Map(), reporting: Promise.resolve(), sweepAt: 0, trimAt: 0 })
  }

  open() {
    if (this.ledger.writing) return true
    this.first = !this.ledger.used()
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
    const on = list?.dm_rooms === true && this.open()
    if (on !== this.on) this.log(on ? 'ledger on: 兩人對話與群組改由本機帳本收' : 'ledger off: 照舊收信')
    if (!on) { this.rooms.clear(); this.left.clear() }
    this.fresh = on && (this.fresh || !this.on)
    this.on = on
    return on
  }

  has(room) { return this.rooms.has(room) }

  local(act, room, ...rest) {
    const got = act(this.ledger, { room }, ...rest)
    if (got.error) throw new Trouble(got.error)
    return got
  }

  jobs(list, cursors) {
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
      const last = room.last_seq ?? 0
      const seats = mine.map(m => ({ id: identityOf(m), visible_from_seq: m.visible_from_seq, read_seq: m.read_seq, label: m.member }))
      const starts = Object.fromEntries(seats.map(s => [s.id, { read_seq: s.read_seq, acked_seq: Math.min(cursors[`${room.id}|${s.label}`] ?? (this.first ? last : s.visible_from_seq), last) }]))
      jobs.set(room.id, { kind: 'group', last, seats, starts })
    }
    return jobs
  }

  async pull(list, cursors) {
    const jobs = this.jobs(list, cursors)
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
        const written = await this.collect(id, job)
        this.rooms.set(id, job.kind)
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
      }
    }
    if (failed) throw failed
    if (this.fresh) this.importDone()
    this.fresh = this.first = false
    this.upkeep()
    for (const id of this.rooms.keys()) await this.report(id)
  }

  async collect(id, { kind, last, seats, starts }) {
    const sync = more => this.local(ledgerSync, id, { kind, members: [...new Map([...seats, ...more].map(s => [s.id, s])).values()], cursors: kind === 'pair' ? cursorsOf([...seats, ...more]) : {}, starts }, this.now())
    let got = sync([])
    for (let i = 0; i < PAGES && (got.written_seq < last || got.pull); i++) {
      const since = got.written_seq
      const page = await this.readPage(id, since)
      sync(page.seats.map(s => ({ ...s, label: kind === 'pair' ? s.agent ?? undefined : seats.find(x => x.id === s.id)?.label })))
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
    const got = await this.api('room_read', { method: 'POST', body: { room, since, limit: PAGE, by_node: true } })
    if (!Array.isArray(got?.views)) throw new Trouble('後台還不能照節點讀')
    for (const s of got.skipped ?? []) this.say(`skip ${room} ${s.id}`, `ledger room=${room} member=${s.id} 這次沒讀到：${s.error}`)
    return { ...got, seats: got.views.map(({ messages, ...seat }) => seat), views: wholeViews(got) }
  }

  put(room, since, page, fill) {
    const seen_from = Math.min(since, ...page.seats.map(s => s.visible_from_seq ?? 0))
    const views = fill ? { [fill]: page.views[fill] ?? [] } : page.views
    const got = this.local(ledgerAccept, room, { since, seen_from, last_seq: page.last_seq, full: page.full === true, views, ...(fill ? { fill } : {}) })
    for (const [member, list] of Object.entries(got.woken)) this.log(`ledger stored room=${room} member=${member} seq=${list.join('、')}`)
    return got
  }

  report(room) {
    this.reporting = this.reporting.then(() => this.reportNow(room)).catch(e => this.log(`ledger report failed room=${room}: ${e.message}`))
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
      } catch (e) { this.log(`ledger report failed room=${room} member=${member}: ${e.message}`) }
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

  upkeep() {
    const now = this.now()
    if (now >= this.sweepAt) {
      this.sweepAt = now + SWEEP_MS
      const over = ledgerSweep(this.ledger, now)
      for (const [room, members] of Object.entries(over.rooms ?? {})) for (const [member, seqs] of Object.entries(members)) this.gaveUp(room, member, seqs)
    }
    if (now < this.trimAt) return
    this.trimAt = now + TRIM_MS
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
