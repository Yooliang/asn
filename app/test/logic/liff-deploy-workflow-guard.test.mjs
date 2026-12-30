import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { secretUsageProblems, allowedSecrets } from '../helpers/workflow-secrets.mjs'
import { loadWorkflow, parseFailure, flowProblems, topPermsProblems, usesProblems, checkoutProblems, pipefailProblems, runProblems, runBlocks, needsOf, stepsOf, isMap, asList, textOf, envNameOf } from '../helpers/workflow-model.mjs'
import { BASH, JQ, posix, runScopeStep, runGateStep, needsJson } from '../helpers/workflow-pr-gate.mjs'
import { DEPLOYED_FILE } from '../../../ci/demo_deploy.mjs'
import { LIFF_PROJECT, LIFF_SITE } from '../../../site_liff/deploy.mjs'
import { MAIN_IF_RAN, MAIN_LINE_IF_RAN, MAIN_LINE_MUST_PASS, MAIN_MUST_PASS } from '../../../release/tag_check.mjs'

const root = new URL('../../../', import.meta.url)
const FILE = '.github/workflows/liff-deploy.yml'
const RELEASE_FILE = '.github/workflows/asn-release.yml'
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const SECRET = allowedSecrets(FILE)[0]
const RELEASE_NAME = loadWorkflow(read(RELEASE_FILE), RELEASE_FILE).wf.doc.name
const RUN = 'github.event.workflow_run'
const REF = `\${{ ${RUN}.head_sha || github.sha }}`
const LIFF_ID_VAR = '${{ vars.ASN_LIFF_ID }}'
const IF_DRY = "${{ needs.scope.outputs.core == 'true' }}"
const IF_DEPLOY = `\${{ vars.ASN_LIFF_DEPLOY == 'on' && ((github.event_name == 'workflow_run' && ${RUN}.conclusion == 'success' && ${RUN}.event == 'push' && ${RUN}.path == '${RELEASE_FILE}' && ${RUN}.head_repository.full_name == github.repository) || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main')) }}`
const IF_NOTIFY = "${{ always() && github.event_name != 'pull_request' && vars.ASN_LIFF_DEPLOY == 'on' && (github.event_name == 'workflow_run' || github.ref == 'refs/heads/main') && (contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled')) }}"
const IF_GATE = "${{ always() && github.event_name == 'pull_request' }}"
const NOTICE = 'text="【LINE 入口部署失敗】${FLOW}，提交 ${SHA:0:8}。${RUN_URL}"'
const DEPLOY_CMD = `npx --yes "firebase-tools@$FB_VER" deploy --only hosting:${LIFF_SITE} --project ${LIFF_PROJECT} --non-interactive`
const JOBS = ['scope', 'liff-dryrun', 'liff-deploy', 'notify', 'liff-gate']
const JOB_PERMS = { scope: 'contents: read|pull-requests: read', notify: 'issues: write', 'liff-gate': 'contents: read' }
const DEPLOY_STEPS = ['checkout', 'setup-node', '安裝依賴', '產生 ui/vendor', '建 LINE 入口並記下這次的提交', '部署前檢查（建好、帶 LIFF ID、記對提交才放行）', '寫入部署憑證暫存檔', '部署到 Firebase Hosting', '線上核對', '刪除憑證暫存檔']
const DRY_STEPS = ['checkout', '開跑前檢查機器工具', 'setup-node', '部署前檢查（演練）', 'firebase-tools 抓得到、能執行']
const stepKey = s => s.name ?? (/^actions\/checkout@/.test(s.uses ?? '') ? 'checkout' : /^actions\/setup-node@/.test(s.uses ?? '') ? 'setup-node' : String(s.uses ?? s.id))
const lines = s => String(s ?? '').split('\n').map(l => l.trim())

