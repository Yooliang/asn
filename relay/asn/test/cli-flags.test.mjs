// scripts/cli-flags.mjs：命令列旗標的共同讀法（#2479 清債）。鎖「--名稱=值」與「--名稱 值」兩種寫法、不認得的旗標原字串交給呼叫端。
import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { eachFlag, outDirOf, parseFileFlags, printVerdict, takeDriverFlag } from '../scripts/cli-flags.mjs'

const collect = argv => {
  const seen = []
  eachFlag(argv, (a, val, raw) => { seen.push(a === '--x' || a === '--y' ? [a, val(), raw] : [a, undefined, raw]) })
  return seen
}

test('eachFlag：「--名稱=值」與「--名稱 值」都收，值會吃掉後面一個參數', () => {
  assert.deepEqual(collect(['--x=1', '--y', '2', '--z']), [['--x', '1', '--x=1'], ['--y', '2', '--y'], ['--z', undefined, '--z']])
})

test('eachFlag：值裡面的等號保留；不是 -- 開頭的參數不拆等號', () => {
  assert.deepEqual(collect(['--x=a=b']), [['--x', 'a=b', '--x=a=b']])
  assert.deepEqual(collect(['a=b']), [['a=b', undefined, 'a=b']])
})

test('eachFlag：不認得的旗標，呼叫端拿到的是原字串（含等號）', () => {
  assert.deepEqual(collect(['--nope=3']), [['--nope', undefined, '--nope=3']])
})

test('takeDriverFlag：--only 逗號分隔可重複、--out、--timeout、--browser；不認得回 false', () => {
  const opts = { only: [], out: '', timeoutMs: 15000, browser: '' }
  eachFlag(['--only', 'a,b', '--only=c,,d', '--out=/tmp/o', '--timeout', '2000', '--browser', 'chrome'], (a, val) => assert.equal(takeDriverFlag(opts, a, val), true))
  assert.deepEqual(opts, { only: ['a', 'b', 'c', 'd'], out: '/tmp/o', timeoutMs: 2000, browser: 'chrome' })
  eachFlag(['--other'], (a, val) => assert.equal(takeDriverFlag(opts, a, val), false))
})

test('outDirOf：沒給就放系統暫存資料夾底下的指定名稱，有給就轉成絕對路徑', () => {
  assert.equal(outDirOf('', 'asn-x'), path.join(os.tmpdir(), 'asn-x'))
  assert.equal(outDirOf(undefined, 'asn-x'), path.join(os.tmpdir(), 'asn-x'))
  assert.equal(outDirOf('rel/out', 'asn-x'), path.resolve('rel/out'))
})

test('parseFileFlags：旗標接檔案成對收；不認得的旗標、缺檔案各給固定訊息，先遇到哪個報哪個', () => {
  assert.deepEqual(parseFileFlags([], ['--a']), { pairs: [] })
  assert.deepEqual(parseFileFlags(['--a', 'x', '--b', 'y', '--a', 'z'], ['--a', '--b']), { pairs: [['--a', 'x'], ['--b', 'y'], ['--a', 'z']] })
  assert.deepEqual(parseFileFlags(['--c', 'x'], ['--a', '--b']), { error: '不認得的參數：--c' })
  assert.deepEqual(parseFileFlags(['--a'], ['--a']), { error: '--a 後面要接檔案' })
  assert.deepEqual(parseFileFlags(['--a', ''], ['--a']), { error: '--a 後面要接檔案' })
  assert.deepEqual(parseFileFlags(['--a', 'x', '--zz', '--a'], ['--a']), { error: '不認得的參數：--zz' })
  assert.deepEqual(parseFileFlags(['x'], ['--a']), { error: '不認得的參數：x' })
})

test('printVerdict：通過或失敗開頭，冒號後面接訊息（與改前 hooks-marker-scan、hooks-probe 印的逐字相同）', () => {
  const lines = []
  const orig = console.log
  console.log = m => lines.push(m)
  try { printVerdict({ ok: true, message: '標記掃得到' }); printVerdict({ ok: false, message: '收不到 node_claim' }) } finally { console.log = orig }
  assert.deepEqual(lines, ['通過：標記掃得到', '失敗：收不到 node_claim'])
})
