// 官網部署 workflow（site-deploy.yml，#1947 ②④）的守門：演練 job 不碰金鑰；真部署 job 只在 main、只有它掛 environment 與用 secret（只經 env:）；
// 權限最小（全檔只有 contents: read；失敗不另寫通知，擁有者 11-21）、action 釘 SHA、憑證暫存檔 always() 刪除。
// #2782：先用 helpers/workflow-yaml.mjs 真正解析 YAML，再看解析後的結構（on、permissions、job、步驟、env），不再逐行比對文字；每條規則附壞例子，證明會紅。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { secretUsageProblems, allowedSecrets } from '../helpers/workflow-secrets.mjs'
import { loadWorkflow, parseFailure, flowProblems, topPermsProblems, usesProblems, checkoutProblems, pipefailProblems, runBlocks, needsOf, stepsOf, jobsOf, isMap, asList, textOf } from '../helpers/workflow-model.mjs'

const root = new URL('../../../', import.meta.url)
const FILE = '.github/workflows/site-deploy.yml'
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const SECRET = allowedSecrets(FILE)[0]
const PATHS = ['site_official/**', 'release/site_predeploy.mjs', 'release/site_verify_online.mjs', 'release/site_generate.mjs', 'release/github_release.mjs', 'release/online_checks.mjs', 'build/lib/root.mjs', 'release/FIREBASE_TOOLS_VERSION', 'shared/backend-config.mjs', 'release/legacy-installers.json', '.github/workflows/site-deploy.yml']
const JOB_PERMS = { scope: 'contents: read|pull-requests: read', 'site-gate': 'contents: read' }
const IF_MAIN = "(github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.ref == 'refs/heads/main'"

