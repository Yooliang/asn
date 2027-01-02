import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { edgeScopeOf } from '../../../ci/scope.mjs'
import { loadWorkflow, needsOf, stepsOf } from '../helpers/workflow-model.mjs'
import { importSpecs } from '../helpers/import-specs.mjs'
import { BASH, runScopeStep, runEnvGateStep } from '../helpers/workflow-pr-gate.mjs'

const repo = new URL('../../../', import.meta.url)
const read = f => fs.readFileSync(new URL(f, repo), 'utf8')

const RUN = [
  'supabase/functions/_shared/account.ts',
  'supabase/functions/relay/index.ts',
  'supabase/migrations/20261021030000_account_login.sql',
  'supabase/rollback/20261022050000_cloud_agent_invite_down.sql',
  'shared/test-vectors/model-id.json',
  'shared/backend-config.mjs',
  'app/ui/lib/mobile/mobile-launch.mjs',
  'app/ui/lib/partner/partner-launch-ui.mjs',
  'app/src-tauri/src/bridge/launcher.rs',
  'app/src-tauri/src/util/envc.rs',
  '.github/workflows/asn-backend-tests.yml',
  'ci/scope.mjs',
  'ci/premerge-check.mjs',
  'build/lib/root.mjs',
  'unknown-top/x.mjs',
  'app/unknown/x.bin',
  'supabase/unknown/x.sql',
  '.gitattributes',
]

const SKIP = [
  'docs/開發紀律.md',
  'README.md',
  'app/ui/pages/list/list.html',
  'app/ui/themes/base/base.css',
  'app/test/tools/ci-scope-3398.test.mjs',
  'app/src-tauri/src/bridge/core.rs',
  'app/src-tauri/Cargo.toml',
  'app/package.json',
  'app/package-lock.json',
  'site_official/public/index.html',
  'site_console/public/index.html',
  'site_demo/check.mjs',
  'release/prep.mjs',
  'build/lib/vendor-files.mjs',
  'plugins/muse/test/x.py',
  'service/a.sh',
  'ci/run-tests.mjs',
  '.github/workflows/asn-node-tests.yml',
  '.github/actions/asn-node-setup/action.yml',
  'supabase/test/skill_doc.test.mjs',
  'supabase/tools/a.mjs',
  'supabase/config.toml',
]

test('#3437 後端函式範圍表：命中就跑、查證過用不到才略過、表外與空清單預設跑', () => {
  for (const f of RUN) assert.equal(edgeScopeOf([f]).edge, true, f)
  for (const f of SKIP) assert.equal(edgeScopeOf([f]).edge, false, f)
  assert.equal(edgeScopeOf([]).edge, true, '空清單預設跑')
  assert.equal(edgeScopeOf(['', ' ']).edge, true, '只有空白預設跑')
  assert.equal(edgeScopeOf(SKIP).edge, false, '整批都是略過名單才不跑')
  assert.deepEqual(edgeScopeOf(['docs/a.md', 'supabase/functions/_shared/account.ts']).hits, ['supabase/functions/_shared/account.ts'])
  const cli = input => spawnSync(process.execPath, ['ci/scope.mjs', '--edge'], { cwd: repo, input, encoding: 'utf8' })
  assert.equal(cli('docs/a.md\n').stdout, 'edge=false\n')
  assert.equal(cli('docs/a.md\nsupabase/migrations/1.sql\n').stdout, 'edge=true\n')
  assert.equal(cli('').stdout, 'edge=true\n')
})

const functionFiles = () => {
  const out = []
  const walk = d => { for (const e of fs.readdirSync(new URL(d, repo), { withFileTypes: true })) { const p = `${d}${e.name}`; if (e.isDirectory()) walk(`${p}/`); else if (e.name.endsWith('.ts')) out.push(p) } }
  walk('supabase/functions/')
  return out
}

