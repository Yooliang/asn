import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { secretUsageProblems, allowedSecrets } from '../helpers/workflow-secrets.mjs'
import { loadWorkflow, parseFailure, flowProblems, topPermsProblems, usesProblems, checkoutProblems, pipefailProblems, runProblems, runBlocks, needsOf, stepsOf, isMap, asList, textOf, envNameOf } from '../helpers/workflow-model.mjs'
import { BASH, posix } from '../helpers/workflow-pr-gate.mjs'
import { DIST_ARTIFACT } from '../../../ci/demo_deploy.mjs'

const root = new URL('../../../', import.meta.url)
const FILE = '.github/workflows/demo-deploy.yml'
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const SECRET = allowedSecrets(FILE)[0]
const RUN = 'github.event.workflow_run'
const IF_PLAN = `\${{ ${RUN}.event == 'push' && ${RUN}.head_branch == 'main' && ${RUN}.head_repository.full_name == github.repository && ${RUN}.conclusion == 'success' && ${RUN}.path == '.github/workflows/asn-ui-shots.yml' }}`
const IF_DEPLOY = "${{ needs.plan.outputs.deploy == 'true' }}"
const IF_AGAIN = "steps.again.outputs.deploy == 'true'"
const HEAD = `\${{ ${RUN}.head_sha }}`
const JOB_PERMS = { plan: 'contents: read|actions: read', 'demo-deploy': 'contents: read|actions: read', notify: 'issues: write' }
const DEPLOY_STEPS = ['checkout', 'setup-node', '下載主線檢查過的 demo 站', '部署前再查一次線上', '寫入部署憑證暫存檔', '部署到 Firebase Hosting', '線上核對', '刪除憑證暫存檔']
const stepKey = s => s.name ?? (/^actions\/checkout@/.test(s.uses ?? '') ? 'checkout' : /^actions\/setup-node@/.test(s.uses ?? '') ? 'setup-node' : String(s.uses ?? s.id))

