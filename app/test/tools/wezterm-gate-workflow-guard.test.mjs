import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { loadWorkflow, stepsOf } from '../helpers/workflow-model.mjs'
import { BASH, JQ, runScopeStep, runGateStep, needsJson } from '../helpers/workflow-pr-gate.mjs'
import { extractMergeSha, pathsMatch } from '../../../ci/premerge-check.mjs'
import { PR_PATHS_WITHOUT_PUSH } from '../../../ci/scope.mjs'

const FILE = '.github/workflows/wezterm-build.yml'
const root = new URL('../../../', import.meta.url)
const text = () => fs.readFileSync(new URL(FILE, root), 'utf8')
const wez = () => loadWorkflow(text(), FILE).wf
const runScope = (event, files, fail = false, checkedOut = true) => runScopeStep(wez().jobs.scope, event, files, fail, checkedOut)
const runGate = needs => runGateStep(wez().jobs['wezterm-gate'], needs)
const skipWithoutBash = { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }
const HEAVY = ['cycle-test', 'cycle-test-windows', 'build-linux', 'build-windows']
const DISPATCH_ONLY = ['publish', 'append-aarch64']

test('#3893 wezterm-gate 等齊每個會在 PR 跑的 job、一定在 PR 跑，只讀結果不碰 PR 的內容；重活都等 scope', () => {
  const { doc, jobs } = wez()
  assert.equal(doc.on.pull_request, null, 'pull_request 底下不准再寫條件，每張 PR 都要觸發，閘才會回報')
  const gate = jobs['wezterm-gate']
  assert.ok(gate, '沒有 wezterm-gate')
  const prJobs = Object.keys(jobs).filter(j => j !== 'wezterm-gate' && !DISPATCH_ONLY.includes(j))
  assert.deepEqual(prJobs, ['scope', ...HEAVY, 'publish-dryrun'])
  assert.deepEqual([...gate.needs].sort(), [...prJobs].sort(), '閘的 needs 要剛好是每個會在 PR 跑的 job')
  assert.equal(gate.if, "${{ always() && github.event_name == 'pull_request' }}")
  assert.deepEqual(gate.permissions, { contents: 'read' })
  const steps = stepsOf(gate)
  assert.equal(steps.length, 1)
  assert.ok(!steps.some(s => s.uses), '閘不准 checkout 或用任何 action')
  assert.equal(steps[0].env.NEEDS, '${{ toJSON(needs) }}')
  for (const j of HEAVY) {
    assert.deepEqual([].concat(jobs[j].needs), ['scope'], j)
    assert.equal(jobs[j].if, "${{ needs.scope.outputs.core == 'true' }}", j)
  }
  assert.deepEqual(jobs.scope.permissions, { contents: 'read', 'pull-requests': 'read' })
  assert.equal(jobs.scope.name, '判斷終端機要不要重建', '控制台靠這個名稱顯示中文')
})

test('#3893 wezterm 的 scope：照 scope.mjs 登記的路徑判斷要不要重建；手動觸發、取不到檔名、gh 失敗、沒取出判斷程式都當要跑', skipWithoutBash, () => {
  const cases = [
    ['手動觸發一律要跑', 'workflow_dispatch', ['docs/a.md'], 'true'],
    ['只改文件', 'pull_request', ['docs/開發紀律.md'], 'false'],
    ['只改 app', 'pull_request', ['app/ui/x.mjs', 'app/src-tauri/src/x.rs'], 'false'],
    ['改修補檔', 'pull_request', ['patches/wezterm/0001-a.patch'], 'true'],
    ['改自建腳本', 'pull_request', ['build/wezterm/wezterm-build-linux.sh'], 'true'],
    ['改這支 workflow', 'pull_request', [FILE], 'true'],
    ['沒有檔名', 'pull_request', [], 'true'],
  ]
  for (const [label, event, files, core] of cases) assert.equal(runScope(event, files).got.core, core, label)
  assert.equal(runScope('pull_request', ['docs/a.md'], true).got.core, 'true', 'gh 失敗')
  assert.equal(runScope('pull_request', ['docs/a.md'], false, false).got.core, 'true', '沒取出判斷程式')
  assert.equal(extractMergeSha(runScope('pull_request', ['docs/a.md']).log, 1), 'c'.repeat(40))
})

test('#3893 這支用到的自建腳本與修補檔，改了都會讓 PR 重建', () => {
  const paths = PR_PATHS_WITHOUT_PUSH['wezterm-build.yml']
  const used = [...new Set(text().match(/build\/wezterm\/[\w.-]+/g))]
  const patches = fs.readdirSync(new URL('patches/wezterm/', root)).map(f => `patches/wezterm/${f}`)
  assert.ok(used.length >= 5 && patches.length >= 3, `讀不到腳本或修補檔：${used.length}、${patches.length}`)
  for (const f of [...used, ...patches, FILE]) assert.ok(pathsMatch(paths, f), `${f} 改了不會重建`)
})

const GATE_TABLE = [
  ['純文件 PR：scope 成功、其餘全略過', { scope: 'success', 'cycle-test': 'skipped', 'build-linux': 'skipped', 'publish-dryrun': 'skipped' }, 0],
  ['有跑的都成功', { scope: 'success', 'cycle-test': 'success', 'build-linux': 'success', 'publish-dryrun': 'success' }, 0],
  ['建置失敗、演練跟著略過', { scope: 'success', 'build-windows': 'failure', 'publish-dryrun': 'skipped' }, 1, /build-windows：failure/],
  ['有一項被取消', { scope: 'success', 'cycle-test-windows': 'cancelled' }, 1, /cycle-test-windows：cancelled/],
  ['scope 自己失敗', { scope: 'failure', 'cycle-test': 'skipped' }, 1, /scope：failure/],
  ['沒有 scope 的結果', { 'cycle-test': 'success' }, 1, /scope：沒有結果/],
]
test('#3893 wezterm-gate：成功或略過才算過，失敗、取消、scope 沒成功都紅，讀不到結果也紅（用真的 jq 跑那段 shell）', { skip: BASH && JQ ? false : '找不到 bash 或 jq' }, () => {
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