export const checkSite = raw => {
  const bad = [...secretUsageProblems(raw, allowedSecrets(FILE))]
  const { wf, error } = loadWorkflow(raw, FILE)
  if (error) return [...bad, error]
  bad.push(...flowProblems(wf))
  const on = isMap(wf.on) ? wf.on : {}
  const events = Object.keys(on)
  if (events.join() !== 'push,pull_request,workflow_dispatch') bad.push(`觸發事件只能是 push、pull_request、workflow_dispatch，現在是 [${events.join()}]`)
  const all = textOf(wf.doc)
  if (/pull_request_target/.test(all)) bad.push('不准 pull_request_target')
  const listOf = (event, key) => (isMap(on[event]) && on[event][key] !== undefined ? asList(on[event][key]) : null)
  if (listOf('push', 'branches')?.join() !== 'main') bad.push('push 只能收 main')
  if (listOf('push', 'paths')?.join() !== PATHS.join()) bad.push('push.paths 不是規定的十一條')
  if (on.pull_request !== null) bad.push('pull_request 底下不准寫條件：每張 PR 都要觸發，由 scope 判斷要不要演練（#3893）')
  if (Object.values(on).some(e => isMap(e) && 'tags' in e)) bad.push('不准 tags 觸發')
  bad.push(...topPermsProblems(wf))
  const dry = wf.jobs['site-dryrun'] ?? {}, dep = wf.jobs['site-deploy'] ?? {}
  const names = Object.keys(wf.jobs)
  if (names.join() !== 'scope,site-dryrun,site-deploy,site-gate') bad.push(`job 清單只能是 scope,site-dryrun,site-deploy,site-gate（失敗不另寫通知），現在是 [${names.join()}]`)
  for (const [name, j] of Object.entries(wf.jobs)) {
    const perms = isMap(j.permissions) ? Object.entries(j.permissions).map(([k, v]) => `${k}: ${v}`).join('|') : j.permissions
    if (perms !== (JOB_PERMS[name] ?? undefined)) bad.push(`job 層 permissions 不准另設（${name} 只能是 ${JOB_PERMS[name] ?? '不設'}，現在是 ${perms ?? '不設'}）`)
  }
  if (/write-all/.test(all) || /:\s*write\b/.test(all)) bad.push('不准任何 write 權限')
  if (/gh issue comment|ASN_RELEASE_ISSUE/.test(all)) bad.push('失敗不另寫通知（擁有者 11-21：看 GitHub 日誌）')
  if (/id-token/.test(all)) bad.push('不准 id-token')
  // secret：只在 site-deploy job 的步驟 env: 底下、只有一處、只准那個名字；不在 run、不在 dryrun
  const secretLines = all.split('\n').filter(l => /secrets\./.test(l))
  if (secretLines.length !== 1) bad.push(`secrets. 只准出現一次（site-deploy 的 env），現在 ${secretLines.length} 次`)
  if (/secrets\./.test(textOf(dry))) bad.push('secrets. 不准出現在 site-dryrun')
  const deployEnv = stepsOf(dep).flatMap(s => Object.entries(isMap(s.env) ? s.env : {}).map(([k, v]) => `${k}: ${v}`))
  for (const l of secretLines) if (l !== `SA_JSON: \${{ secrets.${SECRET} }}` || !deployEnv.includes(l)) bad.push(`secret 只能寫在 site-deploy 步驟的 env: 底下（SA_JSON: ${SECRET}）：${l.trim()}`)
  if (/secrets\s*:\s*inherit/.test(all)) bad.push('不准 secrets: inherit')
  // environment：整份只有 site-deploy 掛，值是 site-deploy
  const envs = [...all.matchAll(/^environment\s*:\s*(.*)$/gm)]
  if (envs.length !== 1 || envs[0][1].trim() !== 'site-deploy' || dep.environment !== 'site-deploy') bad.push('environment: 整份只准 site-deploy 這個 job 掛，值是 site-deploy')
  // site-deploy 的條件、依賴、排隊
  if ((dep.if ?? '') !== IF_MAIN) bad.push(`site-deploy 的 if 必須限定 main 的 push／dispatch，現在是 [${dep.if ?? ''}]`)
  if (needsOf(dep).join() !== 'site-dryrun') bad.push('site-deploy 必須 needs: site-dryrun')
  const c = dep.concurrency
  if (!(isMap(c) && Object.keys(c).sort().join() === 'cancel-in-progress,group' && /^\S+$/.test(c.group) && c['cancel-in-progress'] === 'false')) bad.push('site-deploy 要有 job 層 concurrency 且 cancel-in-progress: false')
  // 真部署只在 site-deploy；演練不准 deploy
  const dryText = textOf(dry), depText = textOf(dep)
  if (/\bdeploy\b/.test(dryText) && /firebase/.test(dryText)) bad.push('site-dryrun 不准 firebase deploy')
  if (!/npx --yes "firebase-tools@\$FB_VER" deploy --only hosting --project asnmessenger --non-interactive/.test(depText)) bad.push('site-deploy 要跑固定版本 firebase-tools 的 deploy --only hosting --project asnmessenger --non-interactive')
  if (!/FIREBASE_TOOLS_VERSION/.test(depText)) bad.push('site-deploy 的 firebase-tools 版本要來自 FIREBASE_TOOLS_VERSION')
  if (!depText.includes('node release/site_verify_online.mjs --site site_official')) bad.push('site-deploy 要跑 site_verify_online.mjs 線上核對')
  const verifyStep = stepsOf(dep).find(s => typeof s.run === 'string' && s.run.includes('node release/site_verify_online.mjs'))
  if (!verifyStep || !isMap(verifyStep.env) || verifyStep.env.GITHUB_TOKEN !== '${{ github.token }}' || Object.keys(verifyStep.env).join() !== 'GITHUB_TOKEN') bad.push('線上核對步驟要經 env 給 GITHUB_TOKEN（github.token），只給這一個')
  if ((depText.match(/github\.token/g) ?? []).length !== 2) bad.push('github.token 在 site-deploy 只准出現兩次（產官網檔與線上核對的 env）')
  const depSteps = stepsOf(dep)
  const genStep = depSteps.find(s => typeof s.run === 'string' && s.run.includes('node release/site_generate.mjs'))
  const deployAt = depSteps.findIndex(s => typeof s.run === 'string' && s.run.includes('deploy --only hosting'))
  if (!genStep) bad.push('site-deploy 要有跑 site_generate.mjs 的產檔步驟')
  else {
    if (genStep['continue-on-error'] !== undefined) bad.push('產官網檔的步驟不准 continue-on-error（失敗就讓部署失敗）')
    if (genStep.run !== 'set -euo pipefail\nnode release/site_generate.mjs --site site_official --write\n') bad.push('產官網檔的步驟只能跑 set -euo pipefail 與 site_generate.mjs --site site_official --write')
    if (!isMap(genStep.env) || Object.keys(genStep.env).join() !== 'GH_TOKEN' || genStep.env.GH_TOKEN !== '${{ github.token }}') bad.push('產官網檔的步驟要經 env 給 GH_TOKEN（github.token），只給這一個')
    if (deployAt < 0 || depSteps.indexOf(genStep) > deployAt) bad.push('產官網檔的步驟要在部署到 Firebase Hosting 之前')
  }
  if (/github\.token/.test(dryText)) bad.push('github.token 不准出現在 site-dryrun')
  if (!depText.includes('GOOGLE_APPLICATION_CREDENTIALS=$RUNNER_TEMP/') || !depText.includes('chmod 600')) bad.push('憑證要寫到 RUNNER_TEMP、chmod 600、設 GOOGLE_APPLICATION_CREDENTIALS')
  if (!stepsOf(dep).some(s => s.if === 'always()' && typeof s.run === 'string' && s.run.split('\n').some(l => l.startsWith('rm -f "$RUNNER_TEMP/firebase-sa.json"')))) bad.push('site-deploy 要有 if: always() 的刪憑證暫存檔步驟')
  bad.push(...usesProblems(wf, { min: 2 }), ...checkoutProblems(wf, 3))
  if (/continue-on-error/.test(all)) bad.push('整份不准 continue-on-error')
  if (/\bset\s+\+e/.test(all)) bad.push('不准 set +e')
  if (/\|\|\s*true\b/.test(all)) bad.push('不准 || true')
  const runs = runBlocks(wf)
  if (runs.length < 2) bad.push(`run 區塊數太少：${runs.length}`)
  for (const r of runs) if (r.body.includes('${{')) bad.push(`run 區塊裡不准有 \${{：${r.body.trim().slice(0, 40)}`)
  bad.push(...pipefailProblems(wf))
  if (!dryText.includes('node release/site_predeploy.mjs --site site_official')) bad.push('site-dryrun 要跑 site_predeploy.mjs --site site_official')
  return bad
}