export const checkLiff = raw => {
  const bad = [...secretUsageProblems(raw, allowedSecrets(FILE))]
  const { wf, error } = loadWorkflow(raw, FILE)
  if (error) return [...bad, error]
  bad.push(...flowProblems(wf), ...topPermsProblems(wf))
  if (wf.doc.name !== 'liff-deploy') bad.push(`流程名稱只能是 liff-deploy，現在是 ${wf.doc.name ?? '（沒寫）'}：發版閘認名字，叫 site-deploy 會讓 LINE 入口部署失敗擋住發版`)
  const all = textOf(wf.doc)
  const on = isMap(wf.on) ? wf.on : {}
  if (Object.keys(on).join() !== 'pull_request,workflow_run,workflow_dispatch') bad.push(`觸發只能是 pull_request、workflow_run、workflow_dispatch，現在是 [${Object.keys(on).join()}]`)
  if (on.pull_request !== null) bad.push('pull_request 底下不准寫條件：每張 PR 都觸發，由 scope 判斷要不要演練')
  if (on.workflow_dispatch !== null) bad.push('workflow_dispatch 不准帶輸入')
  const wr = isMap(on.workflow_run) ? on.workflow_run : {}
  if (asList(wr.workflows).join() !== RELEASE_NAME) bad.push(`workflow_run 只能接發版那支（${RELEASE_NAME}），現在是 [${asList(wr.workflows).join()}]`)
  if (asList(wr.types).join() !== 'completed') bad.push('workflow_run 的 types 只能是 completed')
  if (Object.keys(wr).sort().join() !== 'types,workflows') bad.push('workflow_run 底下只准 workflows 與 types')
  if (/pull_request_target/.test(all)) bad.push('不准 pull_request_target')
  const cc = wf.doc.concurrency
  if (!(isMap(cc) && cc.group === 'liff-deploy-${{ github.event.pull_request.number || github.run_id }}' && cc['cancel-in-progress'] === "${{ github.event_name == 'pull_request' }}")) bad.push('整支的 concurrency 只准讓同一張 PR 取消舊的一輪，發版與手動觸發每一輪各自一組')
  const names = Object.keys(wf.jobs)
  if (names.join() !== JOBS.join()) bad.push(`job 清單只能是 ${JOBS.join()}，現在是 [${names.join()}]`)
  for (const [name, j] of Object.entries(wf.jobs)) {
    const perms = isMap(j.permissions) ? Object.entries(j.permissions).map(([k, v]) => `${k}: ${v}`).join('|') : j.permissions
    if (perms !== JOB_PERMS[name]) bad.push(`${name} 的 permissions 只能是 ${JOB_PERMS[name] ?? '不設'}，現在是 ${perms ?? '不設'}`)
  }
  if ((all.match(/:\s*write\b/g) ?? []).length !== 1 || /write-all/.test(all)) bad.push('write 權限整份只准 notify 的 issues: write')
  if (/id-token/.test(all)) bad.push('不准 id-token')
  const scope = wf.jobs.scope ?? {}, dry = wf.jobs['liff-dryrun'] ?? {}, dep = wf.jobs['liff-deploy'] ?? {}, note = wf.jobs.notify ?? {}, gate = wf.jobs['liff-gate'] ?? {}
  const s = stepsOf(scope).find(x => x.id === 's') ?? {}
  if (!String(s.run).includes(`env -u GH_TOKEN node ci/scope.mjs --workflow ${FILE}`)) bad.push('scope 要用 ci/scope.mjs --workflow 判斷這支要不要跑')
  if (s.env?.RELEASE_RESULT !== `\${{ ${RUN}.conclusion }}`) bad.push('scope 要讀發版那一輪的結果')
  if (scope.outputs?.core !== '${{ steps.s.outputs.core }}') bad.push('scope 要輸出 core')
  if (needsOf(dry).join() !== 'scope' || dry.if !== IF_DRY) bad.push('liff-dryrun 要等 scope，只在 core 是 true 時跑')
  const dryText = textOf(dry)
  if (/secrets\./.test(dryText) || /github\.token/.test(dryText) || envNameOf(dry)) bad.push('演練不碰金鑰、不拿 token、不掛環境')
  if (/ deploy --only /.test(dryText)) bad.push('演練不准真的部署')
  if (stepsOf(dry).map(stepKey).join('|') !== DRY_STEPS.join('|')) bad.push(`liff-dryrun 的步驟只能是 ${DRY_STEPS.join('、')}`)
  const dryBy = n => stepsOf(dry).find(x => x.name === n) ?? {}
  if (!lines(dryBy('部署前檢查（演練）').run).includes('node site_liff/deploy.mjs check')) bad.push('演練要跑 node site_liff/deploy.mjs check（站台設定、改寫、安全政策）')
  const fbv = lines(dryBy('firebase-tools 抓得到、能執行').run)
  if (!fbv.includes('FB_VER="$(grep -v \'^#\' release/FIREBASE_TOOLS_VERSION | tr -d \'[:space:]\')"') || !fbv.includes('test "$(npx --yes "firebase-tools@$FB_VER" --version)" = "$FB_VER"')) bad.push('演練要確認固定版本的 firebase-tools 抓得到、能執行')
  if (needsOf(dep).join() !== 'liff-dryrun') bad.push('liff-deploy 必須 needs: liff-dryrun')
  if (dep.if !== IF_DEPLOY) bad.push(`liff-deploy 的 if 只能是發版成功或主線手動觸發、而且開關打開，現在是 [${dep.if ?? ''}]`)
  if (/pull_request/.test(String(dep.if))) bad.push('PR 事件絕不能進真部署')
  const envs = [...all.matchAll(/^environment\s*:\s*(.*)$/gm)]
  if (envs.length !== 1 || envNameOf(dep) !== 'site-deploy') bad.push('environment: 整份只准 liff-deploy 掛，值是 site-deploy')
  const c = dep.concurrency
  if (!(isMap(c) && Object.keys(c).sort().join() === 'cancel-in-progress,group' && c.group === 'liff-deploy-production' && c['cancel-in-progress'] === 'false')) bad.push('liff-deploy 要有 liff-deploy-production concurrency，排隊不取消正在部署的')
  if (dep['timeout-minutes'] !== '30') bad.push('liff-deploy 要有 30 分鐘上限')
  const steps = stepsOf(dep)
  if (steps.map(stepKey).join('|') !== DEPLOY_STEPS.join('|')) bad.push(`liff-deploy 的步驟順序只能是 ${DEPLOY_STEPS.join('、')}`)
  for (const job of [dry, dep]) {
    const co = stepsOf(job).find(x => /^actions\/checkout@/.test(x.uses ?? ''))
    if (co?.with?.ref !== REF) bad.push('演練與部署都要取出發版那一輪的提交（手動觸發是那個分支的提交）')
  }
  const by = n => steps.find(x => x.name === n) ?? {}
  if (!lines(by('安裝依賴').run).includes('(cd app && npm ci --ignore-scripts)')) bad.push('部署要照 lock 檔裝相依、不跑安裝腳本')
  if (by('產生 ui/vendor').run !== 'node release/prep.mjs') bad.push('部署要先跑 release/prep.mjs')
  const build = by('建 LINE 入口並記下這次的提交')
  if (!lines(build.run).includes('node site_liff/build.mjs') || !lines(build.run).includes(`printf '%s' "$DEPLOY_SHA" > site_liff/dist/${DEPLOYED_FILE}`)) bad.push(`建好之後要在輸出裡記下這次部署的提交（${DEPLOYED_FILE}）`)
  const envOf = n => Object.entries(by(n).env ?? {}).map(([k, v]) => `${k}: ${v}`).join('|')
  if (envOf('建 LINE 入口並記下這次的提交') !== `DEPLOY_SHA: ${REF}|ASN_LIFF_ID: ${LIFF_ID_VAR}`) bad.push('「建 LINE 入口並記下這次的提交」要經 env 拿這次部署的提交與 repo 變數 ASN_LIFF_ID，只拿這兩個')
  for (const n of ['部署前檢查（建好、帶 LIFF ID、記對提交才放行）', '線上核對']) if (envOf(n) !== `DEPLOY_SHA: ${REF}`) bad.push(`「${n}」要經 env 拿這次部署的提交，只拿這一個`)
  if (!lines(by('部署前檢查（建好、帶 LIFF ID、記對提交才放行）').run).includes('node site_liff/deploy.mjs ready')) bad.push('真部署前要跑 node site_liff/deploy.mjs ready（建好、帶 LIFF ID、記對提交）')
  const secretLines = all.split('\n').filter(l => /secrets\./.test(l) && !/secrets\.GITHUB_TOKEN/.test(l))
  const credEnv = Object.entries(by('寫入部署憑證暫存檔').env ?? {}).map(([k, v]) => `${k}: ${v}`)
  if (secretLines.length !== 1 || secretLines[0] !== `SA_JSON: \${{ secrets.${SECRET} }}` || !credEnv.includes(secretLines[0])) bad.push(`secret 整份只准一次，在寫憑證那一步的 env（SA_JSON: ${SECRET}）`)
  if (/secrets\s*:\s*inherit/.test(all)) bad.push('不准 secrets: inherit')
  const cred = lines(by('寫入部署憑證暫存檔').run)
  if (!cred.includes('test -n "$SA_JSON"') || !cred.includes('umask 077') || !cred.includes('chmod 600 "$RUNNER_TEMP/firebase-sa.json"') || !cred.includes('echo "GOOGLE_APPLICATION_CREDENTIALS=$RUNNER_TEMP/firebase-sa.json" >> "$GITHUB_ENV"')) bad.push('憑證要先確認有值、umask 077、寫到 RUNNER_TEMP、chmod 600')
  const fb = lines(by('部署到 Firebase Hosting').run)
  if (!fb.includes('cd site_liff') || !fb.includes(DEPLOY_CMD) || !fb.some(l => l.includes('release/FIREBASE_TOOLS_VERSION'))) bad.push(`只准用固定版本 firebase-tools 部署 hosting:${LIFF_SITE}（${LIFF_PROJECT}）`)
  if (all.split(' deploy --only ').length !== 2) bad.push('只准部署一次')
  if (!lines(by('線上核對').run).includes('node site_liff/deploy.mjs verify')) bad.push('部署後要線上核對')
  const del = by('刪除憑證暫存檔')
  if (del.if !== 'always()' || !lines(del.run).includes('rm -f "$RUNNER_TEMP/firebase-sa.json"')) bad.push('要有 if: always() 的刪憑證步驟')
  if (needsOf(note).join() !== 'scope,liff-dryrun,liff-deploy' || note.if !== IF_NOTIFY) bad.push('notify 要等前面三項，只在非 PR、開關打開、有失敗或取消時跑')
  if (stepsOf(note).some(x => x.uses)) bad.push('notify 不取程式碼、不用 action')
  const notice = stepsOf(note)[0] ?? {}
  if (!lines(notice.run).includes(NOTICE)) bad.push('失敗留言開頭固定【LINE 入口部署失敗】，只帶流程名稱、提交前 8 碼與連結')
  if (notice.env?.ISSUE !== '${{ vars.ASN_RELEASE_ISSUE }}' || notice.env?.SHA !== REF || notice.env?.FLOW !== '${{ github.workflow }}') bad.push('失敗留言要留在發版紀錄議題，帶這次部署的提交與流程名稱')
  if (needsOf(gate).join() !== 'scope,liff-dryrun' || gate.if !== IF_GATE) bad.push('liff-gate 要等 scope 與演練，只在 PR 跑')
  if (/ASN_RELEASE_ISSUE|gh issue comment/.test(textOf({ ...wf.jobs, notify: undefined }))) bad.push('只有 notify 能留言')
  bad.push(...usesProblems(wf, { min: 5 }), ...checkoutProblems(wf, 3), ...runProblems(wf, { min: 10 }), ...pipefailProblems(wf))
  return bad
}

