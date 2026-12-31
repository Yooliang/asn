import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runSuite } from '../../../ci/run-tests-lib.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const FIX = fileURLToPath(new URL('./fixtures-8399/', import.meta.url))
const LIMIT = 12000

function suite(name, rerunOnTimeout = true, run = spawnSync) {
  const dir = tmpDir('asn-8399-')
  const said = []
  const env = { ...process.env, ASN_FIX_DIR: dir }
  delete env.NODE_TEST_CONTEXT
  const code = runSuite({ nodeArgs: ['--test'], files: [path.join(FIX, `${name}.fix.mjs`)], cwd: FIX, env, xvfb: false, limitMs: LIMIT, say: l => said.push(l), stdio: 'pipe', rerunOnTimeout, run })
  const mark = path.join(dir, `${name}.count`)
  const text = fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8') : ''
  return { code, said, runs: text.length }
}

const reruns = said => said.filter(l => l.includes('第一次超時、已自動重跑一次')).length
const timeouts = said => said.filter(l => l.includes('分鐘沒結束，已收掉')).length

test('#8399 第一次超時、第二次正常：算過，紀錄寫明重跑過一次', () => {
  const r = suite('once')
  assert.deepEqual([r.code, r.runs, reruns(r.said)], [0, 2, 1], r.said.join('\n'))
})

test('#8399 兩次都超時：失敗，只重跑一次，超時訊息照舊', () => {
  const r = suite('slow')
  assert.deepEqual([r.code, r.runs, reruns(r.said), timeouts(r.said)], [1, 2, 1, 2], r.said.join('\n'))
})

test('#8399 有測試失敗不重跑：直接失敗的、失敗後收不掉拖到超時的都一樣', () => {
  const quick = suite('fail')
  assert.deepEqual([quick.code, quick.runs, reruns(quick.said)], [1, 1, 0], quick.said.join('\n'))
  const hung = suite('fail-hang')
  assert.deepEqual([hung.code, hung.runs, reruns(hung.said), timeouts(hung.said)], [1, 1, 0, 1], hung.said.join('\n'))
})

test('#8399 沒開重跑（平常的 CI、本機）超時照舊直接失敗', () => {
  const r = suite('once', false)
  assert.deepEqual([r.code, r.runs, reruns(r.said)], [1, 1, 0], r.said.join('\n'))
})

test('#8399 分批時：前面已有一批紅，後面超時不重跑', () => {
  const said = []
  let n = 0
  const code = runSuite({ nodeArgs: ['--test'], files: ['a'.repeat(40), 'b'.repeat(40)], cwd: '/w', env: {}, xvfb: false, limitMs: 60000, cmdLimit: 1, rerunOnTimeout: true, say: l => said.push(l), run: () => (++n === 1 ? { status: 1 } : { error: { code: 'ETIMEDOUT' }, status: null }) })
  assert.deepEqual([code, n, reruns(said)], [1, 2, 0], said.join('\n'))
})

test('#8399 行程被硬殺（Windows 收掉的方式）時，失敗已經寫進結果檔，一樣不重跑', () => {
  const r = suite('fail-hang', true, (cmd, args, opts) => spawnSync(cmd, args, { ...opts, killSignal: 'SIGKILL' }))
  assert.deepEqual([r.code, r.runs, reruns(r.said), timeouts(r.said)], [1, 1, 0, 1], r.said.join('\n'))
})

test('#8399 時限在批次之間用完：前面全過才重跑，前面有紅不重跑', () => {
  for (const [status, expected] of [[0, 1], [1, 0]]) {
    const said = []
    let clock = 0
    runSuite({ nodeArgs: ['--test'], files: ['a'.repeat(40), 'b'.repeat(40)], cwd: '/w', env: {}, xvfb: false, limitMs: 250, cmdLimit: 1, now: () => clock, rerunOnTimeout: true, say: l => said.push(l), run: () => { clock += 300; return { status } } })
    assert.equal(reruns(said), expected, said.join('\n'))
  }
})

test('#8399 發版打包的全套測試有開重跑，入口照著開關傳下去', () => {
  const read = p => fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(read('.github/workflows/asn-release.yml'), /ASN_RERUN_ON_TIMEOUT: '1'\n {8}run: \|\n {10}set -euo pipefail\n {10}npm test\n/)
  assert.match(read('ci/run-tests.mjs'), /rerunOnTimeout: env\.ASN_RERUN_ON_TIMEOUT === '1'/)
})
