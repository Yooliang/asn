import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { loadWorkflow, stepsOf } from '../helpers/workflow-model.mjs'

const FILE = new URL('../../../.github/workflows/asn-linux-build.yml', import.meta.url)
const RUST = ['npm run test:rust', 'keystore::linux -- --ignored']
const MAIN = { event_name: 'push', head_ref: '' }
const MANUAL = { event_name: 'workflow_dispatch', head_ref: '' }
const PACK = { event_name: 'pull_request', head_ref: 'pack/auto-20261212-204729' }
const SINGLE = { event_name: 'pull_request', head_ref: 'fix/pack/something' }

const runs = (step, github) => {
  if (step.if === undefined) return true
  const cond = String(step.if).match(/^\$\{\{ (.+) \}\}$/)?.[1]
  assert.ok(cond, `條件寫法看不懂：${step.if}`)
  return Boolean(new Function('github', 'startsWith', `return (${cond})`)(github, (s, p) => s.startsWith(p)))
}

const problems = src => {
  const steps = stepsOf(loadWorkflow(src).wf.jobs['rust-test'])
  const out = []
  for (const cmd of RUST) {
    const step = steps.find(s => String(s.run ?? '').includes(cmd))
    if (!step) { out.push(`少了 ${cmd}`); continue }
    if (!runs(step, MAIN) || !runs(step, MANUAL)) out.push(`主線沒有跑 ${cmd}`)
    if (!runs(step, PACK)) out.push(`合併包沒有跑 ${cmd}`)
    if (runs(step, SINGLE)) out.push(`單張 PR 不用跑 ${cmd}`)
  }
  return out
}

const read = () => fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n')
const PACK_PART = "startsWith(github.head_ref, 'pack/')"

test('#2834 合併包與主線都跑 Rust 單元測試和金鑰庫整合測試，單張 PR 只編譯', () => {
  assert.deepEqual(problems(read()), [])
})

test('#2834 守門本身會紅：退回只在主線跑、換分支名、主線不跑、每張 PR 都跑', () => {
  const src = read()
  const conds = src.split('\n').filter(l => l.trim().startsWith('if:') && l.includes(PACK_PART)).map(l => l.trim())
  assert.equal(conds.length, 2, '找不到兩個步驟的條件，壞例子無從替換')
  assert.equal(conds[0], conds[1])
  const bad = to => problems(src.replaceAll(conds[0], () => to))
  assert.deepEqual(bad(conds[0].replace(` || ${PACK_PART}`, '')), RUST.map(c => `合併包沒有跑 ${c}`))
  assert.deepEqual(bad(conds[0].replace('pack/', 'x/')), RUST.map(c => `合併包沒有跑 ${c}`))
  assert.deepEqual(bad(`if: \${{ ${PACK_PART} }}`), RUST.map(c => `主線沒有跑 ${c}`))
  assert.deepEqual(bad('if: ${{ true }}'), RUST.map(c => `單張 PR 不用跑 ${c}`))
})