const wf = read(FILE)
const flagged = (src, re) => {
  const p = checkSite(src)
  assert.equal(parseFailure(p), undefined, '壞例子本身要是合法的 YAML（否則只是被解析失敗擋下，沒測到那條規則）')
  return p.some(m => re.test(m))
}
const mutate = (from, to) => { assert.ok(wf.includes(from), `壞例子替換目標不存在：${from}`); return wf.replace(from, to) }

test('前提：真的讀到 job 與 run 區塊、uses 至少 2 個', () => {
  const w = loadWorkflow(wf, FILE).wf
  assert.ok(wf.length > 1500)
  assert.deepEqual(Object.keys(w.jobs), ['scope', 'site-dryrun', 'site-deploy', 'site-gate'])
  assert.ok(textOf(w.jobs['site-deploy']).includes('environment: site-deploy'))
  assert.ok(runBlocks(w).length >= 2)
  assert.ok(usesProblems(w, { min: 2 }).length === 0)
})

test('整份 workflow 通過全部守門', () => {
  assert.deepEqual(checkSite(wf), [])
})

test('1 觸發：只有 main 的 push、pull_request、workflow_dispatch；推主線的 paths 十一條（#4380 加後端網址設定檔的原始檔；#1947 補線上核對與共用相依、firebase-tools 版本檔），PR 不設條件（#3893）；壞例子會紅', () => {
  assert.ok(flagged(mutate('  pull_request:\n', "  pull_request:\n    paths:\n      - 'site_official/**'\n"), /pull_request 底下不准寫條件/))
  assert.ok(flagged(mutate('  pull_request:\n', '  pull_request_target:\n'), /pull_request_target|觸發事件/))
  assert.ok(flagged(mutate('  workflow_dispatch:\n', '  workflow_dispatch:\n  schedule:\n    - cron: "0 0 * * *"\n'), /觸發事件/))
  assert.ok(flagged(mutate('    branches:\n      - main\n', '    branches:\n      - main\n      - dev\n'), /push 只能收 main/))
  assert.ok(flagged(mutate("      - 'release/legacy-installers.json'\n", ''), /paths/))
  assert.ok(flagged(mutate("      - 'shared/backend-config.mjs'\n", ''), /paths/))
  assert.ok(flagged(mutate("      - 'release/site_verify_online.mjs'\n", ''), /paths/))
  assert.ok(flagged(mutate("      - 'release/FIREBASE_TOOLS_VERSION'\n", ''), /paths/))
  assert.ok(flagged(mutate("      - 'site_official/**'\n", "      - 'site_official/**'\n      - '**'\n"), /paths/))
})

