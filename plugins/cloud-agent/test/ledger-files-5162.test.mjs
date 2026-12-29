import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { cleanEnv, install, repoDir, runNode, tmp } from './_helpers.mjs'

const home = tmp()
install(home)
process.env.ASN_CLOUD_HOME = home
after(() => fs.rmSync(home, { recursive: true, force: true }))
const at = name => pathToFileURL(path.join(home, name)).href
const book = await import(at('ledger-book.mjs'))
const { Ledger } = await import(at('ledger-files.mjs'))
const { cases } = JSON.parse(fs.readFileSync(path.join(repoDir, 'shared/test-vectors/ledger-files.json'), 'utf8'))
let made = 0
const fresh = opts => new Ledger({ root: path.join(home, `ledger-${++made}`), ...opts })

const OPS = {
  sync: (l, room, ...a) => book.ledgerSync(l, { room }, ...a), accept: (l, room, ...a) => book.ledgerAccept(l, { room }, ...a), report: (l, room) => book.ledgerReport(l, { room }),
  reported: (l, room, sent) => book.ledgerReported(l, { room }, sent), take: (l, room, ...a) => book.ledgerTake(l, { room }, ...a), mark: (l, room, ...a) => book.ledgerMark(l, { room }, ...a),
  trim: (l, room, now) => book.ledgerTrim(l, { room }, now), mailbox: (l, now, all) => book.ledgerMailbox(l, now, { all: all === true }),
  seats: (l, room) => book.ledgerSeats(l, { room }), purge: book.ledgerPurge, sweep: book.ledgerSweep, boot: book.ledgerBoot, wipe: book.ledgerWipe,
}
const read = file => fs.readFileSync(file, 'utf8')
const plain = v => JSON.parse(JSON.stringify(v))
const diskOf = root => Object.fromEntries(fs.readdirSync(root, { recursive: true }).filter(f => /\.jsonl?$/.test(f)).sort()
  .map(f => [f, f.endsWith('.json') ? JSON.parse(read(path.join(root, f))) : read(path.join(root, f)).split('\n').filter(Boolean).map(l => JSON.parse(l))]))

for (const c of cases) {
  test(`#5162 本機帳本檔案層（Node，和 Python 同一份資料）：${c.name}`, () => {
    const ledger = fresh()
    assert.equal(ledger.openWriter(), true)
    c.steps.forEach(({ op: [name, ...args], got }, i) => assert.deepEqual(plain(OPS[name](ledger, ...args)), got, `第 ${i + 1} 步 ${name}`))
    assert.deepEqual(diskOf(ledger.root), c.disk)
    ledger.closeWriter()
  })
}

test('#5162 每台只有一個寫者：別的程式活著就拿不到；死掉的、程序編號被重用的才接手；沒拿到的不能寫', async () => {
  const root = path.join(home, 'writer'), mine = new Ledger({ root }), other = new Ledger({ root })
  assert.equal(mine.openWriter(), true)
  assert.equal(other.openWriter(), false)
  assert.deepEqual(book.ledgerSync(other, { room: 'dm-1' }, { members: [] }, 0), { error: 'not_writer' })
  mine.closeWriter()
  assert.equal(other.writer(), null)
  const gone = await runNode(['-e', 'console.log(process.pid)'], process.env)
  fs.writeFileSync(other.writerFile, JSON.stringify({ pid: Number(gone.stdout), start: '1' }))
  assert.equal(other.openWriter(), true)
  other.closeWriter()
  fs.writeFileSync(other.writerFile, JSON.stringify({ pid: process.pid, start: '1' }))
  assert.equal(other.openWriter(), true, '同一個編號、不是同一支程式')
  other.closeWriter()
  const tries = await Promise.all(Array.from({ length: 6 }, () => runNode(['--input-type=module', '-e',
    `const { Ledger } = await import(${JSON.stringify(at('ledger-files.mjs'))}); const l = new Ledger({ root: ${JSON.stringify(root)} }); console.log(l.openWriter()); await new Promise(r => setTimeout(r, 1500))`], process.env)))
  assert.equal(tries.filter(t => t.stdout.trim() === 'true').length, 1, '同時搶只有一支拿到')
})