export const checkDemo = raw => {
  const bad = [...secretUsageProblems(raw, allowedSecrets(FILE))]
  const { wf, error } = loadWorkflow(raw, FILE)
  if (error) return [...bad, error]
  bad.push(...flowProblems(wf), ...topPermsProblems(wf))
  const all = textOf(wf.doc)
  const on = isMap(wf.on) ? wf.on : {}
  if (Object.keys(on).join() !== 'workflow_run') bad.push(`觸發只能是 workflow_run，現在是 [${Object.keys(on).join()}]`)
  const wr = isMap(on.workflow_run) ? on.workflow_run : {}
  if (asList(wr.workflows).join() !== 'ASN 畫面截圖比對') bad.push('workflow_run 只能接 ASN 畫面截圖比對')
  if (asList(wr.types).join() !== 'completed') bad.push('workflow_run 的 types 只能是 completed')
  if (asList(wr.branches).join() !== 'main') bad.push('workflow_run 的 branches 只能是 main')
  if (/pull_request_target/.test(all)) bad.push('不准 pull_request_target')
  if ('concurrency' in wf.doc) bad.push('concurrency 不准掛整支 workflow（空跑的一輪會取消正在部署的那一輪）')
  const names = Object.keys(wf.jobs)
  if (names.join() !== 'plan,demo-deploy,notify') bad.push(`job 清單只能是 plan,demo-deploy,notify，現在是 [${names.join()}]`)
  for (const [name, j] of Object.entries(wf.jobs)) {
    const perms = isMap(j.permissions) ? Object.entries(j.permissions).map(([k, v]) => `${k}: ${v}`).join('|') : j.permissions
    if (perms !== JOB_PERMS[name]) bad.push(`${name} 的 permissions 只能是 ${JOB_PERMS[name] ?? '不設'}，現在是 ${perms ?? '不設'}`)
  }
  if ((all.match(/:\s*write\b/g) ?? []).length !== 1 || /write-all/.test(all)) bad.push('write 權限整份只准 notify 的 issues: write')
  if (/id-token/.test(all)) bad.push('不准 id-token')
  const plan = wf.jobs.plan ?? {}, dep = wf.jobs['demo-deploy'] ?? {}, note = wf.jobs.notify ?? {}
  if (plan.if !== IF_PLAN) bad.push(`plan 的 if 要限推 main、同 repo、成功、ui-shots 那支，現在是 [${plan.if ?? ''}]`)
  if (/secrets\./.test(textOf(plan)) || envNameOf(plan)) bad.push('plan 不碰金鑰、不掛環境')
  const planCo = stepsOf(plan).find(s => /^actions\/checkout@/.test(s.uses ?? ''))
  if (!planCo || planCo.with?.['fetch-depth'] !== '0' || 'ref' in (planCo.with ?? {})) bad.push('plan 的 checkout 要全歷史、用主線最新（不指定 ref）')
  const p = stepsOf(plan).find(s => s.id === 'p')
  if (!p || !p.run?.split('\n').map(l => l.trim()).includes('node ci/demo_deploy.mjs plan >> "$GITHUB_OUTPUT"')) bad.push('plan 要叫 node ci/demo_deploy.mjs plan，輸出寫進 GITHUB_OUTPUT')
  if (p && !(p.env?.RUN_ID === `\${{ ${RUN}.id }}` && p.env?.RUN_ATTEMPT === `\${{ ${RUN}.run_attempt }}` && p.env?.HEAD_SHA === HEAD)) bad.push('plan 要讀那一輪的編號、嘗試次數與提交')
  if (plan.outputs?.deploy !== '${{ steps.p.outputs.deploy }}') bad.push('plan 要輸出 deploy')
  if (needsOf(dep).join() !== 'plan') bad.push('demo-deploy 必須 needs: plan')
  if (dep.if !== IF_DEPLOY) bad.push(`demo-deploy 的 if 要看 plan 的判斷，現在是 [${dep.if ?? ''}]`)
  const envs = [...raw.matchAll(/^\s*environment\s*:\s*(.*)$/gm)]
  if (envs.length !== 1 || envNameOf(dep) !== 'site-deploy') bad.push('environment: 整份只准 demo-deploy 掛，值是 site-deploy')
  const c = dep.concurrency
  if (!(isMap(c) && Object.keys(c).sort().join() === 'cancel-in-progress,group,queue' && c.group === 'demo-deploy-production' && c['cancel-in-progress'] === 'false' && c.queue === 'max')) bad.push('demo-deploy 要有 demo-deploy-production concurrency，不取消正在部署的、排隊的也不互相取代（queue: max；後到的不一定是較新的提交）')
  const steps = stepsOf(dep)
  if (steps.map(stepKey).join('|') !== DEPLOY_STEPS.join('|')) bad.push(`demo-deploy 的步驟順序只能是 ${DEPLOY_STEPS.join('、')}`)
  const co = steps.find(s => /^actions\/checkout@/.test(s.uses ?? ''))
  if (co?.with?.ref !== HEAD) bad.push('demo-deploy 要取出那一輪的提交（ref: head_sha）')
  const depText = textOf(dep)
  if (/\bnpm\b|build\.mjs|prep\.mjs/.test(depText.replace(/npx --yes "firebase-tools@\$FB_VER"/g, ''))) bad.push('demo-deploy 不准裝套件或建置：只部署檢查過的那一份')
  const byName = n => steps.find(s => s.name === n) ?? {}
  const download = byName('下載主線檢查過的 demo 站').run ?? ''
  if (!download.includes(`gh run download "$RUN_ID" --repo "$GITHUB_REPOSITORY" --name ${DIST_ARTIFACT} --dir site_demo/dist`) || !download.includes('printf \'%s\' "$HEAD_SHA" > site_demo/dist/deployed.txt')) bad.push('要下載主線檢查過的 artifact，並寫 deployed.txt')
  const again = byName('部署前再查一次線上')
  if (again.id !== 'again' || !again.run?.includes('node ci/demo_deploy.mjs recheck >> "$GITHUB_OUTPUT"')) bad.push('部署前要再查一次線上')
  for (const n of ['寫入部署憑證暫存檔', '部署到 Firebase Hosting', '線上核對']) if (byName(n).if !== IF_AGAIN) bad.push(`「${n}」要看部署前再查的結果`)
  const secretLines = all.split('\n').filter(l => /secrets\./.test(l) && !/secrets\.GITHUB_TOKEN/.test(l))
  const credEnv = Object.entries(byName('寫入部署憑證暫存檔').env ?? {}).map(([k, v]) => `${k}: ${v}`)
  if (secretLines.length !== 1 || secretLines[0] !== `SA_JSON: \${{ secrets.${SECRET} }}` || !credEnv.includes(secretLines[0])) bad.push(`secret 整份只准一次，在寫憑證那一步的 env（SA_JSON: ${SECRET}）`)
  if (/secrets\s*:\s*inherit/.test(all)) bad.push('不准 secrets: inherit')
  const fb = byName('部署到 Firebase Hosting').run ?? ''
  if (!/\ncd site_demo\n/.test(`\n${fb}`) || !fb.includes('npx --yes "firebase-tools@$FB_VER" deploy --only hosting:asnmessenger-app --project asnmessenger --non-interactive') || !fb.includes('release/FIREBASE_TOOLS_VERSION')) bad.push('只准用固定版本 firebase-tools 部署 hosting:asnmessenger-app')
  if (all.split(' deploy --only ').length !== 2) bad.push('只准部署一次')
  if (!byName('線上核對').run?.includes('node ci/demo_deploy.mjs verify site_demo/dist')) bad.push('部署後要線上核對')
  const del = byName('刪除憑證暫存檔')
  if (del.if !== 'always()' || !del.run?.split('\n').includes('rm -f "$RUNNER_TEMP/firebase-sa.json"')) bad.push('要有 if: always() 的刪憑證步驟')
  if (!byName('寫入部署憑證暫存檔').run?.includes('chmod 600') || !byName('寫入部署憑證暫存檔').run?.includes('GOOGLE_APPLICATION_CREDENTIALS=$RUNNER_TEMP/')) bad.push('憑證要寫到 RUNNER_TEMP、chmod 600')
  if (needsOf(note).sort().join() !== 'demo-deploy,plan' || note.if !== "${{ failure() || needs.plan.result == 'cancelled' || needs.demo-deploy.result == 'cancelled' }}") bad.push('notify 要等 plan 與 demo-deploy，只在失敗或被取消時跑')
  if (dep['timeout-minutes'] !== '20') bad.push('demo-deploy 要有 20 分鐘上限')
  const cred = byName('寫入部署憑證暫存檔').run?.split('\n').map(l => l.trim()) ?? []
  if (!cred.includes('test -n "$SA_JSON"') || !cred.includes('umask 077')) bad.push('寫憑證前要確認有值、先設 umask 077')
  if (stepsOf(note).some(s => s.uses)) bad.push('notify 不取程式碼、不用 action')
  if (!stepsOf(note).some(s => s.run?.includes('text="【demo 站部署失敗】提交 ${SHA:0:8}。${RUN_URL}"'))) bad.push('失敗留言開頭固定【demo 站部署失敗】，帶提交前 8 碼與連結')
  bad.push(...usesProblems(wf, { min: 4 }), ...checkoutProblems(wf, 2), ...runProblems(wf, { min: 6 }), ...pipefailProblems(wf))
  return bad
}

