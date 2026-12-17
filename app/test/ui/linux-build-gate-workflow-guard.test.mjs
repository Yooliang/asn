import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { loadWorkflow, stepsOf } from '../helpers/workflow-model.mjs'

test('#3893 linux-build-gate 等齊每個會在 PR 跑的 job、一定在 PR 跑，只讀結果不碰 PR 的內容', () => {
  const { jobs } = loadWorkflow(fs.readFileSync(new URL('../../../.github/workflows/asn-linux-build.yml', import.meta.url), 'utf8'), 'asn-linux-build.yml').wf
  const gate = jobs['linux-build-gate']
  assert.ok(gate, '沒有 linux-build-gate')
  const prJobs = Object.keys(jobs).filter(j => j !== 'linux-build-gate' && jobs[j].if !== "${{ github.event_name != 'pull_request' }}")
  assert.ok(prJobs.length >= 10 && !prJobs.includes('build'), `會在 PR 跑的 job 判斷失效：${prJobs}`)
  assert.deepEqual([...gate.needs].sort(), prJobs.sort(), '閘的 needs 要剛好是每個會在 PR 跑的 job')
  assert.equal(gate.if, "${{ always() && github.event_name == 'pull_request' }}")
  assert.deepEqual(gate.permissions, { contents: 'read' })
  const steps = stepsOf(gate)
  assert.equal(steps.length, 1)
  assert.ok(!steps.some(s => s.uses), '閘不准 checkout 或用任何 action')
  assert.equal(steps[0].env.NEEDS, '${{ toJSON(needs) }}')
})