const WORK = `
const { Ledger } = await import(process.argv[1])
const B = await import(process.argv[2])
const [root, killAt, now] = [process.argv[3], Number(process.argv[4]), Number(process.argv[5])]
let step = 0
const l = new Ledger({ root, step: () => { if (++step === killAt) process.kill(process.pid, 'SIGKILL') } })
if (!l.openWriter()) throw new Error('not writer')
const DAY = 86400000, me = 'p:a', dm = { room: 'dm-1' }, T = Date.parse('2026-12-01T00:00:00Z')
const all = Array.from({ length: 12 }, (_, i) => ({ seq: i + 1, at: new Date(T + i * DAY).toISOString(), from: 'n:W/x', body: '信' + (i + 1), for_me: i % 3 !== 2 }))
const ok = got => { if (got.error) throw new Error(JSON.stringify(got)); return got }
ok(B.ledgerBoot(l))
let got = ok(B.ledgerSync(l, dm, { kind: 'pair', members: [{ id: me, visible_from_seq: 0, label: '甲' }], cursors: { [me]: { read_seq: 0, delivered_seq: 0, acked_seq: 0, acked_ahead: [] } } }, now))
while (got.written_seq < 12) {
  const since = got.written_seq, page = all.filter(m => m.seq > since).slice(0, 5)
  got = ok(B.ledgerAccept(l, dm, { since, seen_from: 0, last_seq: 12, full: page.at(-1).seq < 12, views: { [me]: page } }))
}
for (const { seq } of ok(B.ledgerMailbox(l, now)).letters) {
  ok(B.ledgerTake(l, dm, me, seq, 'work-' + now, now))
  ok(B.ledgerMark(l, dm, me, { step: 'done', seqs: [seq] }, now))
  if (seq % 4 === 0) ok(B.ledgerTrim(l, dm, now))
}
ok(B.ledgerTrim(l, dm, now))
ok(B.ledgerPurge(l, now))
console.log('steps', step)
`
test('#5162 在每一個寫入點各殺一次程式：重開後不漏、不重複，水位走到底', async () => {
  const work = (root, killAt, now) => runNode(['--input-type=module', '-e', WORK, at('ledger-files.mjs'), at('ledger-book.mjs'), root, String(killAt), String(now)], cleanEnv({ ASN_CLOUD_HOME: home }))
  const T = Date.parse('2026-12-20T00:00:00Z')
  const whole = await work(path.join(home, 'crash-0'), 0, T)
  const steps = Number(/steps (\d+)/.exec(whole.stdout)?.[1])
  assert.ok(steps > 30, whole.stderr)
  for (let n = 1; n <= steps; n++) {
    const root = path.join(home, `crash-${n}`)
    assert.equal((await work(root, n, T)).status, null, `第 ${n} 點應該被殺`)
    const again = await work(root, 0, T + 11 * 60_000)
    assert.equal(again.status, 0, `第 ${n} 點之後重開：${again.stderr}`)
    const disk = diskOf(root), state = disk['rooms/dm-1.state.json']
    const seqs = Object.entries(disk).filter(([f]) => f.endsWith('.jsonl') && !f.includes('.ledger.')).sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([, rows]) => rows.map(r => r.seq))
    assert.deepEqual(seqs, Array.from({ length: 12 }, (_, i) => i + 1), `第 ${n} 點：每一號剛好一次`)
    assert.deepEqual([state.written_seq, state.seats['p:a'].cursor.acked_seq, state.seats['p:a'].cursor.acked_ahead], [12, 12, []], `第 ${n} 點`)
    assert.deepEqual(fs.readdirSync(path.join(root, 'rooms')).filter(f => f.endsWith('.tmp')), [], `第 ${n} 點：沒有殘留檔`)
  }
})

test('#5162 檔案壞了講得出來：狀態檔壞掉照熱檔重建、別的對話的狀態檔與新版格式一律不動', () => {
  const ledger = fresh()
  ledger.openWriter()
  const sync = room => book.ledgerSync(ledger, { room }, { kind: 'pair', members: [{ id: 'p:a', visible_from_seq: 0 }], cursors: { 'p:a': { read_seq: 0, delivered_seq: 0, acked_seq: 0, acked_ahead: [] } } }, 1)
  sync('dm-1')
  book.ledgerAccept(ledger, { room: 'dm-1' }, { since: 0, seen_from: 0, last_seq: 2, full: false, views: { 'p:a': [1, 2].map(seq => ({ seq, at: '2026-12-20T00:00:00Z', from: 'x', body: 'b', for_me: true })) } })
  const left = `${ledger.file('dm-1', 'jsonl')}.123.tmp`
  fs.writeFileSync(left, '寫到一半')
  assert.equal(book.ledgerBoot(ledger).ok, true)
  assert.equal(fs.existsSync(left), false, '寫到一半的暫存檔開起來就清')
  const state = ledger.file('dm-1', 'state.json'), good = read(state)
  fs.writeFileSync(state, '{壞')
  assert.deepEqual(book.ledgerMailbox(ledger, 1).broken, { 'dm-1': 'broken_state' })
  assert.equal(sync('dm-1').written_seq, 2)
  assert.deepEqual(book.ledgerMailbox(ledger, 1).letters.map(l => l.seq), [1, 2])
  fs.writeFileSync(state, good.replace('"v":1', '"v":2'))
  assert.deepEqual(sync('dm-1'), { error: 'unknown_version' })
  assert.match(read(state), /"v":2/)
  fs.writeFileSync(state, good.replace('dm-1', 'dm-2'))
  assert.deepEqual(sync('dm-1'), { error: 'bad_request' })
  ledger.closeWriter()
})
