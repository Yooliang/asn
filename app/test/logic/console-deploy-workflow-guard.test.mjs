import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { secretUsageProblems, allowedSecrets } from '../helpers/workflow-secrets.mjs'
import { BASH, JQ, runScopeStep, runGateStep, needsJson } from '../helpers/workflow-pr-gate.mjs'
import { loadWorkflow, parseFailure, flowProblems, topPermsProblems, usesProblems, checkoutProblems, pipefailProblems, runBlocks, needsOf, stepsOf, isMap, asList, textOf, envNameOf } from '../helpers/workflow-model.mjs'

const root = new URL('../../../', import.meta.url)
const FILE = '.github/workflows/console-deploy.yml'
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const SECRET = allowedSecrets(FILE)[0]
const PATHS = ['site_console/public/**', 'site_console/firebase.json', 'site_console/.firebaserc', 'site_console/preview/**', 'site_console/build-preview.mjs', 'app/ui/parts/explore*', 'app/ui/lib/explore/**', 'release/FIREBASE_TOOLS_VERSION', '.github/workflows/console-deploy.yml']
const JOB_PERMS = { scope: 'contents: read|pull-requests: read', 'console-gate': 'contents: read' }
const IF_MAIN = "(github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.ref == 'refs/heads/main'"

export const checkConsole = raw => {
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
  if (listOf('push', 'paths')?.join() !== PATHS.join()) bad.push('push.paths 不是規定的那幾條（只動 console 網頁和探索預覽用到的畫面才部署）')
  if (on.pull_request !== null) bad.push('pull_request 底下不准寫條件：每張 PR 都要觸發，由 scope 判斷要不要演練')
  if (Object.values(on).some(e => isMap(e) && 'tags' in e)) bad.push('不准 tags 觸發')
  bad.push(...topPermsProblems(wf))
  const dry = wf.jobs['console-dryrun'] ?? {}, dep = wf.jobs['console-deploy'] ?? {}, scope = wf.jobs.scope ?? {}
  const names = Object.keys(wf.jobs)
  if (names.join() !== 'scope,console-dryrun,console-deploy,console-gate') bad.push(`job 清單只能是 scope,console-dryrun,console-deploy,console-gate，現在是 [${names.join()}]`)
  for (const [name, j] of Object.entries(wf.jobs)) {
    const perms = isMap(j.permissions) ? Object.entries(j.permissions).map(([k, v]) => `${k}: ${v}`).join('|') : j.permissions
    if (perms !== (JOB_PERMS[name] ?? undefined)) bad.push(`job 層 permissions 不准另設（${name} 只能是 ${JOB_PERMS[name] ?? '不設'}，現在是 ${perms ?? '不設'}）`)
  }
  if (/write-all/.test(all) || /:\s*write\b/.test(all)) bad.push('不准任何 write 權限')
  if (/id-token/.test(all)) bad.push('不准 id-token')
  if (!textOf(scope).includes('node ci/scope.mjs --workflow .github/workflows/console-deploy.yml')) bad.push('scope 要用 ci/scope.mjs --workflow 判斷要不要演練')
  const sparse = stepsOf(scope).map(s => String(s.with?.['sparse-checkout'] ?? '')).join('\n')
  for (const dir of ['ci', 'build/lib', '.github/workflows']) if (!sparse.split('\n').map(x => x.trim()).includes(dir)) bad.push(`scope 的 sparse-checkout 缺 ${dir}`)
  const secretLines = all.split('\n').filter(l => /secrets\./.test(l) && !/secrets\.GITHUB_TOKEN/.test(l))
  if (secretLines.length !== 1) bad.push(`部署 secret 只准出現一次（console-deploy 的 env），現在 ${secretLines.length} 次`)
  if (/secrets\./.test(textOf(dry))) bad.push('secrets. 不准出現在 console-dryrun')
  const deployEnv = stepsOf(dep).flatMap(s => Object.entries(isMap(s.env) ? s.env : {}).map(([k, v]) => `${k}: ${v}`))
  for (const l of secretLines) if (l !== `SA_JSON: \${{ secrets.${SECRET} }}` || !deployEnv.includes(l)) bad.push(`secret 只能寫在 console-deploy 步驟的 env: 底下（SA_JSON: ${SECRET}）：${l.trim()}`)
  if (/secrets\s*:\s*inherit/.test(all)) bad.push('不准 secrets: inherit')
  const envs = [...all.matchAll(/^environment\s*:\s*(.*)$/gm)]
  if (envs.length !== 1 || envs[0][1].trim() !== 'site-deploy' || envNameOf(dep) !== 'site-deploy') bad.push('environment: 整份只准 console-deploy 這個 job 掛，值是 site-deploy')
  if ((dep.if ?? '') !== IF_MAIN) bad.push(`console-deploy 的 if 必須限定 main 的 push／dispatch，現在是 [${dep.if ?? ''}]`)
  if (needsOf(dep).join() !== 'console-dryrun') bad.push('console-deploy 必須 needs: console-dryrun')
  const c = dep.concurrency
  if (!(isMap(c) && Object.keys(c).sort().join() === 'cancel-in-progress,group' && c.group === 'console-deploy-production' && c['cancel-in-progress'] === 'false')) bad.push('console-deploy 要有 console-deploy-production concurrency 且 cancel-in-progress: false')
  const dryText = textOf(dry), depText = textOf(dep)
  if (/deploy --only/.test(dryText)) bad.push('console-dryrun 不准 deploy')
  if (!/npx --yes "firebase-tools@\$FB_VER" deploy --only hosting:console --project asnmessenger --non-interactive/.test(depText)) bad.push('console-deploy 要跑固定版本 firebase-tools 的 deploy --only hosting:console --project asnmessenger --non-interactive')
  if (depText.split(' deploy --only ').length !== 2) bad.push('只准部署一次、只准 console 站')
  if (!/FIREBASE_TOOLS_VERSION/.test(dryText) || !/FIREBASE_TOOLS_VERSION/.test(depText)) bad.push('演練與部署的 firebase-tools 版本都要來自 FIREBASE_TOOLS_VERSION')
  if (!dryText.includes('site_console/firebase.json') || !dryText.includes('site_console/.firebaserc') || !dryText.includes('asn-console')) bad.push('演練要檢查 firebase.json 與 .firebaserc 的 console target')
  if (!depText.includes('https://asn-console.web.app/') || !depText.includes('ASN 主控台')) bad.push('console-deploy 要線上核對 asn-console 首頁標題')
  if (!dryText.includes('if (!html.includes("<title>ASN 主控台</title>")) throw new Error')) bad.push('演練要檢查首頁標題、標題不對要 throw')
  if (!dryText.includes('matchAll(/(?:href|src)="([^"]+)"/g)') || !dryText.includes('if (!fs.existsSync(path.join(dir, r))) throw new Error("index.html 引用的本地檔不存在：" + r)')) bad.push('演練要檢查 index.html 本地引用檔都在、缺檔要 throw')
  if (!depText.includes('if (res.ok && body.includes("<title>ASN 主控台</title>"))') || !depText.includes('throw new Error("線上核對沒過：" + last)')) bad.push('線上核對要認 res.ok 與首頁標題、核對失敗要 throw')
  const gate = wf.jobs['console-gate'] ?? {}
  if (needsOf(gate).join() !== 'scope,console-dryrun') bad.push('console-gate 的 needs 要剛好是 scope,console-dryrun')
  if ((gate.if ?? '') !== '${{ always() && github.event_name == \'pull_request\' }}') bad.push('console-gate 的 if 要有 always() 且只在 pull_request 跑')
  if (!textOf(scope).includes('previous_filename')) bad.push('scope 判斷要算改名前的舊路徑（previous_filename）')
  if (!depText.includes('GOOGLE_APPLICATION_CREDENTIALS=$RUNNER_TEMP/') || !depText.includes('chmod 600')) bad.push('憑證要寫到 RUNNER_TEMP、chmod 600、設 GOOGLE_APPLICATION_CREDENTIALS')
  if (!stepsOf(dep).some(s => s.if === 'always()' && typeof s.run === 'string' && s.run.split('\n').some(l => l.startsWith('rm -f "$RUNNER_TEMP/firebase-sa.json"')))) bad.push('console-deploy 要有 if: always() 的刪憑證暫存檔步驟')
  bad.push(...usesProblems(wf, { min: 2 }), ...checkoutProblems(wf, 3))
  if (/continue-on-error/.test(all)) bad.push('不准 continue-on-error')
  if (/\bset\s+\+e/.test(all)) bad.push('不准 set +e')
  if (/\|\|\s*true\b/.test(all)) bad.push('不准 || true')
  const runs = runBlocks(wf)
  if (runs.length < 2) bad.push(`run 區塊數太少：${runs.length}`)
  for (const r of runs) if (r.body.includes('${{')) bad.push(`run 區塊裡不准有 \${{：${r.body.trim().slice(0, 40)}`)
  bad.push(...pipefailProblems(wf))
  return bad
}

