import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { ackEntry, nextEntries } from '../inbox.mjs'
import { claimLetter, createLetters } from '../letters.mjs'

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'typebox') return { url: 'data:text/javascript,export const Type = new Proxy({}, { get: () => () => ({}) })', shortCircuit: true }
    return next(spec, ctx)
  },
})
const { default: extension } = await import('../index.ts')
const { pi: vector } = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/letter-report.json', import.meta.url), 'utf8'))
const SID = vector.sid
const [A, B] = [vector.id, '00000000-0000-0000-0000-000000000002']

function temp(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-letters-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const inbox = path.join(home, '.asn', 'pi-inbox')
  const at = (...rest) => path.join(inbox, SID, ...rest)
  const read = file => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined)
  return {
    home,
    inbox,
    put(id, entry) {
      fs.mkdirSync(at(), { recursive: true })
      fs.writeFileSync(at(`${id}.json`), JSON.stringify({ ...entry, id }))
    },
    receipt: id => read(at('done', `${id}.json`)),
    spooled: id => fs.existsSync(at(`${id}.json`)),
  }
}

function open(t, box, { throws = false } = {}) {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, set: globalThis.setInterval }
  process.env.HOME = process.env.USERPROFILE = box.home
  const ticks = []
  globalThis.setInterval = fn => (ticks.push(fn), { unref() {} })
  const handlers = new Map()
  const sent = []
  const notes = []
  const state = { idle: true, throws }
  const pi = {
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    registerTool: () => {},
    getSessionName: () => undefined,
    sendMessage: (message, how) => {
      if (state.throws) throw new Error('pi 不收')
      sent.push({ message, how })
    },
  }
  const ctx = { mode: 'tui', cwd: box.home, hasUI: true, ui: { notify: text => notes.push(text), setStatus: () => {} }, isIdle: () => state.idle, sessionManager: { getSessionId: () => SID, getEntries: () => [], getHeader: () => ({}) }, modelRegistry: { getAvailable: () => [], getAll: () => [] } }
  const fire = async (name, event = {}) => {
    for (const fn of handlers.get(name) ?? []) await fn(event, ctx)
  }
  t.after(() => {
    globalThis.setInterval = saved.set
    for (const k of ['HOME', 'USERPROFILE']) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])
  })
  extension(pi)
  return {
    sent,
    notes,
    state,
    fire,
    start: () => fire('session_start'),
    poll: () => ticks.forEach(fn => fn()),
    each: i => ticks[i](),
    run: async () => { state.idle = false; await fire('agent_start') },
    settle: async () => { state.idle = true; await fire('agent_settled') },
    ids: () => sent.map(s => s.message.details.id),
  }
}

test('#5162 閒置時收到帳本的信：交進對話留收據，那一輪真的停下來才寫做完；收據不留內文', async t => {
  const box = temp(t)
  box.put(A, vector.spool.followed)
  const pi = open(t, box)
  await pi.start()
  pi.poll()
  assert.deepEqual(pi.ids(), [A])
  assert.equal(box.spooled(A), false)
  assert.deepEqual({ ...box.receipt(A), pid: 7, at: vector.receipts.waiting.at }, vector.receipts.waiting)
  await pi.fire('agent_settled')
  assert.equal(box.receipt(A).step, 'in', '還沒開始跑的那一次停下來不算')
  await pi.run()
  assert.deepEqual({ ...box.receipt(A), pid: 7, at: vector.receipts.running.at }, vector.receipts.running)
  await pi.settle()
  assert.deepEqual({ ...box.receipt(A), pid: 7, at: vector.receipts.over.at }, vector.receipts.over)
  assert.equal(box.receipt(A).pid, process.pid)
  pi.poll()
  assert.deepEqual(pi.ids(), [A], '不再交一次')
})