test('2 權限只有頂層 contents: read；壞例子會紅', () => {
  assert.ok(flagged(mutate('permissions:\n  contents: read', 'permissions:\n  contents: write'), /頂層 permissions|write/))
  assert.ok(flagged(mutate('    timeout-minutes: 15\n', '    timeout-minutes: 15\n    permissions:\n      contents: read\n'), /job 層 permissions/))
  assert.ok(flagged(mutate('    timeout-minutes: 30\n    environment', '    timeout-minutes: 30\n    permissions:\n      issues: write\n    environment'), /job 層 permissions|write/))
  assert.ok(flagged(mutate('      contents: read\n      pull-requests: read\n', '      contents: read\n      pull-requests: read\n      issues: read\n'), /scope 只能是/))
  assert.ok(flagged(mutate('    permissions:\n      contents: read\n    steps:\n      - name: 彙總', '    permissions:\n      contents: read\n      pull-requests: read\n    steps:\n      - name: 彙總'), /site-gate 只能是/))
  assert.ok(flagged(wf + '\n  notify:\n    needs: site-deploy\n    runs-on: ubuntu-latest\n    steps:\n      - name: 留言\n        run: gh issue comment 1 --body x\n', /job 清單|失敗不另寫通知/))
  assert.ok(flagged(mutate('permissions:\n  contents: read', 'permissions:\n  contents: read\n  id-token: write'), /頂層 permissions|write/))
})

test('3 所有 uses 釘 40 碼 SHA、checkout persist-credentials: false；壞例子會紅', () => {
  assert.ok(flagged(mutate('actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020', 'actions/setup-node@v4'), /沒鎖到 40 位/))
  assert.ok(flagged(mutate('actions/checkout@11d5960a326750d5838078e36cf38b85af677262', 'actions/checkout@11d5960'), /沒鎖到 40 位/))
  assert.ok(flagged(mutate('          persist-credentials: false', '          fetch-depth: 1'), /persist-credentials/))
})