const wf = read(FILE)
const flagged = (src, re) => {
  const p = checkConsole(src)
  assert.equal(parseFailure(p), undefined, '壞例子本身要是合法的 YAML')
  return p.some(m => re.test(m))
}
const mutate = (from, to) => { assert.ok(wf.includes(from), `壞例子替換目標不存在：${from}`); return wf.replace(from, to) }

test('#4297 前提：真的讀到 job 與 run 區塊', () => {
  const w = loadWorkflow(wf, FILE).wf
  assert.ok(wf.length > 1500)
  assert.deepEqual(Object.keys(w.jobs), ['scope', 'console-dryrun', 'console-deploy', 'console-gate'])
  assert.ok(runBlocks(w).length >= 2)
  assert.equal(usesProblems(w, { min: 2 }).length, 0)
})

test('#4297 整份 workflow 通過全部守門', () => {
  assert.deepEqual(checkConsole(wf), [])
})

test('#4297 觸發：只有 main 的 push、pull_request、workflow_dispatch，paths 五條；壞例子會紅', () => {
  assert.ok(flagged(mutate("      - 'site_console/public/**'\n", "      - 'site_console/**'\n"), /paths/))
  assert.ok(flagged(mutate("      - 'site_console/firebase.json'\n", ''), /paths/))
  assert.ok(flagged(mutate('  pull_request:\n', "  pull_request:\n    paths:\n      - 'site_console/**'\n"), /pull_request 底下不准寫條件/))
  assert.ok(flagged(mutate('  pull_request:\n', '  pull_request_target:\n'), /pull_request_target|觸發事件/))
  assert.ok(flagged(mutate('      - main\n', '      - main\n      - dev\n'), /push 只能收 main/))
})