test('#5162 忙碌時帳本的信留在收件匣、不寫收據、只提示一次；閒下來一次領一封，做到一半關掉的算交過、還沒開始的退回', async t => {
  const box = temp(t)
  const pi = open(t, box)
  await pi.start()
  await pi.run()
  box.put(A, { ...vector.spool.followed, at: 1 })
  box.put(B, { ...vector.spool.followed, at: 2 })
  pi.poll()
  pi.poll()
  assert.deepEqual([pi.ids(), box.spooled(A), box.spooled(B), box.receipt(A)], [[], true, true, undefined])
  assert.deepEqual(pi.notes, [A, B].map(id => `ASN 來信 ${id.slice(0, 8)}，做完這一輪就處理`))
  await pi.settle()
  pi.poll()
  assert.deepEqual([pi.ids(), box.spooled(B), pi.sent[0].how], [[A], true, { triggerTurn: true }])
  await pi.run()
  pi.poll()
  assert.deepEqual([pi.ids(), box.receipt(A).ran], [[A], true])
  await pi.settle()
  assert.equal(box.receipt(A).step, 'over')
  pi.poll()
  assert.deepEqual([pi.ids(), pi.notes.length], [[A, B], 2])
  await pi.fire('session_shutdown')
  assert.equal(box.receipt(B).step, 'back')
})

test('#5162 pi 不收這一則：退回去，不當成已經交了；重給的同一封照樣收', async t => {
  const box = temp(t)
  box.put(A, vector.spool.followed)
  const pi = open(t, box, { throws: true })
  await pi.start()
  pi.poll()
  assert.deepEqual({ ...box.receipt(A), pid: 7, at: vector.receipts.back.at }, vector.receipts.back)
  pi.state.throws = false
  box.put(A, vector.spool.followed)
  pi.poll()
  assert.deepEqual([pi.ids(), box.receipt(A).step], [[A], 'in'])
})

test('#5162 帳本的信那一輪出錯：照樣寫做完，登記檔記下是哪一封；pi 沒收的那封不記', async t => {
  const box = temp(t)
  const record = () => JSON.parse(fs.readFileSync(path.join(box.home, '.asn', 'pi-windows', `${SID}.json`), 'utf8'))
  const pi = open(t, box)
  await pi.start()
  pi.state.throws = true
  box.put(B, vector.spool.followed)
  pi.poll()
  await pi.fire('agent_end', { messages: [{ role: 'assistant', stopReason: 'error', errorMessage: '別的事出錯' }] })
  await pi.settle()
  assert.equal(record().failedMails, undefined)
  pi.state.throws = false
  box.put(A, vector.spool.followed)
  pi.poll()
  await pi.run()
  await pi.fire('agent_end', { messages: [{ role: 'assistant', stopReason: 'error', errorMessage: '額度用完了' }] })
  await pi.settle()
  assert.deepEqual([box.receipt(A).step, record().failedMails], ['over', [{ mail: A, error: '額度用完了' }]])
})

test('#5162 上次當掉留下的收據不擋重給：帳本說還沒做完，橋再放一次就再收一次', async t => {
  const box = temp(t)
  fs.mkdirSync(path.join(box.inbox, SID, 'done'), { recursive: true })
  fs.writeFileSync(path.join(box.inbox, SID, 'done', `${A}.json`), JSON.stringify(vector.receipts.running))
  box.put(A, vector.spool.followed)
  const pi = open(t, box)
  await pi.start()
  pi.poll()
  assert.deepEqual(pi.ids(), [A])
})

test('#5162 舊橋給的信（沒有帳本欄位）照舊：整份移到 done/、內文還在、在 done/ 的不再收', async t => {
  const box = temp(t)
  box.put(A, vector.spool.plain)
  const pi = open(t, box)
  await pi.start()
  pi.poll()
  assert.deepEqual(box.receipt(A), vector.spool.plain)
  await pi.run()
  await pi.settle()
  assert.deepEqual(box.receipt(A), vector.spool.plain, '不寫收據')
  box.put(A, vector.spool.plain)
  pi.poll()
  assert.deepEqual([pi.ids(), box.spooled(A)], [[A], false])
})

test('#5162 橋先把信收回去了，這邊就不交；兩邊只有一邊拿得到', t => {
  const box = temp(t)
  box.put(A, vector.spool.followed)
  const [entry] = nextEntries(box.inbox, SID, new Set())
  assert.equal(entry.ledger, true)
  fs.unlinkSync(path.join(box.inbox, SID, `${A}.json`))
  assert.equal(claimLetter(box.inbox, SID, A), false)
  fs.writeFileSync(path.join(box.inbox, 'x.json'), '{}')
  assert.deepEqual([claimLetter(box.inbox, SID, '../x'), fs.existsSync(path.join(box.inbox, 'x.json'))], [false, true])
  box.put(A, vector.spool.followed)
  assert.equal(claimLetter(box.inbox, SID, A), true)
  assert.equal(claimLetter(box.inbox, SID, A), false)
})