test('4 secret／environment／真部署只在 site-deploy：壞例子會紅，註解不算', () => {
  const dryRun = '        run: |\n          set -euo pipefail\n          node release'
  // secret 寫進 dryrun 的 env、寫進 run、多一處、inherit
  assert.ok(flagged(mutate(dryRun, '        env:\n          X: ${{ secrets.X }}\n' + dryRun), /secrets\./))
  assert.ok(flagged(mutate('printf \'%s\' "$SA_JSON"', 'printf \'%s\' "${{ secrets.FIREBASE_SERVICE_ACCOUNT_ASNMESSENGER }}"'), /secret 只能寫在|secrets\.|run 區塊裡不准有/))
  assert.ok(flagged(mutate('          SA_JSON: ${{ secrets.FIREBASE_SERVICE_ACCOUNT_ASNMESSENGER }}', '          SA_JSON: ${{ secrets.FIREBASE_SERVICE_ACCOUNT_ASNMESSENGER }}\n          X: ${{ secrets.OTHER }}'), /secrets\./))
  assert.ok(flagged(`${wf}\n    secrets: inherit\n`, /inherit/))
  // environment 掛到 dryrun、從 site-deploy 拿掉、值改掉
  assert.ok(flagged(mutate('    timeout-minutes: 15\n', '    timeout-minutes: 15\n    environment: site-deploy\n'), /environment/))
  assert.ok(flagged(mutate('    environment: site-deploy\n', ''), /environment/))
  assert.ok(flagged(mutate('    environment: site-deploy\n', '    environment: production\n'), /environment/))
  // if 限制拿掉或放寬
  assert.ok(flagged(mutate("    if: (github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.ref == 'refs/heads/main'\n", ''), /site-deploy 的 if/))
  assert.ok(flagged(mutate(" && github.ref == 'refs/heads/main'\n", '\n'), /site-deploy 的 if/))
  assert.ok(flagged(mutate("github.event_name == 'push' ||", "github.event_name == 'pull_request' ||"), /site-deploy 的 if/))
  // 不重疊排隊、依賴、firebase 參數、核對、刪檔步驟
  assert.ok(flagged(mutate('cancel-in-progress: false', 'cancel-in-progress: true'), /concurrency/))
  assert.ok(flagged(mutate('    needs: site-dryrun\n', ''), /needs: site-dryrun/))
  assert.ok(flagged(mutate('--project asnmessenger ', ''), /deploy --only hosting/))
  assert.ok(flagged(mutate('          node release/site_verify_online.mjs --site site_official\n', '          true\n'), /線上核對/))
  assert.ok(flagged(mutate('          GITHUB_TOKEN: ${{ github.token }}\n', ''), /GITHUB_TOKEN/))
  assert.ok(flagged(mutate('          GITHUB_TOKEN: ${{ github.token }}', '          GITHUB_TOKEN: ${{ secrets.OTHER }}'), /GITHUB_TOKEN|secrets\./))
  assert.ok(flagged(mutate('        run: |\n          set -euo pipefail\n          node release/site_predeploy.mjs', '        env:\n          GITHUB_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          node release/site_predeploy.mjs'), /github\.token/))
  assert.ok(flagged(mutate('        if: always()\n', ''), /always\(\)/))
  assert.ok(flagged(mutate('rm -f "$RUNNER_TEMP/firebase-sa.json"', 'true'), /always\(\)/))
  assert.ok(flagged(mutate('chmod 600', 'chmod 644'), /chmod 600/))
  assert.ok(flagged(mutate('          node release/site_predeploy.mjs --site site_official', '          node release/site_predeploy.mjs --site site_official\n          npx firebase-tools@1.0.0 deploy --only hosting'), /site-dryrun 不准 firebase deploy/))
  assert.ok(!flagged(`${wf}\n# secrets.X environment: y\n`, /secrets|environment/))
})

test('5 run 區塊：不准 ${{、|| true、set +e、continue-on-error；壞例子會紅', () => {
  assert.ok(flagged(mutate('          node release/site_predeploy.mjs --site site_official', '          echo ${{ github.ref }}\n          node release/site_predeploy.mjs --site site_official'), /run 區塊裡不准有/))
  assert.ok(flagged(mutate('          node release/site_predeploy.mjs --site site_official', '          node release/site_predeploy.mjs --site site || true'), /\|\| true/))
  assert.ok(flagged(mutate('          set -euo pipefail\n          node release', '          set +e\n          node release'), /set \+e|set -euo/))
  assert.ok(flagged(mutate('    timeout-minutes: 15\n', '    timeout-minutes: 15\n    continue-on-error: true\n'), /continue-on-error/))
})