test('#4297 部署限定：只部署 hosting:console、只在 main、演練不碰金鑰；壞例子會紅', () => {
  assert.ok(flagged(mutate('--only hosting:console', '--only hosting'), /hosting:console/))
  assert.ok(flagged(mutate('--only hosting:console', '--only hosting:console,database'), /hosting:console|只准部署一次/))
  assert.ok(flagged(mutate(`    if: ${IF_MAIN}\n`, ''), /if 必須限定 main/))
  assert.ok(flagged(mutate('    needs: console-dryrun\n', ''), /needs/))
  assert.ok(flagged(mutate('    environment: site-deploy\n', ''), /environment/))
  assert.ok(flagged(mutate('          SA_JSON: ', '          X: ${{ secrets.OTHER }}\n          SA_JSON: '), /secret|不准引用/))
  assert.ok(flagged(mutate('      group: console-deploy-production\n', '      group: site-deploy-production\n'), /concurrency/))
  assert.ok(flagged(mutate('        if: always()\n', ''), /always/))
})

test('#4297 權限與 scope：頂層唯讀、sparse-checkout 三個目錄；壞例子會紅', () => {
  assert.ok(flagged(mutate('permissions:\n  contents: read', 'permissions:\n  contents: write'), /頂層 permissions|write/))
  assert.ok(flagged(mutate('            build/lib\n', ''), /sparse-checkout/))
  assert.ok(flagged(mutate('node ci/scope.mjs --workflow .github/workflows/console-deploy.yml', 'true'), /scope/))
  assert.ok(flagged(mutate('https://asn-console.web.app/', 'https://example.com/'), /線上核對/))
})

