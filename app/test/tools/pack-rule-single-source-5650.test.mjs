import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { jobsOf, loadWorkflow, stepsOf } from '../helpers/workflow-model.mjs'
import * as rule from '../../../site_console/collector/pack-rule.mjs'
import { isDocOrCi, isTestPath } from '../../../ci/pr-checklist.mjs'
import { isTestCiOrDoc } from '../../../release/deploy_record.mjs'
import { PACKS_PER_RELEASE, packCounts } from '../../../release/release_gate.mjs'

test('#5650 算數的包只有一份規則：自動發版、部署紀錄、PR 檢查表和主控台用的是同一組函式', () => {
  assert.equal(isDocOrCi, rule.isDocOrCi)
  assert.equal(isTestPath, rule.isTestPath)
  assert.equal(isTestCiOrDoc, rule.isTestCiOrDoc)
  assert.equal(packCounts, rule.packCounts)
  assert.equal(PACKS_PER_RELEASE, rule.PACKS_PER_RELEASE)
  assert.equal(rule.PACKS_PER_RELEASE, 5)
})

test('#5650 規則的判斷：只有測試、CI、文件的包不算，多一個正式程式就算', () => {
  assert.equal(rule.packCounts({ files: ['app/test/a.test.mjs', 'docs/x.md', 'ci/y.mjs', '.github/workflows/z.yml'] }), false)
  assert.equal(rule.packCounts({ files: ['docs/x.md', 'app/ui/a.mjs'] }), true)
  assert.equal(rule.packCounts({ files: [] }), false)
})

test('#5650 規則檔改動一定會跑根目錄測試：node-test-run 這個 job 與它的步驟都沒有 if: 條件，而且真的跑 npm test 與根目錄測試', () => {
  const raw = fs.readFileSync(new URL('../../../.github/workflows/asn-node-tests.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const job = jobsOf(raw)['node-test-run']
  assert.ok(job, 'workflow 要有 node-test-run 這個 job')
  assert.equal(job.if, undefined, 'node-test-run 不准有 if:，否則改規則檔時可能不跑根目錄測試')
  assert.equal(job.needs, undefined, 'node-test-run 不准有 needs，前面的 job 沒跑它就跟著不跑')
  assert.equal(job['continue-on-error'], undefined, 'node-test-run 不准 continue-on-error，紅了要算數')
  const { wf } = loadWorkflow(raw)
  const triggers = Object.entries(wf.on ?? {}).filter(([k]) => ['pull_request', 'push'].includes(k))
  assert.ok(triggers.length > 0, 'workflow 要有 pull_request 或 push 觸發')
  for (const [k, v] of triggers) for (const key of ['paths', 'paths-ignore', 'branches-ignore']) assert.equal(v?.[key], undefined, `on.${k}.${key} 不准有，否則改到規則檔時整支 workflow 可能不跑`)
  const steps = stepsOf(job)
  assert.deepEqual(steps.filter(st => st.if !== undefined).map(st => st.name ?? st.run), [], 'node-test-run 的步驟不准有 if:')
  assert.deepEqual(steps.filter(st => st['continue-on-error'] !== undefined).map(st => st.name ?? st.run), [], 'node-test-run 的步驟不准 continue-on-error')
  const runs = steps.map(st => String(st.run ?? ''))
  assert.ok(runs.some(r => /\bnpm test\b/.test(r)), '要跑 npm test')
  assert.ok(runs.some(r => r.includes('ci/run-root-tests.mjs')), '要跑 ci/run-root-tests.mjs')
})
