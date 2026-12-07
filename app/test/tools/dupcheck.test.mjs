// tools/dupcheck 的自測，放在 app/test 讓 CI 跑得到（不連網：後台一律用假 fetch）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { extractFn, findStart, sliceFrom } from '../../../tools/dupcheck/extract.mjs'
import { askPair, endpoint, MAX_SOURCE } from '../../../tools/dupcheck/client.mjs'
import { grade, renderReport, main, EXIT, CALIBRATED_MAX_AGE_MS, calibrationPassed } from '../../../tools/dupcheck/run.mjs'

const KEY = 'FAKE-KEY-NOT-REAL'
const URL_BASE = 'https://example.invalid/functions/v1/relay'
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dupcheck-'))
const reply = (status, body) => ({ status, json: async () => body })
const part = (name, source = 'const a = 1') => ({ name, file: `${name}.mjs`, source })

// ---- extract ----
test('extract：函式宣告、單行箭頭、多行箭頭、Rust fn 都取得到', () => {
  const dir = tmp()
  fs.writeFileSync(path.join(dir, 'a.mjs'), 'export function foo(x) {\n  return { v: x }\n}\nconst bar = n => Number.isFinite(n) ? n : null\nconst baz = (a,\n  b) =>\n  a + b\nconst after = 1\n')
  fs.writeFileSync(path.join(dir, 'a.rs'), 'pub fn rust_one(x: i32) -> i32 {\n    x + 1\n}\nfn other() {}\n')
  assert.equal(extractFn(dir, { file: 'a.mjs', name: 'foo' }).source.trim(), 'export function foo(x) {\n  return { v: x }\n}')
  assert.match(extractFn(dir, { file: 'a.mjs', name: 'bar' }).source, /^const bar = n => Number\.isFinite\(n\) \? n : null/)
  assert.equal(extractFn(dir, { file: 'a.mjs', name: 'baz' }).source.split('\n').length, 3)
  assert.equal(extractFn(dir, { file: 'a.rs', name: 'rust_one' }).source, 'pub fn rust_one(x: i32) -> i32 {\n    x + 1\n}')
})

test('extract：只讀 repo 內的原始碼檔——../ 跳出去、絕對路徑、點開頭的檔（.env）、非原始碼副檔名一律拒絕，且不讀檔', () => {
  const dir = tmp()
  const repo = path.join(dir, 'repo')
  fs.mkdirSync(path.join(repo, 'tools', 'dupcheck'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'ok.mjs'), 'export const ok = x => x\n')
  fs.writeFileSync(path.join(repo, 'tools', 'dupcheck', '.env'), 'DUPCHECK_RELAY_KEY=FAKE-NOT-REAL\n')
  fs.writeFileSync(path.join(repo, 'notes.txt'), 'x')
  fs.writeFileSync(path.join(dir, 'outside.mjs'), 'export const out = 1\n')
  assert.equal(extractFn(repo, { file: 'ok.mjs', name: 'ok' }).source, 'export const ok = x => x')
  for (const file of ['../outside.mjs', path.join(dir, 'outside.mjs'), 'tools/dupcheck/.env', 'notes.txt', '.hidden/a.mjs', 'ok.mjs/../../outside.mjs', '../不存在的檔.mjs']) {
    assert.throws(() => extractFn(repo, { file, name: 'out' }), /不在 repo 內|點開頭|只讀/, file)
  }
})

test('extract：repo 內的符號連結指向 .env 或非原始碼檔也拒絕（點開頭與副檔名對連結指向的真實檔也檢查）', t => {
  const dir = tmp()
  fs.mkdirSync(path.join(dir, 'tools', 'dupcheck'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'tools', 'dupcheck', '.env'), 'export const k = 1\n')
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'export const n = 1\n')
  try {
    fs.symlinkSync(path.join(dir, 'tools', 'dupcheck', '.env'), path.join(dir, 'x.mjs'))
    fs.symlinkSync(path.join(dir, 'notes.txt'), path.join(dir, 'y.mjs'))
  } catch { t.skip('這台不能建符號連結（Windows 需要開發人員模式或系統管理員）'); return }
  assert.throws(() => extractFn(dir, { file: 'x.mjs', name: 'k' }), /點開頭/)
  assert.throws(() => extractFn(dir, { file: 'y.mjs', name: 'n' }), /只讀/)
})

test('extract：找不到丟錯；括號深度回到 0 才停', () => {
  const dir = tmp()
  fs.writeFileSync(path.join(dir, 'a.mjs'), 'function f() {\n  if (x) {\n    y()\n  }\n}\nfunction g() {}\n')
  assert.throws(() => extractFn(dir, { file: 'a.mjs', name: 'nope' }), /找不到 nope/)
  assert.equal(findStart(['x', 'function f() {'], 'f'), 1)
  assert.equal(sliceFrom(['function f() {', '  if (x) {', '  }', '}', 'function g() {}'], 0).text.split('\n').length, 4)
})