const jobs = () => loadWorkflow(wf, FILE).wf.jobs
const skipWithoutBash = { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }

test('#4297 console scope 那段 shell 真的跑：推 main、抓不到檔名預設跑，只動 collector 才略過', skipWithoutBash, () => {
  const scope = jobs().scope
  const run = (event, files, fail = false) => runScopeStep(scope, event, files, fail).got.core
  assert.equal(run('push', ['site_console/collector/x.mjs']), 'true', '推 main 一律跑')
  assert.equal(run('workflow_dispatch', ['docs/a.md']), 'true', '手動觸發一律跑')
  assert.equal(run('pull_request', ['site_console/collector/x.mjs']), 'false', '只動 collector 略過演練')
  assert.equal(run('pull_request', ['docs/a.md']), 'false', '只改文件略過演練')
  for (const f of ['site_console/public/index.html', 'site_console/firebase.json', 'site_console/.firebaserc', 'site_console/build-preview.mjs', 'app/ui/parts/explore-page.mjs', 'app/ui/parts/explore.css', 'app/ui/lib/explore/explore-view.mjs', 'release/FIREBASE_TOOLS_VERSION', '.github/workflows/console-deploy.yml']) {
    assert.equal(run('pull_request', [f]), 'true', `動到 ${f} 要演練`)
  }
  assert.equal(run('pull_request', []), 'true', '檔案清單空預設跑')
  assert.equal(run('pull_request', ['docs/a.md'], true), 'true', 'gh 失敗預設跑')
})

test('#4297 console-gate 那段 shell 真的跑：演練或 scope 沒成功、讀不到結果都紅', { skip: BASH && JQ ? false : '找不到 bash 或 jq' }, () => {
  const gate = jobs()['console-gate']
  assert.deepEqual(needsOf(gate), ['scope', 'console-dryrun'])
  assert.equal(gate.if, "${{ always() && github.event_name == 'pull_request' }}")
  const cases = [
    ['演練成功', { scope: 'success', 'console-dryrun': 'success' }, 0],
    ['演練照規則略過', { scope: 'success', 'console-dryrun': 'skipped' }, 0],
    ['演練失敗', { scope: 'success', 'console-dryrun': 'failure' }, 1],
    ['演練取消', { scope: 'success', 'console-dryrun': 'cancelled' }, 1],
    ['scope 失敗', { scope: 'failure', 'console-dryrun': 'skipped' }, 1],
    ['scope 取消', { scope: 'cancelled', 'console-dryrun': 'skipped' }, 1],
    ['沒有 scope 結果', { 'console-dryrun': 'success' }, 1],
  ]
  for (const [label, results, code] of cases) assert.equal(runGateStep(gate, needsJson(results)).code, code, label)
  for (const bad of ['', '不是 json']) assert.equal(runGateStep(gate, bad).code, 1, '讀不到前面結果要紅')
})

test('#4297 演練與線上核對的檢查拿掉會紅；彙總 needs 與 always 拿掉會紅', () => {
  assert.ok(flagged(mutate('if (!html.includes("<title>ASN 主控台</title>")) throw new Error("index.html 標題不是 ASN 主控台")', 'void html'), /首頁標題/))
  assert.ok(flagged(mutate('for (const r of refs) if (!fs.existsSync(path.join(dir, r))) throw new Error("index.html 引用的本地檔不存在：" + r)', 'void refs'), /本地引用檔/))
  assert.ok(flagged(mutate('if (res.ok && body.includes("<title>ASN 主控台</title>"))', 'if (body.includes("<title>ASN 主控台</title>"))'), /res\.ok/))
  assert.ok(flagged(mutate('throw new Error("線上核對沒過：" + last)', 'console.log("線上核對沒過：" + last)'), /線上核對/))
  assert.ok(flagged(mutate('      - console-dryrun\n    if: ${{ always()', '    if: ${{ always()'), /console-gate 的 needs/))
  assert.ok(flagged(mutate("if: ${{ always() && github.event_name == 'pull_request' }}", "if: ${{ github.event_name == 'pull_request' }}"), /always/))
  assert.ok(flagged(mutate(', (.previous_filename // empty)', ''), /previous_filename/))
})
