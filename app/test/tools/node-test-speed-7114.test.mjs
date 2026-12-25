import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parallelArgs } from '../../../ci/run-tests-lib.mjs'
import { lexJs, stripJsComments } from '../helpers/js-import-guard-2105.mjs'

const file = rel => fileURLToPath(new URL(`../../../${rel}`, import.meta.url))
const read = rel => fs.readFileSync(file(rel), 'utf8')

test('#7114 CI 的 Linux 同時跑的支數是核心數的一倍半；本機、Windows 與 Mac 照 Node 的預設', () => {
  assert.deepEqual(parallelArgs({ env: { CI: 'true' }, platform: 'linux', cores: 4 }), ['--test-concurrency=6'])
  assert.deepEqual(parallelArgs({ env: { CI: 'true' }, platform: 'linux', cores: 1 }), ['--test-concurrency=2'])
  assert.deepEqual(parallelArgs({ env: {}, platform: 'linux', cores: 4 }), [])
  for (const platform of ['win32', 'darwin']) assert.deepEqual(parallelArgs({ env: { CI: 'true' }, platform, cores: 4 }), [])
})

test('#7114 整套入口真的帶上支數，而且不強制結束（Windows 收尾會崩潰，變成假紅）', () => {
  const src = read('ci/run-tests.mjs')
  assert.match(src, /const nodeArgs = \['--test', '--test-timeout=120000', \.\.\.parallelArgs\(\)\]/)
  assert.doesNotMatch(src + read('ci/run-tests-lib.mjs'), /--test-force-exit/)
})

test('#7114 剝註釋記住算過的內容：同一份內容再問很快，換了內容照算，結果跟重新拆一次相同', () => {
  const blank = source => lexJs(source).comments.reduce((out, [start, stop]) => out.slice(0, start) + source.slice(start, stop).replace(/[^\n\r\u2028\u2029]/g, ' ') + out.slice(stop), source)
  const real = ['app/ui/lib/chat/chatpane/pane-talk.mjs', 'app/ui/lib/mobile/mobile-speak.mjs', 'app/ui/pages/list/list.js'].map(read)
  for (const source of [...real, ...real, ...real.map(text => `${text}\n/* 尾巴 */ const x = 1 // y\n`), '', 'const a = 1', '/* 只有註釋 */']) assert.equal(stripJsComments(source), blank(source))
  const big = `${real.join('\n')}\n// 第一次才要算\n`.repeat(3)
  const spent = () => { const from = process.hrtime.bigint(); stripJsComments(big); return Number(process.hrtime.bigint() - from) / 1000 }
  const first = spent(), again = Math.min(...Array.from({ length: 5 }, spent))
  assert.ok(again * 5 < first, `第一次 ${first} 微秒、再問一次 ${again} 微秒`)
})

test('#7114 mobile-speak 測完就結束，不空等念出的保險計時器', () => {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const r = spawnSync(process.execPath, [file('app/test/ui/mobile-speak.test.mjs')], { encoding: 'utf8', env, timeout: 25_000 })
  assert.equal(r.error?.code, undefined, '二十五秒內沒有結束')
  assert.equal(r.status, 0, r.stdout.slice(-2000))
})