const wf = read(FILE)
const flagged = (src, re) => {
  const p = checkLiff(src)
  assert.equal(parseFailure(p), undefined, '壞例子本身要是合法的 YAML')
  return p.some(m => re.test(m))
}
const mutate = (from, to) => { assert.ok(wf.includes(from), `壞例子替換目標不存在：${from}`); return wf.replace(from, to) }

test('#4411 整份 workflow 通過全部守門', () => {
  const { wf: w } = loadWorkflow(wf, FILE)
  assert.deepEqual(Object.keys(w.jobs), JOBS)
  assert.ok(runBlocks(w).length >= 10)
  assert.deepEqual(checkLiff(wf), [])
})

test('#4411 流程名稱是 liff-deploy，不在發版閘認的名單裡；改成 site-deploy 會紅', () => {
  assert.ok(flagged(mutate('name: liff-deploy\n', 'name: site-deploy\n'), /流程名稱只能是 liff-deploy/))
  for (const list of [MAIN_IF_RAN, MAIN_LINE_IF_RAN, MAIN_MUST_PASS, MAIN_LINE_MUST_PASS]) assert.ok(!list.includes('liff-deploy'), '發版閘不等 LINE 入口部署')
})

test('#4411 接發版那支的名稱跟 asn-release.yml 的 name: 一字不差；改掉任一邊都會紅', () => {
  assert.equal(RELEASE_NAME, 'ASN 發版（標籤觸發）')
  assert.ok(flagged(mutate(`      - ${RELEASE_NAME}\n`, '      - ASN 發版\n'), /只能接發版那支/))
  assert.ok(flagged(mutate('      - completed\n', '      - completed\n      - requested\n'), /types/))
  assert.ok(flagged(mutate('    types:\n', '    branches:\n      - main\n    types:\n'), /只准 workflows 與 types/))
  assert.ok(flagged(mutate('  workflow_dispatch:\n', '  workflow_dispatch:\n  push:\n    branches:\n      - main\n'), /觸發只能是/))
  assert.ok(flagged(mutate('  pull_request:\n', "  pull_request:\n    paths:\n      - 'site_liff/**'\n"), /pull_request 底下不准寫條件/))
  assert.ok(flagged(mutate('  pull_request:\n', '  pull_request_target:\n'), /pull_request_target|觸發只能是/))
})