test('#3437 後端函式匯入推導：從入口沿相對匯入走，走到 functions 外的每一支都判跑', () => {
  const entries = functionFiles()
  assert.ok(entries.length > 100, `入口太少，掃描失效：${entries.length}`)
  const seen = new Set(entries)
  const queue = [...entries]
  while (queue.length) {
    const f = queue.pop()
    for (const spec of importSpecs(read(f)).filter(s => s.startsWith('.'))) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(f), spec))
      if (!seen.has(target)) { seen.add(target); queue.push(target) }
    }
  }
  const outside = [...seen].filter(f => !f.startsWith('supabase/functions/'))
  assert.ok(outside.length >= 5, `跨界匯入掃不到，掃描失效：${outside.length}`)
  for (const f of outside) {
    assert.ok(fs.existsSync(new URL(f, repo)), `${f}：檔案不存在`)
    assert.equal(edgeScopeOf([f]).edge, true, `${f}：被後端函式匯入，卻判略過`)
  }
})

test('#3437 後端函式讀檔推導：new URL 字面與根目錄相對讀檔，目標在 functions 外都判跑', () => {
  const targets = new Set()
  for (const f of functionFiles()) {
    const src = read(f)
    for (const m of src.matchAll(/new URL\(\s*(['"`])(\.[^'"`]*)\1\s*,\s*import\.meta\.url\s*\)/g)) {
      const rel = m[2].split('${')[0]
      targets.add(path.posix.normalize(path.posix.join(path.posix.dirname(f), rel)))
    }
    for (const m of src.matchAll(/\bread\(\s*"((?:app|shared|supabase)\/[^"]+)"\s*\)/g)) targets.add(m[1])
  }
  for (const want of ['supabase/migrations/', 'shared/test-vectors/model-id.json', 'app/src-tauri/src/bridge/launcher.rs', 'app/src-tauri/src/util/envc.rs']) {
    assert.ok(targets.has(want), `讀檔目標解析失效：沒解析到 ${want}`)
  }
  for (const t of targets) {
    if (t.startsWith('supabase/functions/')) continue
    const sample = t.endsWith('/') ? `${t}x` : t
    assert.equal(edgeScopeOf([sample]).edge, true, `${t}：後端函式讀它，卻判略過`)
  }
})

test('#3437 後端 workflow：scope 用 ci/scope.mjs 判斷、必過名稱由彙總工作守、其餘兩支照舊全跑', () => {
  const raw = read('.github/workflows/asn-backend-tests.yml')
  const { wf, error } = loadWorkflow(raw, 'asn-backend-tests.yml')
  assert.equal(error, undefined)
  const jobs = wf.jobs
  assert.deepEqual(Object.keys(jobs).sort(), ['cloud-skill-doc', 'edge-functions-gate', 'edge-functions-run', 'owner-names-guard', 'scope'])
  const scopeSteps = stepsOf(jobs.scope)
  const co = scopeSteps.find(st => /^actions\/checkout@/.test(st.uses ?? ''))
  assert.ok(co, 'scope 要先取出 ci/scope.mjs')
  assert.equal(String(co.with['persist-credentials']), 'false')
  assert.equal(String(co['continue-on-error']), 'true', '取不出來時要保守全跑，不是整個 scope 紅')
  assert.deepEqual(co.with['sparse-checkout'].trim().split('\n').map(l => l.trim()), ['ci', 'build/lib'])
  const run = scopeSteps.find(st => st.id === 's').run
  assert.match(run, /env -u GH_TOKEN node ci\/scope\.mjs --edge/)
  assert.match(run, /previous_filename/, '改名前的舊路徑也要算')
  assert.match(run, /edge=true/, '預設全跑')
  assert.doesNotMatch(run, /supabase\/functions/, '範圍不在 workflow 裡另寫一份')
  assert.deepEqual(needsOf(jobs['edge-functions-run']), ['scope'])
  assert.equal(jobs['edge-functions-run'].if, "${{ needs.scope.outputs.edge == 'true' }}")
  const gate = jobs['edge-functions-gate']
  assert.equal(gate.name, 'edge-functions', '必過檢查名稱不變')
  assert.deepEqual(needsOf(gate).sort(), ['edge-functions-run', 'scope'])
  assert.equal(gate.if, 'always()')
  const gateRun = stepsOf(gate).map(st => st.run ?? '').join('\n')
  const gateEnv = stepsOf(gate).find(st => st.env)?.env ?? {}
  assert.equal(gateEnv.SCOPE, '${{ needs.scope.result }}')
  assert.equal(gateEnv.EDGE, '${{ needs.scope.outputs.edge }}')
  assert.equal(gateEnv.CHECK, '${{ needs.edge-functions-run.result }}')
  assert.match(gateRun, /"skipped"/, '該略過卻跑了要紅')
  for (const j of ['cloud-skill-doc', 'owner-names-guard']) {
    assert.equal(jobs[j].if, undefined, `${j} 照舊每張跑`)
    assert.deepEqual(needsOf(jobs[j]), [], `${j} 不等 scope`)
  }
  assert.equal([...raw.matchAll(/^\s+name: edge-functions$/gm)].length, 1, '必過檢查名稱只能有一個工作')
  assert.doesNotMatch(raw, /uses:\s*\.\//, '這支 workflow 不用本機 action，.github/actions 才可以判略過；要用先把範圍表補上')
})

const backendJobs = () => loadWorkflow(read('.github/workflows/asn-backend-tests.yml'), 'asn-backend-tests.yml').wf.jobs
const skipWithoutBash = { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }

test('#3437 後端 scope 那段 shell 真的跑：推 main、抓不到檔名、判斷輸出不認得都預設跑', skipWithoutBash, () => {
  const scope = backendJobs().scope
  const run = (event, files, fail = false, checkedOut = true, nodeOutput = null) => runScopeStep(scope, event, files, fail, checkedOut, nodeOutput).got.edge
  assert.equal(run('push', ['docs/a.md']), 'true', '推 main 一律跑')
  assert.equal(run('workflow_dispatch', ['docs/a.md']), 'true', '手動觸發一律跑')
  assert.equal(run('pull_request', ['docs/a.md']), 'false', '只改文件略過')
  assert.equal(run('pull_request', ['supabase/functions/_shared/account.ts']), 'true', '動到後端函式要跑')
  assert.equal(run('pull_request', []), 'true', '沒有檔名預設跑')
  assert.equal(run('pull_request', ['docs/a.md'], true), 'true', 'gh 失敗預設跑')
  assert.equal(run('pull_request', ['docs/a.md'], false, false), 'true', '沒取出判斷程式預設跑')
  assert.equal(run('pull_request', ['docs/a.md'], false, true, '看不懂的輸出'), 'true', '判斷輸出不認得預設跑')
  assert.equal(run('pull_request', ['docs/a.md'], false, true, 'edge=false\nedge=true'), 'true', '判斷輸出多一行不認得預設跑')
})

test('#3437 後端彙總那段 shell 真的跑：該跑沒成功、該略過卻跑了、scope 失敗、輸出不認得都紅', skipWithoutBash, () => {
  const gate = backendJobs()['edge-functions-gate']
  const cases = [
    ['該跑且成功', 'success', 'true', 'success', 0],
    ['該跑但失敗', 'success', 'true', 'failure', 1],
    ['該跑但取消', 'success', 'true', 'cancelled', 1],
    ['該跑卻略過', 'success', 'true', 'skipped', 1],
    ['該略過且略過', 'success', 'false', 'skipped', 0],
    ['該略過卻跑了', 'success', 'false', 'success', 1],
    ['該略過卻失敗', 'success', 'false', 'failure', 1],
    ['判斷範圍的工作失敗', 'failure', 'true', 'skipped', 1],
    ['判斷範圍的工作取消', 'cancelled', 'false', 'skipped', 1],
    ['判斷輸出不認得', 'success', '看不懂', 'skipped', 1],
    ['判斷輸出是空的', 'success', '', 'skipped', 1],
  ]
  for (const [label, SCOPE, EDGE, CHECK, code] of cases) {
    assert.equal(runEnvGateStep(gate, { SCOPE, EDGE, CHECK }).code, code, label)
  }
})
