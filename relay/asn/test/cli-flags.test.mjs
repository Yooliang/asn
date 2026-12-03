// scripts/cli-flags.mjs：命令列旗標的共同讀法（#2479 清債）。鎖「--名稱=值」與「--名稱 值」兩種寫法、不認得的旗標原字串交給呼叫端。
import test from 'node:test'
import assert from 'node:assert/strict'
import { eachFlag, takeDriverFlag } from '../scripts/cli-flags.mjs'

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