const wf = read(FILE)
const flagged = (src, re) => {
  const p = checkDemo(src)
  assert.equal(parseFailure(p), undefined, '壞例子本身要是合法的 YAML')
  return p.some(m => re.test(m))
}
const mutate = (from, to) => { assert.ok(wf.includes(from), `壞例子替換目標不存在：${from}`); return wf.replace(from, to) }

test('#3878 整份 workflow 通過全部守門', () => {
  const { wf: w } = loadWorkflow(wf, FILE)
  assert.deepEqual(Object.keys(w.jobs), ['plan', 'demo-deploy', 'notify'])
  assert.ok(runBlocks(w).length >= 6)
  assert.deepEqual(checkDemo(wf), [])
})

test('#3878 觸發與往下走的條件：五個條件、只接 ui-shots 跑完、只 main，逐條拿掉會紅', () => {
  for (const cond of [`${RUN}.event == 'push' && `, `${RUN}.head_branch == 'main' && `, `${RUN}.head_repository.full_name == github.repository && `, `${RUN}.conclusion == 'success' && `, ` && ${RUN}.path == '.github/workflows/asn-ui-shots.yml'`]) assert.ok(flagged(mutate(cond, ''), /plan 的 if/), cond)
  assert.ok(flagged(mutate("      - completed\n", "      - completed\n      - requested\n"), /types/))
  assert.ok(flagged(mutate("    branches:\n      - main\n", ''), /branches/))
  assert.ok(flagged(mutate('      - ASN 畫面截圖比對\n', '      - ASN Node 測試\n'), /只能接/))
  assert.ok(flagged(mutate('on:\n', 'on:\n  workflow_dispatch:\n'), /觸發只能是/))
})