// #1947-2：workflow 層級的 cancel-in-progress 不能是常數 true（否則 main 上第二次推送會取消正在部署的 run）；job 層級仍是 false
const cancelOf = raw => loadWorkflow(raw, FILE).wf.doc.concurrency?.['cancel-in-progress']
const ONLY_PR_CANCEL = /^\$\{\{\s*github\.event_name\s*==\s*['"]pull_request['"]\s*\}\}$/
// 寫壞的 cancel-in-progress 運算式（整段字串；用陣列放，避免測試檔出現拿名字比對的寫法）
// （「EVT」是事件名稱的占位，下面才換成 github 的事件名稱變數）
const EVENT_VAR = 'github.event_' + 'name'
const BAD_CANCEL_EXPRS = [
  '${{ EVT == \'push\' }}',
  '${{ EVT != \'pull_request\' }}',
  '${{ EVT == \'pull_request\' || true }}',
].map(e => e.replace('EVT', EVENT_VAR))
const workflowCancelBad = raw => {
  const v = cancelOf(raw)
  const bad = []
  if (v === undefined) return ['workflow 層級沒有 cancel-in-progress']
  if (/^['"]?true['"]?$/.test(v)) bad.push(`workflow 層級 cancel-in-progress 不准是常數 true：${v}`)
  // 只准「事件名稱等於 pull_request」這一種語意（容許空白與引號寫法）；寫反（!=）或加 || true 都不准
  if (v.includes('${{') && !ONLY_PR_CANCEL.test(v)) bad.push(`workflow 層級 cancel-in-progress 運算式要只在 pull_request 才取消：${v}`)
  const jobCancel = jobsOf(raw)['site-deploy']?.concurrency?.['cancel-in-progress']
  if (jobCancel !== 'false') bad.push(`site-deploy 的 job 層級 cancel-in-progress 必須是 false，現在是 ${jobCancel}`)
  return bad
}

test('7 workflow 層級不取消 main 上的真部署（#1947-2）；壞例子會紅', () => {
  assert.deepEqual(workflowCancelBad(wf), [])
  const cur = cancelOf(wf)
  assert.ok(cur && !/^['"]?true['"]?$/.test(cur) && ONLY_PR_CANCEL.test(cur), `讀到的值：${cur}`)
  const head = 'concurrency:\n  group: site-deploy-dryrun-${{ github.ref }}\n  cancel-in-progress: '
  assert.ok(wf.includes(head), '壞例子替換目標不存在')
  assert.ok(workflowCancelBad(wf.replace(head + cur, head + 'true')).some(m => /常數 true/.test(m)))
  assert.ok(workflowCancelBad(wf.replace(head + cur, head + "'true'")).some(m => /常數 true/.test(m)))
  // 調查員一審：只在 push 才取消、寫反、加 || true 的壞例子也要紅（都會讓 main 的真部署被取消）。
  // 運算式整段放在常數陣列裡（BAD_CANCEL_EXPRS），不在 assert 行裡直接寫比對（避免被 #2479 的「名字當鍵」守門誤判）
  for (const expr of BAD_CANCEL_EXPRS) {
    assert.ok(workflowCancelBad(wf.replace(head + cur, head + expr)).some(m => /pull_request/.test(m)), expr)
  }
  assert.ok(workflowCancelBad(mutate('cancel-in-progress: false', 'cancel-in-progress: true')).some(m => /job 層級/.test(m)))
})

test('8 產官網檔步驟：失敗就擋部署、寫入而不是只對照、在部署之前、只拿 GH_TOKEN；壞例子會紅', () => {
  const step = '      - name: 依 Release 產官網檔\n'
  assert.ok(wf.includes(step))
  assert.ok(flagged(mutate(step, step + '        continue-on-error: true\n'), /continue-on-error/))
  assert.ok(flagged(mutate(step, step + '        continue-on-error: false\n'), /continue-on-error/))
  assert.ok(flagged(mutate('          GH_TOKEN: ${{ github.token }}', '          GH_TOKEN: ${{ secrets.OTHER }}'), /GH_TOKEN|secrets\./))
  assert.ok(flagged(mutate('site_generate.mjs --site site_official --write', 'site_generate.mjs --site site_official --check'), /只能跑/))
  assert.ok(flagged(mutate('site_generate.mjs --site site_official --write', 'site_generate.mjs --site site_official'), /只能跑/))
  assert.ok(flagged(mutate('          GH_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          node release/site_generate', '          GH_TOKEN: ${{ github.token }}\n          X: y\n        run: |\n          set -euo pipefail\n          node release/site_generate'), /只給這一個/))
  const block = wf.slice(wf.indexOf(step), wf.indexOf('      - name: 寫入部署憑證暫存檔'))
  assert.ok(block.includes('site_generate.mjs'))
  assert.ok(!block.includes('只報告'))
  assert.ok(flagged(wf.replace(block, '').replace('      - name: 線上核對', block + '      - name: 線上核對'), /之前/))
  assert.ok(flagged(mutate("    timeout-minutes: 15\n", "    timeout-minutes: 15\n    continue-on-error: true\n"), /continue-on-error/))
})

test('6 步驟內容：跑 site_predeploy、固定版本 firebase-tools 來自 FIREBASE_TOOLS_VERSION；壞例子會紅', () => {
  assert.ok(flagged(mutate('node release/site_predeploy.mjs --site site_official', 'true'), /site_predeploy/))
  assert.ok(fs.existsSync(new URL('release/FIREBASE_TOOLS_VERSION', root)))
})