test('#4411 PR 事件絕不進真部署：真部署只在發版成功或主線手動觸發、開關打開時跑，逐條拿掉或放寬會紅', () => {
  assert.ok(flagged(mutate("(github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main')", "(github.event_name == 'pull_request')"), /PR 事件絕不能進真部署|liff-deploy 的 if/))
  assert.ok(flagged(mutate("github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'", "github.event_name != 'workflow_run'"), /liff-deploy 的 if/))
  for (const cond of ["vars.ASN_LIFF_DEPLOY == 'on' && (", `${RUN}.conclusion == 'success' && `, `${RUN}.event == 'push' && `, ` && ${RUN}.head_repository.full_name == github.repository`, "'workflow_dispatch' && github.ref == 'refs/heads/main'"]) {
    const to = cond === "vars.ASN_LIFF_DEPLOY == 'on' && (" ? '(' : ''
    assert.ok(flagged(mutate(cond, to), /liff-deploy 的 if/), cond)
  }
  assert.ok(flagged(mutate(`${RUN}.path == '${RELEASE_FILE}'`, `${RUN}.path == '.github/workflows/asn-release-linux.yml'`), /liff-deploy 的 if/))
  assert.ok(flagged(mutate('    needs: liff-dryrun\n', ''), /needs: liff-dryrun/))
  assert.ok(flagged(mutate("    if: ${{ needs.scope.outputs.core == 'true' }}\n", "    if: ${{ always() }}\n"), /liff-dryrun 要等 scope/))
})