test('#3878 部署工作：等 plan、看判斷、只在這個工作排隊、取出那一輪的提交、不重建，壞例子會紅', () => {
  assert.ok(flagged(mutate('    needs: plan\n', ''), /needs: plan/))
  assert.ok(flagged(mutate(`    if: ${IF_DEPLOY}\n`, ''), /看 plan 的判斷/))
  assert.ok(flagged(mutate('      cancel-in-progress: false\n', '      cancel-in-progress: true\n'), /不取消正在部署的/))
  assert.ok(flagged(mutate('      queue: max\n', ''), /queue: max/))
  assert.ok(flagged(mutate('    timeout-minutes: 20\n', '    timeout-minutes: 60\n'), /20 分鐘/))
  assert.ok(flagged(mutate('permissions:\n  contents: read\n\njobs:', 'permissions:\n  contents: read\n\nconcurrency:\n  group: demo-deploy-production\n  cancel-in-progress: true\n\njobs:'), /不准掛整支/))
  assert.ok(flagged(mutate(`          ref: ${HEAD}\n`, ''), /ref: head_sha/))
  assert.ok(flagged(mutate('          rm -rf site_demo/dist\n', '          rm -rf site_demo/dist\n          node site_demo/build.mjs\n'), /不准裝套件或建置/))
  assert.ok(flagged(mutate(`--name ${DIST_ARTIFACT}`, '--name other'), /artifact/))
  assert.ok(flagged(mutate('          node ci/demo_deploy.mjs recheck >> "$GITHUB_OUTPUT"\n', '          echo "deploy=true" >> "$GITHUB_OUTPUT"\n'), /再查一次/))
  assert.ok(flagged(mutate(`      - name: 部署到 Firebase Hosting\n        if: ${IF_AGAIN}\n`, '      - name: 部署到 Firebase Hosting\n'), /部署到 Firebase Hosting」要看/))
  assert.ok(flagged(mutate('          fetch-depth: 0\n\n      - uses: actions/setup-node', '\n      - uses: actions/setup-node'), /全歷史/))
})