// ---- client ----
test('client：POST 到 ?action=jev_pair、標頭有 x-relay-key、body 只有 a 與 b 沒有題目類欄位', async () => {
  let seen
  const fetchImpl = async (u, init) => { seen = { u, init }; return reply(200, { verdict: 'same', p: 0.97, model: 'm1' }) }
  const r = await askPair({ url: URL_BASE + '/', key: KEY, a: part('a'), b: part('b'), fetchImpl })
  assert.equal(seen.u, URL_BASE + '?action=jev_pair')
  assert.equal(seen.init.method, 'POST')
  assert.equal(seen.init.headers['x-relay-key'], KEY)
  const body = JSON.parse(seen.init.body)
  assert.deepEqual(Object.keys(body).sort(), ['a', 'b'])
  assert.deepEqual(Object.keys(body.a).sort(), ['file', 'name', 'source'])
  assert.ok(!/question|prompt|threshold|題目/.test(seen.init.body), '呼叫端不能帶題目')
  assert.ok(!seen.init.body.includes(KEY), '金鑰只放標頭')
  assert.deepEqual(r, { verdict: 'same', p: 0.97, model: 'm1', status: 200, truncated: false })
  assert.equal(endpoint('https://x.invalid/relay?action=jev_pair'), 'https://x.invalid/relay?action=jev_pair')
})

test('client：404／429／400／其他狀態／網路錯各自的訊息，且都不含金鑰', async () => {
  const run = fetchImpl => askPair({ url: URL_BASE, key: KEY, a: part('a'), b: part('b'), fetchImpl })
  const cases = [
    [async () => reply(404, {}), /後台沒開或這個節點不在白名單（找領隊）/, 404],
    [async () => reply(429, {}), /已超過次數上限/, 429],
    [async () => reply(400, { error: KEY }), /輸入不合/, 400],
    [async () => reply(500, {}), /後台回應錯誤（500）/, 500],
    [async () => { throw new Error(`connect failed with ${KEY}`) }, /連不上後台/, undefined],
    [async () => reply(200, { verdict: 'maybe' }), /格式不對/, 200],
  ]
  for (const [f, re, status] of cases) {
    const err = await run(f).then(() => null, e => e)
    assert.ok(err, String(re))
    assert.match(err.message, re)
    assert.equal(err.status, status)
    assert.ok(!err.message.includes(KEY) && !String(err.stack).includes(KEY), '錯誤訊息不含金鑰')
  }
})

test('client：source 超過 4000 字元送出前截斷並標記 truncated', async () => {
  let body
  const fetchImpl = async (u, init) => { body = JSON.parse(init.body); return reply(200, { verdict: 'diff', p: null, model: 'm' }) }
  const r = await askPair({ url: URL_BASE, key: KEY, a: part('a', 'x'.repeat(MAX_SOURCE + 50)), b: part('b'), fetchImpl })
  assert.equal(body.a.source.length, MAX_SOURCE)
  assert.equal(r.truncated, true)
  assert.equal(r.p, null)
  assert.ok(!JSON.stringify(r).includes(KEY))
})

// ---- grade 與報告 ----
test('grade：same／diff／soft 的對照', () => {
  assert.deepEqual(['same', 'unsure', 'diff'].map(v => grade('same', v)), ['ok', 'miss', 'WRONG'])
  assert.deepEqual(['diff', 'unsure', 'same'].map(v => grade('diff', v)), ['ok', 'miss', 'FALSE-POSITIVE'])
  assert.deepEqual(['same', 'unsure', 'diff'].map(v => grade('soft', v)), ['ok', 'ok', 'WRONG'])
  assert.equal(grade(undefined, 'same'), '候選')
})