test('#4411 真部署要掛 site-deploy 環境、排隊不取消、取出發版的提交、照順序建置與檢查，壞例子會紅', () => {
  assert.ok(flagged(mutate('    environment: site-deploy\n', ''), /environment/))
  assert.ok(flagged(mutate('    environment: site-deploy\n', '    environment: production\n'), /environment/))
  assert.ok(flagged(mutate('    timeout-minutes: 15\n', '    timeout-minutes: 15\n    environment: site-deploy\n'), /environment|不掛環境/))
  assert.ok(flagged(mutate('      cancel-in-progress: false\n', '      cancel-in-progress: true\n'), /排隊不取消/))
  assert.ok(flagged(mutate('  group: liff-deploy-${{ github.event.pull_request.number || github.run_id }}\n', '  group: liff-deploy-${{ github.ref }}\n'), /整支的 concurrency/))
  assert.ok(flagged(mutate('    timeout-minutes: 30\n', '    timeout-minutes: 90\n'), /30 分鐘/))
  const deployCo = `    steps:\n      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262\n        with:\n          persist-credentials: false\n          ref: ${REF}\n\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020\n        with:\n          node-version: '22'\n\n      - name: 安裝依賴`
  assert.ok(flagged(mutate(deployCo, deployCo.replace(`          ref: ${REF}\n`, '')), /取出發版那一輪的提交/))
  assert.ok(flagged(mutate("          node site_liff/deploy.mjs ready\n", '          echo ok\n'), /帶 LIFF ID/))
  assert.ok(flagged(mutate(`          printf '%s' "$DEPLOY_SHA" > site_liff/dist/${DEPLOYED_FILE}\n`, ''), /記下這次部署的提交/))
  assert.ok(flagged(mutate('      - name: 產生 ui/vendor\n        run: node release/prep.mjs\n', ''), /步驟順序|prep/))
  assert.ok(flagged(mutate('          node site_liff/deploy.mjs verify\n', '          echo ok\n'), /線上核對/))
  assert.ok(flagged(mutate('          ASN_LIFF_ID: ${{ vars.ASN_LIFF_ID }}\n', ''), /ASN_LIFF_ID/))
  assert.ok(flagged(mutate('          ASN_LIFF_ID: ${{ vars.ASN_LIFF_ID }}\n', '          ASN_LIFF_ID: ${{ secrets.ASN_LIFF_ID }}\n'), /ASN_LIFF_ID|secret/))
})