test('#3878 金鑰與部署：只在寫憑證那一步、只部署 demo 站、刪憑證、線上核對、只有 notify 能寫，壞例子會紅', () => {
  assert.ok(flagged(mutate('          GH_TOKEN: ${{ github.token }}\n          RUN_ID', `          X: \${{ secrets.${SECRET} }}\n          GH_TOKEN: \${{ github.token }}\n          RUN_ID`), /secret 整份只准一次/))
  assert.ok(flagged(mutate('    environment: site-deploy\n', ''), /environment/))
  assert.ok(flagged(mutate('--only hosting:asnmessenger-app', '--only hosting'), /hosting:asnmessenger-app/))
  assert.ok(flagged(mutate('        if: always()\n', ''), /always/))
  assert.ok(flagged(mutate('          node ci/demo_deploy.mjs verify site_demo/dist\n', '          echo ok\n'), /線上核對/))
  assert.ok(flagged(mutate('    permissions:\n      issues: write\n', '    permissions:\n      issues: write\n      contents: write\n'), /write 權限|permissions/))
  assert.ok(flagged(mutate(" || needs.demo-deploy.result == 'cancelled'", ''), /被取消時跑/))
  assert.ok(flagged(mutate(" || needs.plan.result == 'cancelled'", ''), /被取消時跑/))
  assert.ok(flagged(mutate('          test -n "$SA_JSON"\n', ''), /umask/))
  assert.ok(flagged(mutate('          umask 077\n', ''), /umask/))
  assert.ok(flagged(mutate('        if: steps.again.outputs.deploy == \'true\'\n        env:\n          HEAD_SHA', '        continue-on-error: true\n        if: steps.again.outputs.deploy == \'true\'\n        env:\n          HEAD_SHA'), /continue-on-error/))
})

const stepRun = (job, name) => stepsOf(loadWorkflow(wf, FILE).wf.jobs[job]).find(s => s.name === name || s.id === name).run
const runStep = (t, body, env, fakes = '') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-step-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const files = { out: path.join(dir, 'out'), sum: path.join(dir, 'sum'), calls: path.join(dir, 'calls') }
  const r = spawnSync(BASH, ['-c', fakes + body], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_OUTPUT: posix(files.out), GITHUB_STEP_SUMMARY: posix(files.sum), CALLS: posix(files.calls), GITHUB_REPOSITORY: 'o/r', ...env } })
  const text = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '')
  return { code: r.status, out: text(files.out), sum: text(files.sum), calls: text(files.calls), dir }
}
const skipWithoutBash = { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }

test('#3878 plan 那段 shell（真的 bash）：判斷的輸出原樣進 GITHUB_OUTPUT，判斷失敗整步紅', skipWithoutBash, t => {
  const body = stepRun('plan', 'p')
  const ok = runStep(t, body, { HEAD_SHA: 'a'.repeat(40) }, 'node() { echo "$*" >> "$CALLS"; echo "deploy=true"; }\n')
  assert.equal(ok.code, 0)
  assert.equal(ok.out, 'deploy=true\n')
  assert.equal(ok.calls, 'ci/demo_deploy.mjs plan\n')
  assert.match(ok.sum, /a{40}/)
  const bad = runStep(t, body, { HEAD_SHA: 'a'.repeat(40) }, 'node() { echo "deploy=true"; return 1; }\n')
  assert.notEqual(bad.code, 0)
})

test('#3878 下載那段 shell（真的 bash）：下載到 dist、沒有首頁就紅、寫下這次的提交', skipWithoutBash, t => {
  const body = stepRun('demo-deploy', '下載主線檢查過的 demo 站')
  const fake = withIndex => `gh() { echo "$*" >> "$CALLS"; mkdir -p site_demo/dist; ${withIndex ? 'echo hi > site_demo/dist/index.html;' : ''} }\n`
  const ok = runStep(t, body, { RUN_ID: '9', HEAD_SHA: 'b'.repeat(40) }, fake(true))
  assert.equal(ok.code, 0)
  assert.equal(ok.calls, `run download 9 --repo o/r --name ${DIST_ARTIFACT} --dir site_demo/dist\n`)
  assert.equal(fs.readFileSync(path.join(ok.dir, 'site_demo/dist/deployed.txt'), 'utf8'), 'b'.repeat(40))
  assert.notEqual(runStep(t, body, { RUN_ID: '9', HEAD_SHA: 'b'.repeat(40) }, fake(false)).code, 0)
  assert.notEqual(runStep(t, body, { RUN_ID: '9', HEAD_SHA: 'b'.repeat(40) }, 'gh() { return 1; }\n').code, 0)
})