test('報告：檔頭註明只當候選、表格欄位齊、截斷有標記', () => {
  const md = renderReport({ title: 't', at: '2026-12-07T00:00:00Z', model: 'm', rows: [
    { expect: 'same', aName: 'f|g', bName: 'h', a: { file: 'a.mjs', line: 3 }, b: { file: 'b.mjs', line: 9, truncated: true }, sent: { verdict: 'same', p: 0.9, truncated: true }, grade: 'ok' },
    { expect: 'diff', aName: 'x', bName: 'y', error: '已超過次數上限' },
  ] })
  assert.match(md, /只當候選/)
  assert.match(md, /\| # \| a \| b \| 來源 \| 期望 \| verdict \| p \| 對照 \|/)
  assert.match(md, /a\.mjs:3 ↔ b\.mjs:9（原始碼取到上限）（送出時截斷）/)
  assert.match(md, /f\\\|g/)
  assert.match(md, /ERR/)
})

test('calibrationPassed：same 類沒全 ok、有錯誤列或 WRONG 都不算', () => {
  const ok = [{ expect: 'same', grade: 'ok' }, { expect: 'diff', grade: 'miss' }]
  assert.equal(calibrationPassed(ok), true)
  assert.equal(calibrationPassed([{ expect: 'same', grade: 'miss' }]), false)
  assert.equal(calibrationPassed([...ok, { expect: 'diff', grade: 'FALSE-POSITIVE' }]), false)
  assert.equal(calibrationPassed([...ok, { expect: 'diff', error: 'x' }]), false)
})

// ---- 流程：金鑰、校準 ----
function fixture() {
  const repo = tmp()
  const dir = tmp()
  fs.writeFileSync(path.join(repo, 'm.mjs'), 'export const one = n => n + 1\nexport const two = n => 1 + n\nexport const other = s => s.length\n')
  const specs = [
    { expect: 'same', a: { file: 'm.mjs', name: 'one' }, b: { file: 'm.mjs', name: 'two' } },
    { expect: 'diff', a: { file: 'm.mjs', name: 'one' }, b: { file: 'm.mjs', name: 'other' } },
  ]
  fs.writeFileSync(path.join(dir, 'calibration.json'), JSON.stringify(specs))
  const pairs = path.join(dir, 'pairs.json')
  fs.writeFileSync(pairs, JSON.stringify([{ a: { file: 'm.mjs', name: 'one' }, b: { file: 'm.mjs', name: 'other' } }]))
  return { repo, dir, pairs }
}
const goodFetch = (calls = []) => async (u, init) => {
  const b = JSON.parse(init.body)
  calls.push(b)
  return reply(200, { verdict: b.b.source.includes('1 + n') ? 'same' : 'diff', p: 0.96, model: 'm1' })
}
const env = { DUPCHECK_RELAY_URL: URL_BASE, DUPCHECK_RELAY_KEY: KEY }

test('沒有金鑰就結束碼 3，--dry 不需要金鑰也不連網', async () => {
  const { repo, dir } = fixture()
  const logs = []
  const log = s => logs.push(s)
  const noNet = async () => { throw new Error('不該連網') }
  assert.equal(await main(['calibrate', '--repo', repo], { env: {}, dir, log, fetchImpl: noNet }), EXIT.noKey)
  assert.equal(EXIT.noKey, 3)
  assert.match(logs.join('\n'), /DUPCHECK_RELAY_KEY/)
  assert.equal(await main(['calibrate', '--repo', repo, '--dry'], { env: {}, dir, log, fetchImpl: noNet }), EXIT.ok)
})

test('.env 讀得到網址與金鑰；輸出與報告不含金鑰', async () => {
  const { repo, dir } = fixture()
  fs.writeFileSync(path.join(dir, '.env'), `DUPCHECK_RELAY_URL=${URL_BASE}\nDUPCHECK_RELAY_KEY=${KEY}\n`)
  const logs = []
  assert.equal(await main(['calibrate', '--repo', repo], { env: {}, dir, log: s => logs.push(s), fetchImpl: goodFetch() }), EXIT.ok)
  const outDir = path.join(dir, 'out')
  for (const f of fs.readdirSync(outDir)) assert.ok(!fs.readFileSync(path.join(outDir, f), 'utf8').includes(KEY), f)
  assert.ok(!logs.join('\n').includes(KEY))
})

test('pairs 沒有校準紀錄就拒絕（結束碼 4）；calibrate 判對後允許；超過 24 小時又拒絕', async () => {
  const { repo, dir, pairs } = fixture()
  const log = () => {}
  const calls = []
  assert.equal(await main(['pairs', pairs, '--repo', repo], { env, dir, log, fetchImpl: goodFetch(calls) }), EXIT.notCalibrated)
  assert.equal(calls.length, 0, '拒絕時不能送出任何請求')
  const t0 = Date.now()
  assert.equal(await main(['calibrate', '--repo', repo], { env, dir, log, fetchImpl: goodFetch(), now: t0 }), EXIT.ok)
  const rec = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'calibrated.json'), 'utf8'))
  assert.equal(rec.rows, 2)
  assert.equal(rec.model, 'm1')
  assert.equal(await main(['pairs', pairs, '--repo', repo, '--conc', '2'], { env, dir, log, fetchImpl: goodFetch(calls), now: t0 + 1000 }), EXIT.ok)
  assert.equal(calls.length, 1)
  assert.equal(await main(['pairs', pairs, '--repo', repo], { env, dir, log, fetchImpl: goodFetch(calls), now: t0 + CALIBRATED_MAX_AGE_MS + 1000 }), EXIT.notCalibrated)
  assert.equal(calls.length, 1)
})

test('calibrate 有判錯就不留校準紀錄，pairs 照樣拒絕', async () => {
  const { repo, dir, pairs } = fixture()
  const wrong = async () => reply(200, { verdict: 'diff', p: 0.1, model: 'm1' })
  await main(['calibrate', '--repo', repo], { env, dir, log: () => {}, fetchImpl: wrong })
  assert.ok(!fs.existsSync(path.join(dir, 'out', 'calibrated.json')))
  assert.equal(await main(['pairs', pairs, '--repo', repo], { env, dir, log: () => {}, fetchImpl: goodFetch() }), EXIT.notCalibrated)
})
