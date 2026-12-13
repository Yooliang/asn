import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { CMD_LIMIT, SPLIT_ERROR, batchesOf, runSuite, startFailText } from '../../../ci/run-tests-lib.mjs'

const names = n => Array.from({ length: n }, (_, i) => `test/ui/${'長'.repeat(30)}-${String(i).padStart(4, '0')}.test.mjs`)
const tapPathOf = args => args.find(a => a.startsWith('--test-reporter-destination=') && a.endsWith('.tap')).split('=')[1]
const OK = { status: 0 }

test('#3740 檔名合計超過 Windows 指令上限：分批跑，每個檔恰好跑一次，每一批的指令都不超過上限', () => {
  const files = names(900)
  assert.ok(files.reduce((n, f) => n + f.length + 1, 0) > 32767, '前提：全部列在一道指令會超過 32767')
  const calls = []
  const code = runSuite({ nodeArgs: ['--test', '--test-timeout=120000'], files, cwd: '/w', env: {}, xvfb: false, limitMs: 60000, say: () => {}, stdio: 'pipe', run: (cmd, args) => { calls.push([cmd, args]); return OK } })
  assert.equal(code, 0)
  assert.ok(calls.length > 1, '分成好幾批')
  const seen = calls.flatMap(([, args]) => args.filter(a => a.endsWith('.test.mjs')))
  assert.deepEqual([...seen].sort(), [...files].sort(), '每個檔都跑到、沒有重複、沒有少')
  for (const [cmd, args] of calls) assert.ok([cmd, ...args].reduce((n, x) => n + x.length + 1, 0) < 32767, '每批指令長度要在 Windows 上限內')
  assert.ok(CMD_LIMIT < 32767)
})

test('#3740 分批照樣分批切：邊界與順序', () => {
  assert.deepEqual(batchesOf(['aa', 'bb', 'cc'], 0, 100), [['aa', 'bb', 'cc']])
  assert.deepEqual(batchesOf(['aa', 'bb', 'cc'], 0, 6), [['aa', 'bb'], ['cc']])
  assert.deepEqual(batchesOf(['x'.repeat(50)], 0, 6), [['x'.repeat(50)]], '單一檔比上限長也要跑（自成一批）')
  assert.deepEqual(batchesOf([], 0, 6), [])
})

test('#3740 分批時：任何一批紅整套就紅，但每一批都跑到；整套時限是總共的、不是每批各一份', () => {
  const files = names(900)
  const limits = []
  let n = 0
  let clock = 0
  const code = runSuite({ nodeArgs: ['--test'], files, cwd: '/w', env: {}, xvfb: false, limitMs: 1000, now: () => clock, say: () => {}, stdio: 'pipe', run: (cmd, args, opts) => { limits.push(opts.timeout); clock += 100; n++; return n === 2 ? { status: 1 } : OK } })
  assert.equal(code, 1)
  assert.ok(n > 2, '紅了之後後面幾批仍然跑')
  assert.equal(limits[0], 1000)
  assert.equal(limits[1], 900)
  assert.ok(limits.at(-1) < limits[0], '後面幾批的時限是剩下的')
})

test('#3740 整套時限用完時，沒跑到的批數講明白、算失敗，不是安靜結束', () => {
  const said = []
  let clock = 0
  const code = runSuite({ nodeArgs: ['--test'], files: names(900), cwd: '/w', env: {}, xvfb: false, limitMs: 250, now: () => clock, say: l => said.push(l), stdio: 'pipe', run: () => { clock += 300; return OK } })
  assert.equal(code, 1)
  assert.ok(said.some(l => l.includes('沒跑到')), said.join('\n'))
})

test('#3740 測試程式啟動失敗：印白話原因與錯誤代碼，算失敗；別的錯誤代碼也印代碼', () => {
  for (const [c, why] of [['ENOENT', '找不到'], ['E2BIG', '指令太長'], ['ENAMETOOLONG', '指令太長'], ['EWHATEVER', '作業系統沒有讓它啟動']]) {
    const said = []
    const code = runSuite({ nodeArgs: ['--test'], files: ['a'], cwd: '/w', env: {}, xvfb: false, limitMs: 60000, say: l => said.push(l), stdio: 'pipe', run: () => ({ error: { code: c }, status: null }) })
    assert.equal(code, 1)
    assert.ok(said.some(l => l.includes(why) && l.includes(`錯誤代碼 ${c}`)), `${c}：${said.join('|')}`)
  }
  assert.match(startFailText(undefined), /錯誤代碼 未知/)
})

test('#3740 暫存的 tap 資料夾用完就刪，紅、逾時、啟動失敗也一樣', () => {
  const dirs = []
  const go = run => runSuite({ nodeArgs: ['--test'], files: ['a'], cwd: '/w', env: {}, xvfb: false, limitMs: 60000, say: () => {}, stdio: 'pipe', run: (cmd, args) => { dirs.push(path.dirname(tapPathOf(args))); fs.writeFileSync(tapPathOf(args), 'TAP version 13\n'); return run } })
  go(OK)
  go({ status: 1 })
  go({ error: { code: 'ETIMEDOUT' }, status: null })
  go({ error: { code: 'ENOENT' }, status: null })
  assert.equal(dirs.length, 4)
  for (const d of dirs) assert.ok(!fs.existsSync(d), `${d} 還在`)
})

test('#3740 測試本體自己丟出同一句切包錯誤、名稱不在這次的檔案清單裡：不重跑，直接紅', () => {
  const tap = ['TAP version 13', `# Error: ${SPLIT_ERROR}.`, 'not ok 1 - 某一支測試的名稱', '  ---', "  error: 'test failed'", '  ...'].join('\n')
  const calls = []
  const code = runSuite({ nodeArgs: ['--test'], files: ['a.test.mjs'], cwd: '/w', env: {}, xvfb: false, limitMs: 60000, say: () => {}, stdio: 'pipe', run: (cmd, args) => { calls.push(args); if (calls.length === 1) fs.writeFileSync(tapPathOf(args), tap); return { status: 1 } } })
  assert.equal(code, 1)
  assert.equal(calls.length, 1, '沒有白跑第二次')
})

test('#3740 分批時，切包錯誤的檔在別批也能重跑；重跑的是清單裡的檔', () => {
  const files = names(900)
  const target = files[850]
  const tap = ['TAP version 13', `# Error: ${SPLIT_ERROR}.`, `not ok 1 - ${target}`, '  ---', "  error: 'test failed'", '  ...'].join('\n')
  const calls = []
  const code = runSuite({ nodeArgs: ['--test'], files, cwd: '/w', env: {}, xvfb: false, limitMs: 60000, say: () => {}, stdio: 'pipe', run: (cmd, args) => { calls.push(args); const hit = args.includes(target) && args.some(a => a.endsWith('.tap')); if (hit) { fs.writeFileSync(tapPathOf(args), tap); return { status: 1 } } return OK } })
  assert.equal(code, 0)
  const last = calls.at(-1)
  assert.deepEqual(last.filter(a => a.endsWith('.test.mjs')), [path.resolve('/w', target)])
})