test('#4411 金鑰只在寫憑證那一步、演練不碰金鑰也不部署、只部署 asn-liff、刪憑證、只有 notify 能寫，壞例子會紅', () => {
  assert.ok(flagged(mutate('          GH_TOKEN: ${{ github.token }}\n          EVENT', `          X: \${{ secrets.${SECRET} }}\n          GH_TOKEN: \${{ github.token }}\n          EVENT`), /secret 整份只准一次/))
  assert.ok(flagged(mutate('          node site_liff/deploy.mjs check\n', `          node site_liff/deploy.mjs check\n          npx firebase-tools deploy --only hosting\n`), /演練不准真的部署|只准部署一次/))
  assert.ok(flagged(mutate('      - name: 部署前檢查（演練）\n        run:', `      - name: 部署前檢查（演練）\n        env:\n          SA_JSON: \${{ secrets.${SECRET} }}\n        run:`), /演練不碰金鑰|secret 整份只准一次/))
  assert.ok(flagged(mutate('          node site_liff/deploy.mjs check\n', '          echo skip\n'), /deploy\.mjs check/))
  assert.ok(flagged(mutate(`--only hosting:${LIFF_SITE}`, '--only hosting'), /hosting:asn-liff/))
  assert.ok(flagged(mutate(`--project ${LIFF_PROJECT}`, '--project other'), /hosting:asn-liff/))
  assert.ok(flagged(mutate('        if: always()\n', ''), /always/))
  assert.ok(flagged(mutate('          umask 077\n', ''), /umask 077/))
  assert.ok(flagged(mutate('          test -n "$SA_JSON"\n', ''), /確認有值/))
  assert.ok(flagged(mutate('    permissions:\n      issues: write\n', '    permissions:\n      issues: write\n      contents: write\n'), /write 權限|permissions/))
  assert.ok(flagged(mutate('    timeout-minutes: 15\n', '    timeout-minutes: 15\n    permissions:\n      contents: read\n'), /liff-dryrun 的 permissions/))
  assert.ok(flagged(mutate('    timeout-minutes: 15\n', '    timeout-minutes: 15\n    continue-on-error: true\n'), /continue-on-error/))
})

