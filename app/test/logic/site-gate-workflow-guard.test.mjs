import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { loadWorkflow, stepsOf } from '../helpers/workflow-model.mjs'
import { BASH, JQ, runScopeStep, runGateStep, needsJson } from '../helpers/workflow-pr-gate.mjs'
import { extractMergeSha, pathsMatch } from '../../../ci/premerge-check.mjs'

const FILE = '.github/workflows/site-deploy.yml'
const site = () => loadWorkflow(fs.readFileSync(new URL(`../../../${FILE}`, import.meta.url), 'utf8'), FILE).wf
const runScope = (event, files, fail = false, checkedOut = true) => runScopeStep(site().jobs.scope, event, files, fail, checkedOut)
const runGate = needs => runGateStep(site().jobs['site-gate'], needs)
const skipWithoutBash = { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }

test('#3893 site-gate 等齊每個會在 PR 跑的 job、一定在 PR 跑，只讀結果不碰 PR 的內容', () => {
  const { jobs } = site()
  const gate = jobs['site-gate']
  assert.ok(gate, '沒有 site-gate')
  const prJobs = Object.keys(jobs).filter(j => j !== 'site-gate' && j !== 'site-deploy')
  assert.deepEqual(prJobs, ['scope', 'site-dryrun'])
  assert.deepEqual([...gate.needs].sort(), prJobs, '閘的 needs 要剛好是每個會在 PR 跑的 job')
  assert.equal(gate.if, "${{ always() && github.event_name == 'pull_request' }}")
  assert.deepEqual(gate.permissions, { contents: 'read' })
  const steps = stepsOf(gate)
  assert.equal(steps.length, 1)
  assert.ok(!steps.some(s => s.uses), '閘不准 checkout 或用任何 action')
  assert.equal(steps[0].env.NEEDS, '${{ toJSON(needs) }}')
  assert.deepEqual([].concat(jobs['site-dryrun'].needs), ['scope'])
  assert.equal(jobs['site-dryrun'].if, "${{ needs.scope.outputs.core == 'true' }}")
})

const CASES = [
  ['推主線一律在範圍', 'push', ['docs/a.md'], 'true'],
  ['只改文件：不演練', 'pull_request', ['docs/開發紀律.md'], 'false'],
  ['只改 app：不演練', 'pull_request', ['app/ui/x.mjs', 'app/src-tauri/src/x.rs'], 'false'],
  ['改官網', 'pull_request', ['site_official/public/index.html'], 'true'],
  ['改後台網址設定的原始檔', 'pull_request', ['shared/backend-config.mjs'], 'true'],
  ['改部署前檢查', 'pull_request', ['release/site_predeploy.mjs'], 'true'],
  ['改這支 workflow', 'pull_request', [FILE], 'true'],
  ['文件加官網', 'pull_request', ['docs/a.md', 'site_official/firebase.json'], 'true'],
  ['沒有檔名', 'pull_request', [], 'true'],
]
test('#3893 site-deploy 的 scope：照推主線的路徑判斷要不要演練；取不到檔名、gh 失敗、沒取出判斷程式都當在範圍', skipWithoutBash, () => {
  for (const [label, event, files, core] of CASES) assert.equal(runScope(event, files).got.core, core, label)
  assert.equal(runScope('pull_request', ['docs/a.md'], true).got.core, 'true', 'gh 失敗')
  assert.equal(runScope('pull_request', ['docs/a.md'], false, false).got.core, 'true', '沒取出判斷程式')
  const pushPaths = site().doc.on.push.paths
  for (const f of [...CASES.flatMap(c => c[2]), ...pushPaths.map(p => p.replace('**', 'x/y.txt'))]) {
    assert.equal(runScope('pull_request', [f]).got.core, String(pathsMatch(pushPaths, f)), `${f}：推主線跑不跑，PR 的演練要一樣`)
  }
})

test('#3893 site-deploy 的 scope 在 PR 印出這輪測的合併提交，合併前檢查讀得到；推主線不印', skipWithoutBash, () => {
  assert.equal(extractMergeSha(runScope('pull_request', ['docs/a.md']).log, 1), 'c'.repeat(40))
  assert.equal(extractMergeSha(runScope('push', ['docs/a.md']).log, 1), null)
})

const GATE_TABLE = [
  ['純文件 PR：scope 成功、演練略過', { scope: 'success', 'site-dryrun': 'skipped' }, 0],
  ['演練成功', { scope: 'success', 'site-dryrun': 'success' }, 0],
  ['演練失敗', { scope: 'success', 'site-dryrun': 'failure' }, 1, /site-dryrun：failure/],
  ['演練被取消', { scope: 'success', 'site-dryrun': 'cancelled' }, 1, /site-dryrun：cancelled/],
  ['scope 自己失敗', { scope: 'failure', 'site-dryrun': 'skipped' }, 1, /scope：failure/],
  ['scope 被取消', { scope: 'cancelled', 'site-dryrun': 'skipped' }, 1, /scope：cancelled/],
  ['沒有 scope 的結果', { 'site-dryrun': 'success' }, 1, /scope：沒有結果/],
]
test('#3893 site-gate：成功或略過才算過，失敗、取消、scope 沒成功都紅，讀不到結果也紅（用真的 jq 跑那段 shell）', { skip: BASH && JQ ? false : '找不到 bash 或 jq' }, () => {
  for (const [label, results, code, says] of GATE_TABLE) {
    const r = runGate(needsJson(results))
    assert.equal(r.code, code, label)
    if (says) assert.match(r.text, says, label)
  }
  for (const bad of ['', '不是 json']) {
    const r = runGate(bad)
    assert.equal(r.code, 1, `NEEDS 是「${bad}」`)
    assert.match(r.text, /讀不到前面各項的結果/)
  }
})