test('#5162 正要拿走時橋剛好收回去：不交進對話、不留收據', async t => {
  const box = temp(t)
  const pi = open(t, box)
  await pi.start()
  box.put(A, vector.spool.followed)
  const real = fs.renameSync
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from.endsWith(`${A}.json`)) fs.unlinkSync(from)
    return real(from, to)
  })
  pi.poll()
  assert.deepEqual([pi.ids(), box.receipt(A)], [[], undefined])
})

test('#5162 收據寫不進去要講出來，不當掉', t => {
  const box = temp(t)
  fs.mkdirSync(path.join(box.inbox, SID), { recursive: true })
  fs.writeFileSync(path.join(box.inbox, SID, 'done'), '擋住')
  const said = []
  const book = createLetters({ inboxDir: box.inbox, sessionId: SID, pid: 7, log: text => said.push(text) })
  book.enter(A)
  assert.equal(said.length, 1)
  assert.match(said[0], /記不下/)
  ackEntry(box.inbox, SID, A)
})

test('#5162 做完的收據一時寫不進去：先記著，心跳時補寫，不會一直停在做到一半', async t => {
  const box = temp(t)
  box.put(A, vector.spool.followed)
  const pi = open(t, box)
  await pi.start()
  pi.poll()
  await pi.run()
  const real = fs.renameSync
  let blocked = true
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (blocked && to.endsWith(path.join('done', `${A}.json`))) throw Object.assign(new Error('檔案被占用'), { code: 'EBUSY' })
    return real(from, to)
  })
  const said = t.mock.method(console, 'error', () => {})
  await pi.settle()
  pi.poll()
  assert.equal(box.receipt(A).step, 'in')
  assert.equal(said.mock.calls.filter(c => String(c.arguments[0]).includes('記不下')).length, 1, '同一件事只講一次')
  blocked = false
  pi.poll()
  assert.deepEqual([box.receipt(A).step, box.receipt(A).ran, pi.ids()], ['over', true, [A]])
})

test('#5162 有一封拿不動：講一次原因，後面的信照收，等一下再試它', async t => {
  const box = temp(t)
  box.put(A, { ...vector.spool.followed, at: 1 })
  box.put(B, { ...vector.spool.followed, at: 2 })
  const pi = open(t, box)
  await pi.start()
  const real = fs.renameSync
  let blocked = true
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (blocked && from.endsWith(`${A}.json`)) throw Object.assign(new Error('沒有權限'), { code: 'EPERM' })
    return real(from, to)
  })
  const said = t.mock.method(console, 'error', () => {})
  const inbox = () => pi.each(1)
  inbox()
  inbox()
  assert.deepEqual([pi.ids(), said.mock.calls.length], [[B], 1])
  await pi.run()
  await pi.settle()
  blocked = false
  pi.poll()
  assert.deepEqual(pi.ids(), [B, A])
})

test('#5162 剛拿走信、收據還沒寫就當掉：接回同一段對話時補成沒做成，讓橋再給；寫過收據的和不用回報的不動', async t => {
  const box = temp(t)
  box.put(A, vector.spool.followed)
  box.put(B, vector.spool.plain)
  assert.equal(claimLetter(box.inbox, SID, A), true)
  assert.equal(claimLetter(box.inbox, SID, B), true)
  assert.equal(box.receipt(A).step, undefined)
  const done = '00000000-0000-0000-0000-000000000003'
  box.put(done, vector.receipts.over)
  assert.equal(claimLetter(box.inbox, SID, done), true)
  const before = [box.receipt(B), box.receipt(done)]
  await open(t, box).start()
  assert.equal(box.receipt(A).step, 'back')
  assert.equal('text' in box.receipt(A), false)
  assert.deepEqual([box.receipt(B), box.receipt(done)], before)
})