test('#4411 失敗通知：開頭字固定、只在非 PR 有失敗或取消時、留在發版紀錄議題；改掉會紅', () => {
  assert.ok(flagged(mutate('【LINE 入口部署失敗】', '【部署失敗】'), /【LINE 入口部署失敗】/))
  assert.ok(flagged(mutate(" || contains(needs.*.result, 'cancelled')", ''), /notify 要等/))
  assert.ok(flagged(mutate("github.event_name != 'pull_request' && vars", 'vars'), /notify 要等/))
  assert.ok(flagged(mutate('      - liff-deploy\n    if: ${{ always() && github.event_name !=', '    if: ${{ always() && github.event_name !='), /notify 要等/))
  assert.ok(flagged(mutate('          ISSUE: ${{ vars.ASN_RELEASE_ISSUE }}\n', '          ISSUE: 1\n'), /發版紀錄議題/))
})

const stepRun = (job, name) => stepsOf(loadWorkflow(wf, FILE).wf.jobs[job]).find(s => s.name === name || s.id === name).run
const runStep = (t, body, env, fakes = '') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'liff-step-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const files = { sum: path.join(dir, 'sum'), calls: path.join(dir, 'calls'), env: path.join(dir, 'env') }
  const r = spawnSync(BASH, ['-c', fakes + body], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: posix(files.sum), GITHUB_ENV: posix(files.env), CALLS: posix(files.calls), GITHUB_REPOSITORY: 'o/r', RUNNER_TEMP: posix(dir), ...env } })
  const text = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '')
  return { code: r.status, sum: text(files.sum), calls: text(files.calls), env: text(files.env), dir }
}
const skipWithoutBash = { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }

test('#4411 scope 那段 shell（真的 bash）：PR 照登記的路徑判斷、發版沒成功就不演練、發版成功與手動觸發一律跑', skipWithoutBash, () => {
  const scope = loadWorkflow(wf, FILE).wf.jobs.scope
  assert.equal(runScopeStep(scope, 'pull_request', ['docs/a.md', 'app/ui/a.mjs']).got.core, 'false')
  assert.equal(runScopeStep(scope, 'pull_request', ['docs/a.md', 'site_liff/firebase.json']).got.core, 'true')
  assert.equal(runScopeStep(scope, 'pull_request', ['docs/a.md'], true).got.core, 'true', 'gh 失敗當要跑')
  assert.equal(runScopeStep(scope, 'workflow_dispatch', ['docs/a.md']).got.core, 'true')
  const saved = process.env.RELEASE_RESULT
  try {
    process.env.RELEASE_RESULT = 'failure'
    assert.equal(runScopeStep(scope, 'workflow_run', []).got.core, 'false')
    process.env.RELEASE_RESULT = 'success'
    assert.equal(runScopeStep(scope, 'workflow_run', []).got.core, 'true')
  } finally {
    if (saved === undefined) delete process.env.RELEASE_RESULT
    else process.env.RELEASE_RESULT = saved
  }
})

test('#4411 liff-gate（真的 jq）：成功或略過才算過，失敗、取消、scope 沒成功都紅', { skip: BASH && JQ ? false : '找不到 bash 或 jq' }, () => {
  const gate = loadWorkflow(wf, FILE).wf.jobs['liff-gate']
  assert.equal(runGateStep(gate, needsJson({ scope: 'success', 'liff-dryrun': 'skipped' })).code, 0)
  assert.equal(runGateStep(gate, needsJson({ scope: 'success', 'liff-dryrun': 'success' })).code, 0)
  assert.equal(runGateStep(gate, needsJson({ scope: 'success', 'liff-dryrun': 'failure' })).code, 1)
  assert.equal(runGateStep(gate, needsJson({ scope: 'failure', 'liff-dryrun': 'skipped' })).code, 1)
  assert.equal(runGateStep(gate, '不是 json').code, 1)
})

