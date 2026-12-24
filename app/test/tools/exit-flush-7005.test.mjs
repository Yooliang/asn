import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { root } from '../../../build/lib/root.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const repo = path.join(root, '..')
const ROOT_LIB = path.join(repo, 'build/lib/root.mjs')

function runWithBusyReader(args, { busyMs, from = 'stdout' }) {
  const child = spawn(process.execPath, args, { stdio: ['ignore', from === 'stdout' ? 'pipe' : 'ignore', from === 'stderr' ? 'pipe' : 'ignore'] })
  const chunks = []
  child[from].on('data', d => chunks.push(d))
  const ended = new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', code => resolve({ code, text: Buffer.concat(chunks).toString('utf8') }))
  })
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, busyMs)
  return ended
}

const script = body => {
  const file = path.join(tmpDir('asn-exit-flush-'), 'run.mjs')
  fs.writeFileSync(file, `import { exitFlushed } from ${JSON.stringify(pathToFileURL(ROOT_LIB).href)}\n${body}\n`)
  return file
}

test('#7005 收的那邊忙著沒讀：一行一行印很多，和一次印很大一筆，結束前都要寫完，結束碼照給的', async () => {
  for (const [from, print] of [['stdout', 'log'], ['stderr', 'error']]) {
    const many = await runWithBusyReader([script(`for (let i = 1; i <= 5000; i++) console.${print}('第 ' + i + ' 行')\nawait exitFlushed(3)`)], { busyMs: 800, from })
    assert.equal(many.code, 3)
    assert.deepEqual(many.text.trimEnd().split('\n'), Array.from({ length: 5000 }, (_, i) => `第 ${i + 1} 行`), `${from} 少了行`)
    const big = await runWithBusyReader([script(`console.${print}('x'.repeat(3_000_000) + '尾')\nawait exitFlushed(1)`)], { busyMs: 800, from })
    assert.equal(big.code, 1)
    assert.equal(big.text, `${'x'.repeat(3_000_000)}尾\n`)
  }
})

test('#7005 收的那邊先關掉：照給的結束碼結束，不丟例外、不卡住', async () => {
  const child = spawn(process.execPath, [script('for (let i = 0; i < 5000; i++) console.log("一行")\nawait new Promise(r => setTimeout(r, 200))\nawait exitFlushed(4)')], { stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.destroy()
  let err = ''
  child.stderr.on('data', d => { err += d })
  const code = await new Promise(resolve => child.on('close', resolve))
  assert.equal(code, 4, err)
})

test('#7005 截圖清單：收的那邊忙的時候，情境一個都不能少', async () => {
  const { SCENARIOS } = await import('../smoke/smoke-lib.mjs')
  const { shotScenarios } = await import('../smoke/shots/ui-shots-lib.mjs')
  const want = shotScenarios(SCENARIOS, []).map(s => s.name)
  assert.ok(want.length > 400, `情境只剩 ${want.length} 個，這支測不到截斷`)
  const r = await runWithBusyReader([path.join(repo, 'app/test/smoke/shots/ui-shots.mjs'), '--list'], { busyMs: 4000 })
  assert.equal(r.code, 0)
  assert.deepEqual(r.text.split('\n').filter(l => l.includes('\t')).map(l => l.split('\t')[0]), want)
  assert.match(r.text, new RegExp(`共 ${want.length} 個情境`))
})

test('#7005 會印長清單的腳本：印完不直接結束程式', () => {
  const shots = fs.readdirSync(path.join(repo, 'app/test/smoke/shots')).filter(f => f.endsWith('.mjs')).map(f => `app/test/smoke/shots/${f}`)
  const files = [...shots, 'app/test/smoke/smoke-ui.mjs', 'app/test/smoke/smoke-shard-gate.mjs', 'ci/pr-checklist.mjs', 'ci/premerge-check.mjs', 'ci/recur-report.mjs', 'ci/run-root-tests.mjs']
  const shortNote = l => /console\.(log|error)\(.*\); process\.exit\(\d\) \}$/.test(l.trim()) && !l.includes('.join(')
  const bad = files.flatMap(f => fs.readFileSync(path.join(repo, f), 'utf8').split(/\r?\n/)
    .flatMap((l, i) => (l.includes('process.exit(') && !shortNote(l) ? [`${f}:${i + 1} ${l.trim()}`] : [])))
  assert.deepEqual(bad, [], '改用 build/lib/root.mjs 的 exitFlushed，或設 process.exitCode 讓它自然結束')
})