test('#3878 失敗留言那段 shell（真的 bash）：帶提交前 8 碼與連結；沒設議題只留摘要；留言失敗不讓流程更紅', skipWithoutBash, t => {
  const body = stepsOf(loadWorkflow(wf, FILE).wf.jobs.notify)[0].run
  const env = { SHA: 'c'.repeat(40), RUN_URL: 'https://github.com/o/r/actions/runs/5', ISSUE: '4001' }
  const ok = runStep(t, body, env, 'gh() { echo "$*" >> "$CALLS"; }\n')
  assert.equal(ok.code, 0)
  assert.equal(ok.calls, 'issue comment 4001 --repo o/r --body 【demo 站部署失敗】提交 cccccccc。https://github.com/o/r/actions/runs/5\n')
  const none = runStep(t, body, { ...env, ISSUE: '' }, 'gh() { echo "$*" >> "$CALLS"; }\n')
  assert.equal(none.code, 0)
  assert.equal(none.calls, '')
  assert.match(none.sum, /沒有設定 ASN_RELEASE_ISSUE/)
  const fail = runStep(t, body, env, 'gh() { return 1; }\n')
  assert.equal(fail.code, 0)
  assert.match(fail.sum, /留言到發版紀錄議題失敗/)
})

test('#3878 部署前再查、寫憑證、部署那幾段 shell（真的 bash）：輸出原樣進 GITHUB_OUTPUT、憑證只有自己讀得到、版本照固定檔、只部署 demo 站', skipWithoutBash, t => {
  const again = stepRun('demo-deploy', 'again')
  const ok = runStep(t, again, { HEAD_SHA: 'd'.repeat(40) }, 'node() { echo "$*" >> "$CALLS"; echo "deploy=false"; }\n')
  assert.equal(ok.code, 0)
  assert.equal(ok.out, 'deploy=false\n')
  assert.equal(ok.calls, 'ci/demo_deploy.mjs recheck\n')
  assert.notEqual(runStep(t, again, {}, 'node() { return 1; }\n').code, 0)

  const cred = stepRun('demo-deploy', '寫入部署憑證暫存檔')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-runner-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const env = path.join(tmp, 'env')
  const w = runStep(t, cred, { SA_JSON: '{"k":1}', RUNNER_TEMP: posix(tmp), GITHUB_ENV: posix(env) })
  assert.equal(w.code, 0)
  const file = path.join(tmp, 'firebase-sa.json')
  assert.equal(fs.readFileSync(file, 'utf8'), '{"k":1}')
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(fs.readFileSync(env, 'utf8'), `GOOGLE_APPLICATION_CREDENTIALS=${posix(tmp)}/firebase-sa.json\n`)
  assert.notEqual(runStep(t, cred, { SA_JSON: '', RUNNER_TEMP: posix(tmp), GITHUB_ENV: posix(env) }).code, 0, '沒有憑證就紅')

  const deploy = stepRun('demo-deploy', '部署到 Firebase Hosting')
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-ws-'))
  t.after(() => fs.rmSync(ws, { recursive: true, force: true }))
  fs.mkdirSync(path.join(ws, 'release'))
  fs.mkdirSync(path.join(ws, 'site_demo'))
  fs.copyFileSync(new URL('release/FIREBASE_TOOLS_VERSION', root), path.join(ws, 'release', 'FIREBASE_TOOLS_VERSION'))
  const version = fs.readFileSync(new URL('release/FIREBASE_TOOLS_VERSION', root), 'utf8').split('\n').filter(l => !l.startsWith('#')).join('').trim()
  const calls = path.join(ws, 'calls')
  const r = spawnSync(BASH, ['-c', `npx() { echo "$(basename "$PWD") $*" >> "${posix(calls)}"; }\n${deploy}`], { cwd: ws, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(fs.readFileSync(calls, 'utf8'), `site_demo --yes firebase-tools@${version} deploy --only hosting:asnmessenger-app --project asnmessenger --non-interactive\n`)
  assert.notEqual(spawnSync(BASH, ['-c', `npx() { return 1; }\n${deploy}`], { cwd: ws, encoding: 'utf8' }).status, 0, '部署失敗整步紅')
})