test('#4411 失敗留言那段 shell（真的 bash）：帶流程名稱、提交前 8 碼與連結；沒設議題只留摘要；留言失敗不讓流程更紅', skipWithoutBash, t => {
  const body = stepsOf(loadWorkflow(wf, FILE).wf.jobs.notify)[0].run
  const env = { FLOW: 'liff-deploy', SHA: 'c'.repeat(40), RUN_URL: 'https://github.com/o/r/actions/runs/5', ISSUE: '4001' }
  const ok = runStep(t, body, env, 'gh() { echo "$*" >> "$CALLS"; }\n')
  assert.equal(ok.code, 0)
  assert.equal(ok.calls, 'issue comment 4001 --repo o/r --body 【LINE 入口部署失敗】liff-deploy，提交 cccccccc。https://github.com/o/r/actions/runs/5\n')
  const none = runStep(t, body, { ...env, ISSUE: '' }, 'gh() { echo "$*" >> "$CALLS"; }\n')
  assert.equal(none.code, 0)
  assert.equal(none.calls, '')
  assert.match(none.sum, /沒有設定 ASN_RELEASE_ISSUE/)
  const fail = runStep(t, body, env, 'gh() { return 1; }\n')
  assert.equal(fail.code, 0)
  assert.match(fail.sum, /留言到發版紀錄議題失敗/)
})

test('#4411 建置、寫憑證、部署那幾段 shell（真的 bash）：記下提交、憑證只有自己讀得到、版本照固定檔、只部署 asn-liff', skipWithoutBash, t => {
  const build = runStep(t, stepRun('liff-deploy', '建 LINE 入口並記下這次的提交'), { DEPLOY_SHA: 'd'.repeat(40) }, 'node() { echo "$*" >> "$CALLS"; mkdir -p site_liff/dist; }\n')
  assert.equal(build.code, 0)
  assert.equal(build.calls, 'site_liff/build.mjs\n')
  assert.equal(fs.readFileSync(path.join(build.dir, 'site_liff/dist', DEPLOYED_FILE), 'utf8'), 'd'.repeat(40))
  assert.notEqual(runStep(t, stepRun('liff-deploy', '建 LINE 入口並記下這次的提交'), { DEPLOY_SHA: 'd'.repeat(40) }, 'node() { return 1; }\n').code, 0, '建置失敗整步紅')

  const cred = stepRun('liff-deploy', '寫入部署憑證暫存檔')
  const w = runStep(t, cred, { SA_JSON: '{"k":1}' })
  assert.equal(w.code, 0)
  const file = path.join(w.dir, 'firebase-sa.json')
  assert.equal(fs.readFileSync(file, 'utf8'), '{"k":1}')
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(w.env, `GOOGLE_APPLICATION_CREDENTIALS=${posix(w.dir)}/firebase-sa.json\n`)
  assert.notEqual(runStep(t, cred, { SA_JSON: '' }).code, 0, '沒有憑證就紅')

  const deploy = stepRun('liff-deploy', '部署到 Firebase Hosting')
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'liff-ws-'))
  t.after(() => fs.rmSync(ws, { recursive: true, force: true }))
  fs.mkdirSync(path.join(ws, 'release'))
  fs.mkdirSync(path.join(ws, 'site_liff'))
  fs.copyFileSync(new URL('release/FIREBASE_TOOLS_VERSION', root), path.join(ws, 'release', 'FIREBASE_TOOLS_VERSION'))
  const version = fs.readFileSync(new URL('release/FIREBASE_TOOLS_VERSION', root), 'utf8').split('\n').filter(l => !l.startsWith('#')).join('').trim()
  const calls = path.join(ws, 'calls')
  const r = spawnSync(BASH, ['-c', `npx() { echo "$(basename "$PWD") $*" >> "${posix(calls)}"; }\n${deploy}`], { cwd: ws, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(fs.readFileSync(calls, 'utf8'), `site_liff --yes firebase-tools@${version} deploy --only hosting:${LIFF_SITE} --project ${LIFF_PROJECT} --non-interactive\n`)
  assert.notEqual(spawnSync(BASH, ['-c', `npx() { return 1; }\n${deploy}`], { cwd: ws, encoding: 'utf8' }).status, 0, '部署失敗整步紅')
})

test('#4411 部署目標和站台設定一致：firebase.json 的站台、.firebaserc 的專案就是部署指令寫的那兩個', () => {
  assert.equal(JSON.parse(read('site_liff/firebase.json')).hosting.site, LIFF_SITE)
  assert.equal(JSON.parse(read('site_liff/.firebaserc')).projects.default, LIFF_PROJECT)
  assert.ok(wf.includes(DEPLOY_CMD))
})
