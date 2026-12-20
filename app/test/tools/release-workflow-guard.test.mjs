import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { secretUsageProblems, allowedSecrets } from '../helpers/workflow-secrets.mjs'
import { loadWorkflow, parseFailure, flowProblems, tagTriggerProblems, topPermsProblems, usesProblems, usesOf, pipefailProblems, indentProblems, runProblems, runBlocks, needsOf, permsOf, stepsOf, jobsOf, envNameOf, secretsOf, textOf, sorted, isMap, hasKeyDeep, orderProblems } from '../helpers/workflow-model.mjs'
import { statusFromNeeds } from '../../../release/notify_run.mjs'
import { JOBS, GUARD_STEPS } from '../../../release/notify_status.mjs'

const root = new URL('../../../', import.meta.url)
const RELEASE = '.github/workflows/asn-release.yml'
const RELEASE_ANDROID = '.github/workflows/asn-release-android.yml' // 手機版另一條 CI（#1944）：secrets 只准在它的指定 job（由 release-android-workflow-guard.test.mjs 守）
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const listFiles = dir => {
  const base = new URL(dir, root)
  if (!fs.existsSync(base)) return []
  return fs.readdirSync(base, { recursive: true }).map(f => String(f).replaceAll('\\', '/')).filter(f => /\.ya?ml$/.test(f)).map(f => `${dir}${f}`)
}
const T = textOf

const ALL_JOBS = ['guard', 'desktop', 'attest', 'install-check', 'desktop-sign', 'desktop-publish', 'site-publish', 'site-draft', 'notify', 'site-record']
const NOTIFY_JOBS = ['guard', 'desktop', 'attest', 'install-check', 'site-draft']
const SIGN_JOB = 'desktop-sign'
const PUBLISH_JOB = 'desktop-publish'
const SITE_PUBLISH_JOB = 'site-publish'
const RECORD_JOB = 'site-record'
const RECORD_SECRET = 'ASN_SITE_RECORD_KEY'
const SITE_ENV = 'site-publish'
const SITE_APP_KEY = 'ASN_SITE_PUBLISH_APP_KEY'
const SITE_APP_VAR = 'ASN_SITE_PUBLISH_CLIENT_ID'
const SITE_APP_USES = 'actions/create-github-app-token@acaece7d8da19e4b5d04e168913c70a76932682e'
const SITE_APP_WITH = { 'client-id': '${{ vars.ASN_SITE_PUBLISH_CLIENT_ID }}', 'private-key': '${{ secrets.ASN_SITE_PUBLISH_APP_KEY }}', owner: '${{ github.repository_owner }}', repositories: '${{ github.event.repository.name }}', 'permission-contents': 'write' }
const JOB_ENVIRONMENT = { [SIGN_JOB]: 'release', [RECORD_JOB]: 'site-record', [SITE_PUBLISH_JOB]: SITE_ENV }
const PUBLISH_IF = "if: vars.ASN_CI_PUBLISH == 'true'"
const SIGN_SECRETS = ['TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD']
const TABLE = {
  guard: { perms: { contents: 'read', actions: 'read' } },
  desktop: { perms: { contents: 'read' } },
  attest: { perms: { contents: 'read', 'id-token': 'write', attestations: 'write' } },
  'install-check': { perms: { contents: 'read' } },
  'desktop-sign': { perms: { contents: 'read' } },
  'desktop-publish': { perms: { contents: 'write' } },
  'site-publish': { perms: { contents: 'read', actions: 'write' } },
  'site-draft': { perms: { contents: 'read' } },
  notify: { perms: { contents: 'read', issues: 'write' } },
  'site-record': { perms: { contents: 'read' } },
}
const AUTO_IF = "if: needs.guard.outputs.auto == 'true'"
const AUTO_GATED = ['desktop', 'site-draft']
const GH_TOKEN_OK = st => isMap(st.env) && /^\$\{\{\s*github\.token\s*\}\}$/.test(String(st.env.GH_TOKEN))

const signStepsOf = job => stepsOf(job).filter(st => /secrets\./.test(T(st)))
const usesKeyFile = t => /signer\s+sign\b[^\n]*\s(?:-f|--private-key-path)\b/.test(t) || /(?:echo|printf|cat)[^\n]*TAURI_SIGNING_PRIVATE_KEY[^\n]*>/.test(t) || /RUNNER_TEMP[^\n]*\.key\b/.test(t)
const checkSign = jobs => {
  const bad = []
  for (const [name, j] of Object.entries(jobs)) {
    const envs = T(j).split('\n').filter(l => /^environment\s*:/.test(l))
    const want = JOB_ENVIRONMENT[name]
    if (want) { if (envs.join('|') !== `environment: ${want}` || envNameOf(j) !== want) bad.push(name + ' 要剛好有 environment: ' + want + '，現在是 [' + envs.join(' | ') + ']') }
    else if (envs.length) bad.push('只有 desktop-sign 可以掛 environment，但 ' + name + ' 有（' + envs.join(' | ') + '）')
  }
  for (const [name, j] of Object.entries(jobs)) {
    if (name === SIGN_JOB) continue
    for (const x of secretsOf(j)) if (!(name === RECORD_JOB && x === RECORD_SECRET) && !(name === SITE_PUBLISH_JOB && x === SITE_APP_KEY)) bad.push('不准出現 secrets.' + x + '（只有 desktop-sign 的簽章步驟可以）')
    if (/TAURI_SIGNING/.test(T(j))) bad.push('TAURI_SIGNING_* 只能出現在 desktop-sign（' + name + ' 有）')
  }
  const sj = jobs[SIGN_JOB]
  if (sj === undefined) return bad
  const used = secretsOf(sj)
  if (used.join() !== [...SIGN_SECRETS].sort().join()) bad.push('desktop-sign 用到的 secrets 要剛好是 ' + SIGN_SECRETS.join('、') + '，現在是 [' + used.join(', ') + ']')
  const steps = signStepsOf(sj)
  if (steps.length !== 1) bad.push('含 secrets 的步驟要剛好 1 個（簽章），現在是 ' + steps.length + ' 個')
  for (const st of steps) {
    const envBody = Object.entries(isMap(st.env) ? st.env : {}).map(([k, v]) => `${k}: ${v}`)
    for (const l of T(st).split('\n')) if (/secrets\./.test(l) && !envBody.includes(l)) bad.push('secrets 只能在簽章步驟的 env: 底下：' + l.trim().slice(0, 60))
    for (const k of SIGN_SECRETS) if (!new RegExp('^\\$\\{\\{\\s*secrets\\.' + k + '\\s*\\}\\}$').test(String(st.env?.[k]))) bad.push('簽章步驟的 env: 缺 ' + k)
    if (!/signer\s+sign\b/.test(T(st))) bad.push('含 secrets 的步驟要是 tauri signer sign')
    if (/signer\s+sign\b[^\n]*\s(?:-k|--private-key|-p|--password)(?:\s|=)/.test(T(st))) bad.push('私鑰與密碼不准放在命令列參數（行程列表看得到）；改走環境變數')
  }
  // 簽章後才驗、驗完才上傳；步驟順序
  const t = T(sj)
  bad.push(...orderProblems('desktop-sign', t, ['actions/checkout@', 'npm ci --ignore-scripts', 'name: asn-installer-unsigned', 'sha256sum -c SHA256SUMS.txt', 'signer sign', 'release/ci_verify_sig.mjs', 'name: asn-installer-signed']))
  if (!/persist-credentials:\s*false/.test(t)) bad.push('desktop-sign 的 checkout 要 persist-credentials: false')
  if (!/retention-days:\s*14\b/.test(t.slice(Math.max(0, t.indexOf('name: asn-installer-signed'))))) bad.push('asn-installer-signed 的保留天數要跟 unsigned 一樣是 14')
  if (/contents:\s*write|id-token|attestations/.test(t)) bad.push('desktop-sign 的權限只有 contents: read')
  if (needsOf(sj).slice().sort().join() !== 'attest,desktop,install-check') bad.push('desktop-sign 的 needs 要剛好是 desktop、attest、install-check')
  if (/gh release|create-release|action-gh-release|site_official\/public|firebase/.test(t)) bad.push('desktop-sign 不建 Release、不動官網')
  if (usesKeyFile(t)) {
    if (!/chmod\s+600\b/.test(t)) bad.push('私鑰暫存檔要 chmod 600')
    if (!/RUNNER_TEMP/.test(t)) bad.push('私鑰暫存檔要放在 RUNNER_TEMP')
    const all = stepsOf(sj)
    const si = all.findIndex(st => /secrets\./.test(T(st)))
    if (all.findIndex((st, i) => i > si && st.if === 'always()' && /\brm\s+-f?\b|\bshred\b/.test(T(st))) < 0) bad.push('私鑰暫存檔要有簽章步驟之後、if: always() 的刪除步驟')
  }
  return bad
}

const publishCommon = (name, j, perms, permsText, opts = {}) => {
  const bad = []
  if (j.if !== PUBLISH_IF.slice(4)) bad.push(name + ' 要有 ' + PUBLISH_IF + '（休眠開關），現在是 [' + (j.if === undefined ? '' : 'if: ' + j.if) + ']')
  if (sorted(permsOf(j) ?? {}) !== perms) bad.push(name + ' 的權限只能是 ' + permsText)
  if (!opts.site && hasKeyDeep(j, 'environment')) bad.push(name + ' 不准掛 environment')
  if (!opts.site && (secretsOf(j).length || /secrets\s*:/.test(T(j)))) bad.push(name + ' 不准用 secrets（只用 github.token）')
  if (j.env !== undefined) bad.push(name + ' 不准在 job 層放 env（token 只放在需要的那一步）')
  return bad
}

/** #2022 ②-2 desktop-publish 的專屬規則（休眠開關、權限、needs、不推 main、不觸發部署、步驟順序）；回違規訊息陣列 */
const checkPublish = jobs => {
  const pj = jobs[PUBLISH_JOB]
  if (pj === undefined) return []
  const t = T(pj)
  const bad = publishCommon('desktop-publish', pj, 'contents: write', 'contents: write')
  if (needsOf(pj).join() !== 'desktop-sign') bad.push('desktop-publish 的 needs 要剛好是 desktop-sign，現在是 [' + needsOf(pj).join(', ') + ']')
  if (!/persist-credentials:\s*false/.test(t)) bad.push('desktop-publish 的 checkout 要 persist-credentials: false')
  if (/\bgit\s+push\b/.test(t)) bad.push('desktop-publish 不准 git push（推 main 是 ②-3 的事）')
  if (/\bworkflow\s+run\b|gh\s+workflow\b|site-deploy|firebase|workflow_dispatch/.test(t)) bad.push('desktop-publish 不准觸發 workflow／部署官網（workflow run、site-deploy、firebase）')
  const tokenSteps = stepsOf(pj).filter(st => /github\.token/.test(T(st)))
  if (tokenSteps.length < 1 || tokenSteps.some(st => !GH_TOKEN_OK(st))) bad.push('github.token 只能以 GH_TOKEN 放在步驟的 env: 底下，且至少用一次')
  bad.push(...orderProblems('desktop-publish', t, ['actions/checkout@', 'name: asn-installer-signed', 'sha256sum -c SHA256SUMS.txt', 'release/ci_site_files.mjs', 'release/github_release.mjs', 'name: asn-site-files']))
  if (!/--target\s+"\$TARGET"/.test(t) || !/^TARGET:\s*\$\{\{\s*github\.sha\s*\}\}\s*$/m.test(t)) bad.push('建 Release 的 target 要用觸發的 commit（TARGET: github.sha、--target "$TARGET"）')
  return bad
}

const checkSitePublish = jobs => {
  const sj = jobs[SITE_PUBLISH_JOB]
  if (sj === undefined) return []
  const t = T(sj)
  const bad = publishCommon('site-publish', sj, 'actions: write, contents: read', 'contents: read 與 actions: write', { site: true })
  if (needsOf(sj).join() !== 'desktop-publish') bad.push('site-publish 的 needs 要剛好是 desktop-publish，現在是 [' + needsOf(sj).join(', ') + ']')
  const co = stepsOf(sj).find(st => /actions\/checkout@/.test(st.uses ?? '')) ?? {}
  if (!(isMap(co.with) && co.with['persist-credentials'] === 'false')) bad.push('site-publish 的 checkout 要 persist-credentials: false')
  if (!(isMap(co.with) && co.with.ref === 'main')) bad.push('site-publish 的 checkout 要 ref: main')
  // 只准推 main：workflow 內若出現 git push，只能是 git push origin HEAD:main；任何強推、推標籤都不准
  for (const m of t.matchAll(/\bgit\s+push\b[^\n]*/g)) if (!/^git\s+push\s+origin\s+HEAD:main\s*$/.test(m[0].trim())) bad.push('site-publish 只准 git push origin HEAD:main：' + m[0].trim().slice(0, 60))
  if (/--force\b|--force-with-lease|(?:^|\s)-f(?:\s|$)|--tags\b|refs\/tags|\+HEAD|\bgit\s+tag\b/m.test(t)) bad.push('site-publish 不准強推（--force／-f）、不准推標籤')
  // 只准觸發 site-deploy.yml：每一個 workflow run 都要是 gh workflow run site-deploy.yml --ref main，且至少一個
  const runs = [...t.matchAll(/\bworkflow\s+run\b[^\n]*/g)].map(m => m[0].trim())
  if (runs.length < 1) bad.push('site-publish 要用 gh workflow run site-deploy.yml --ref main 觸發官網部署')
  for (const r of runs) if (r !== 'workflow run site-deploy.yml --ref main') bad.push('site-publish 只准觸發 site-deploy.yml（--ref main）：' + r.slice(0, 60))
  if (/gh\s+workflow\s+(?!run\b)|workflow_dispatch|firebase/.test(t)) bad.push('site-publish 不准做 workflow run 以外的 workflow 操作或直接部署')
  if (!(t.split('\n').filter(l => /^environment\s*:/.test(l)).join('|') === 'environment: ' + SITE_ENV && envNameOf(sj) === SITE_ENV)) bad.push('site-publish 要剛好有 environment: ' + SITE_ENV)
  const steps = stepsOf(sj)
  const appSteps = steps.filter(st => /create-github-app-token/.test(T(st)))
  if (appSteps.length !== 1) bad.push('site-publish 要剛好 1 個 create-github-app-token 步驟，現在是 ' + appSteps.length + ' 個')
  const secretSteps = steps.filter(st => /secrets\./.test(T(st)))
  if (secretSteps.length !== 1 || secretSteps[0] !== appSteps[0]) bad.push('site-publish 含 secrets 的步驟要剛好 1 個，而且是產短效 token 那一步，現在是 ' + secretSteps.length + ' 個')
  if (secretsOf(sj).join() !== SITE_APP_KEY) bad.push('site-publish 用到的 secrets 要剛好是 ' + SITE_APP_KEY + '，現在是 [' + secretsOf(sj).join(', ') + ']')
  const varNames = [...new Set([...t.matchAll(/\bvars\.([A-Za-z0-9_]+)/g)].map(m => m[1]))].sort().join()
  if (varNames !== ['ASN_CI_PUBLISH', SITE_APP_VAR].sort().join()) bad.push('site-publish 用到的 vars 要剛好是 ASN_CI_PUBLISH、' + SITE_APP_VAR + '，現在是 [' + varNames + ']')
  const app = appSteps[0]
  if (app !== undefined) {
    if (app.id !== 'app') bad.push('site-publish 的產短效 token 步驟要 id: app')
    if (app.uses !== SITE_APP_USES) bad.push('site-publish 的 create-github-app-token 要釘完整 commit SHA：' + SITE_APP_USES)
    const wk = o => JSON.stringify(Object.entries(isMap(o) ? o : {}).sort(([a], [b]) => (a < b ? -1 : 1)))
    if (wk(app.with) !== wk(SITE_APP_WITH)) bad.push('site-publish 的 create-github-app-token 的 with: 要剛好是 client-id、private-key、owner、repositories（限本 repo）、permission-contents: write')
    for (const k of Object.keys(app)) if (!['name', 'id', 'uses', 'with'].includes(k)) bad.push('site-publish 的產短效 token 步驟不准有 ' + k + '（不放 env、run、if）')
  }
  const pushStep = steps.find(st => typeof st.run === 'string' && st.run.includes('release/ci_site_push.mjs'))
  const trigStep = steps.find(st => typeof st.run === 'string' && /\bworkflow\s+run\b/.test(st.run))
  if (!(pushStep && isMap(pushStep.env) && /^\$\{\{\s*steps\.app\.outputs\.token\s*\}\}$/.test(String(pushStep.env.GH_TOKEN)))) bad.push('site-publish 的推送步驟 GH_TOKEN 要是 steps.app.outputs.token')
  if (!(trigStep && GH_TOKEN_OK(trigStep))) bad.push('site-publish 的觸發步驟 GH_TOKEN 要是 github.token')
  if ([...t.matchAll(/steps\.app\.outputs\.token/g)].length !== 1) bad.push('site-publish 的短效 token 只准傳給推送那一步，且只傳一次')
  if ([...t.matchAll(/github\.token/g)].length !== 1) bad.push('site-publish 的 github.token 只准用在觸發步驟，且只用一次')
  for (const [id, j] of Object.entries(jobs)) if (id !== SITE_PUBLISH_JOB && /create-github-app-token|ASN_SITE_PUBLISH|steps\.app\.outputs/.test(T(j))) bad.push(id + ' 不准碰 site-publish 的 App token、secret 或 variable')
  bad.push(...orderProblems('site-publish', t, ['actions/checkout@', 'name: asn-site-files', 'actions/create-github-app-token@', 'release/ci_site_push.mjs', 'workflow run site-deploy.yml']))
  if (/site_official\/public|latest\.json/.test(t.replace(/release\/ci_site_push\.mjs/g, ''))) bad.push('site-publish 的 workflow 只呼叫腳本，不自己動網站檔')
  return bad
}

const checkPerms = (wf, jobs) => {
  const bad = []
  const writes = n => T(n).split('\n').filter(l => /^contents:\s*write\b/.test(l)).length
  const inPublish = jobs[PUBLISH_JOB] ? writes(jobs[PUBLISH_JOB]) : 0
  for (let i = 0; i < writes(wf.doc) - inPublish; i++) bad.push('不准 contents: write（只有 desktop-publish 可以）')
  for (const name of ALL_JOBS) {
    const j = jobs[name]
    if (j === undefined) continue
    const want = TABLE[name], p = permsOf(j)
    if (!p) bad.push(`job ${name} 缺 permissions:（job 層要明寫 contents: read）`)
    else if (sorted(p) !== sorted(want.perms)) bad.push(`job ${name} 的 permissions 要是 {${sorted(want.perms)}}，現在是 {${sorted(p)}}`)
    const tm = String(j['timeout-minutes'] ?? '')
    if (!/^\d+$/.test(tm)) bad.push(`job ${name} 缺 timeout-minutes`)
    else if (Number(tm) !== (name === 'desktop' ? 120 : 20)) bad.push(`job ${name} 的 timeout-minutes 是 ${tm}，不是規格的值`)
  }
  for (const [k, only] of [['id-token', 'attest'], ['attestations', 'attest'], ['issues', 'notify'], ['actions', 'guard']]) {
    for (const [name, j] of Object.entries(jobs)) if (name !== only && !(k === 'actions' && name === SITE_PUBLISH_JOB) && new RegExp(`^${k}:`, 'm').test(T(j))) bad.push(`${k} 只能在 ${only}，但 ${name} 有`)
  }
  for (const [name, j] of Object.entries(jobs)) if (name !== SITE_PUBLISH_JOB && /^actions:\s*write\b/m.test(T(j))) bad.push(`actions: write 只有 site-publish 可以，但 ${name} 有`)
  if (/^actions:\s*write\b/m.test(T(wf.perms ?? null))) bad.push('頂層不准 actions: write')
  return bad
}

/** 檢查一份發版 workflow；回違規訊息陣列，空陣列＝通過 */
export const checkRelease = raw => {
  const bad = [...indentProblems(raw), ...secretUsageProblems(raw, allowedSecrets(RELEASE))]
  const { wf, error } = loadWorkflow(raw, RELEASE)
  if (error) return [...bad, error]
  bad.push(...flowProblems(wf), ...tagTriggerProblems(wf, 'v*.*.*'))
  const all = T(wf.doc)
  // 禁字
  for (const s of ['--skip-smoke', 'ASN_SKIP_WEZTERM', 'ACTIONS_STEP_DEBUG', 'pull_request', 'workflow_dispatch']) if (all.includes(s)) bad.push(`不准出現 ${s}`)
  if (/\bset\s+-[A-Za-z]*x/.test(all) || /\bbash\s+-[A-Za-z]*x/.test(all)) bad.push('不准 set -x')
  if (/secrets\s*:\s*inherit/.test(all)) bad.push('不准 secrets: inherit')
  if (/write-all/.test(all)) bad.push('不准 write-all')
  bad.push(...topPermsProblems(wf))
  const conc = isMap(wf.doc.concurrency) ? Object.entries(wf.doc.concurrency).map(([k, v]) => `${k}: ${v}`).join('|') : ''
  if (conc !== 'group: asn-release-${{ github.ref_name }}|cancel-in-progress: false') bad.push(`concurrency 不對：${conc}`)
  const jobs = wf.jobs
  if (Object.keys(jobs).sort().join() !== [...ALL_JOBS].sort().join()) bad.push(`job 清單不對：[${Object.keys(jobs).join(', ')}]`)
  // 2、3. secrets.（GITHUB_TOKEN 例外）與 environment: 只准 desktop-sign（細則在 checkSign）；逐 job 比對權限與 timeout
  bad.push(...checkSign(jobs), ...checkPublish(jobs), ...checkSitePublish(jobs), ...checkPerms(wf, jobs))
  // 4. action 釘 SHA
  bad.push(...usesProblems(wf, { local: true }))
  // 5. notify 與順序
  const nt = jobs.notify
  if (nt !== undefined) {
    if (nt.if !== 'always()') bad.push('notify 要有 if: always()')
    for (const j of NOTIFY_JOBS) if (!needsOf(nt).includes(j)) bad.push(`notify 的 needs 缺 ${j}`)
  }
  if (jobs['site-draft'] !== undefined && needsOf(jobs['site-draft']).join() !== 'guard') bad.push('site-draft 只能依賴 guard（不依賴電腦版）')
  if (jobs.desktop !== undefined && needsOf(jobs.desktop).join() !== 'guard') bad.push('desktop 只能依賴 guard')
  if (jobs.attest !== undefined && !needsOf(jobs.attest).includes('desktop')) bad.push('attest 要在 desktop 之後')
  // 開關接線：未設定視為 false；下游要看 guard 的 auto
  const g = jobs.guard ?? {}
  if (!/ASN_RELEASE_AUTO:\s*\$\{\{\s*vars\.ASN_RELEASE_AUTO\s*\}\}/.test(T(g))) bad.push('guard 要從 vars.ASN_RELEASE_AUTO 讀開關')
  if (!T(g).includes('[ "${ASN_RELEASE_AUTO:-}" = "true" ]')) bad.push('開關判斷要是「恰為 true」（未設定用 :- 當空字串）')
  if (!/^\$\{\{\s*steps\.auto\.outputs\.auto\s*\}\}$/.test(String(g.outputs?.auto ?? ''))) bad.push('guard 要輸出 auto')
  for (const j of AUTO_GATED) if (jobs[j] !== undefined && jobs[j].if !== AUTO_IF.slice(4)) bad.push(`job ${j} 要有 ${AUTO_IF}`)
  bad.push(...pipefailProblems(wf)) // 每個多行 run: 區塊第一行是 set -euo pipefail
  return bad
}

const release = read(RELEASE)
/** 壞例子本身要是合法的 YAML：否則只是被「解析失敗」擋下，沒測到那條規則 */
const strict = p => { assert.equal(parseFailure(p), undefined, '壞例子本身要是合法的 YAML'); return p }
const flagged = (src, re) => strict(checkRelease(src)).some(m => re.test(m))
const mutate = (from, to) => {
  assert.ok(release.includes(from), `壞例子的替換目標不存在：${from}`)
  return release.replace(from, to)
}

test('發版 workflow 存在、掃得到全部 job，且通過全部守門', () => {
  assert.ok(release.length > 3000, 'workflow 不見了或是空的')
  assert.deepEqual(Object.keys(jobsOf(release)), ALL_JOBS)
  assert.deepEqual(checkRelease(release), [])
})

test('1 只吃標籤：on 只有 push＋tags 一條規則（至少命中 1 條規則），沒有 workflow_dispatch 等其他來源', () => {
  const { on } = loadWorkflow(release, RELEASE).wf
  assert.ok(isMap(on) && T(on).split('\n').length >= 3, 'on: 區塊讀不到，規則可能失效')
  assert.deepEqual(on, { push: { tags: ['v*.*.*'] } })
  assert.deepEqual(tagTriggerProblems(loadWorkflow(release, RELEASE).wf, 'v*.*.*'), [])
})

test('2 secrets 與 environment：只有 desktop-sign（environment: release；TAURI_SIGNING_* 兩個、只在簽章步驟的 env:）、site-record（environment: site-record；版本紀錄金鑰）與 site-publish（environment: site-publish；App 私鑰只在產短效 token 那一步）；其餘 job 都沒有；github.token 至少命中 3 次', () => {
  const src = T(loadWorkflow(release, RELEASE).wf.doc)
  const every = [...SIGN_SECRETS, RECORD_SECRET, SITE_APP_KEY]
  assert.deepEqual([...new Set([...src.matchAll(/secrets\.(?!GITHUB_TOKEN\b)[A-Za-z0-9_]+/g)].map(m => m[0]))].sort(), every.map(k => 'secrets.' + k).sort())
  assert.deepEqual([...allowedSecrets(RELEASE)].sort(), every.sort())
  assert.equal([...src.matchAll(/^environment\s*:/gm)].length, 3)
  assert.deepEqual([...src.matchAll(/^environment\s*:.*$/gm)].map(m => m[0]).sort(), ['environment: release', 'environment: site-publish', 'environment: site-record'])
  assert.deepEqual([...new Set([...src.matchAll(/\bvars\.([A-Za-z0-9_]+)/g)].map(m => m[1]))].sort(), ['ASN_CI_PUBLISH', 'ASN_RELEASE_AUTO', 'ASN_RELEASE_ISSUE', SITE_APP_VAR])
  assert.doesNotMatch(src, /secrets\s*:\s*inherit/)
  const tokens = [...src.matchAll(/\$\{\{\s*github\.token\s*\}\}/g)]
  assert.ok(tokens.length >= 3, 'github.token 只找到 ' + tokens.length + ' 處，規則可能失效')
  const jobs = jobsOf(release)
  for (const j of ALL_JOBS.filter(x => !JOB_ENVIRONMENT[x])) { assert.deepEqual(secretsOf(jobs[j]), [], j); assert.equal(envNameOf(jobs[j]), null, j); assert.doesNotMatch(T(jobs[j]), /TAURI_SIGNING/, j) }
  assert.equal(envNameOf(jobs[SIGN_JOB]), 'release')
  assert.deepEqual(secretsOf(jobs[SIGN_JOB]), [...SIGN_SECRETS].sort())
  assert.deepEqual(secretsOf(jobs[RECORD_JOB]), [RECORD_SECRET])
  assert.deepEqual(secretsOf(jobs[SITE_PUBLISH_JOB]), [SITE_APP_KEY])
  assert.equal(envNameOf(jobs[SITE_PUBLISH_JOB]), SITE_ENV)
  const st = signStepsOf(jobs[SIGN_JOB])
  assert.equal(st.length, 1)
  assert.ok(isMap(st[0].env))
  assert.deepEqual(Object.entries(st[0].env).filter(([, v]) => /secrets\./.test(v)).map(([k, v]) => `${k}=${v}`).sort(), SIGN_SECRETS.map(k => `${k}=\${{ secrets.${k} }}`).sort())
})

/** #2024 一審必修：desktop-sign 安裝相依套件一定要 `npm ci --ignore-scripts`。
 *  拿掉旗標時，任何相依套件的安裝腳本都能改掉 node_modules 裡的 tauri cli，下一步簽章時就能拿走私鑰。
 *  規則：（註解已不在解析後的結構裡）安裝指令只能有一行，而且整行就是 `npm ci --ignore-scripts`；不能有其他任何 npm／npx／yarn／pnpm／corepack／bun 指令（npm rebuild、npm run 也會跑安裝腳本）；
 *  不能用 ignore-scripts=false 或 npm_config_ignore_scripts 把旗標關掉；這一行要排在簽章那一步之前。回傳違規清單。 */
export const checkSignInstall = job => {
  const bad = []
  const job_ = T(job)
  const lines = job_.split('\n').map(l => l.trim().replace(/^run:\s*/, ''))
  // setup-node 的 `cache: npm` 是參數不是指令，排除
  const installs = lines.map((l, i) => [l, i]).filter(([l]) => !/^cache:\s*npm$/.test(l)).filter(([l]) => /(^|[\s;&|(\x60])(npm|npx|yarn|pnpm|corepack|bun)\b/.test(l))
  if (installs.length !== 1) bad.push('套件管理指令（npm／npx／yarn…）要剛好一行，現在有 ' + installs.length + ' 行：' + installs.map(x => x[0]).join(' | '))
  for (const [l] of installs) if (l !== 'npm ci --ignore-scripts') bad.push('安裝指令要整行是 npm ci --ignore-scripts，現在是：' + l)
  if (/ignore[-_]scripts\s*[=:]\s*["']?false|npm_config_ignore_scripts/i.test(job_)) bad.push('不准用 ignore-scripts=false／npm_config_ignore_scripts 把旗標關掉')
  const signAt = lines.findIndex(l => /tauri\.js\s+signer\s+sign\b/.test(l))
  if (signAt < 0) bad.push('找不到簽章指令（tauri.js signer sign），規則可能失效')
  else if (installs.length && installs[0][1] > signAt) bad.push('安裝要在簽章之前')
  return bad
}

test('#2022 desktop-sign：needs desktop＋attest＋install-check；權限只有 contents: read；順序、上傳 artifact、不碰 Release 與官網；tauri 版本走 package-lock', () => {
  const jobs = jobsOf(release)
  const d = jobs[SIGN_JOB]
  assert.deepEqual(needsOf(d), ['desktop', 'attest', 'install-check'])
  assert.equal(sorted(permsOf(d)), 'contents: read')
  assert.match(T(d), /name:\s*asn-installer-signed/)
  assert.match(T(d), /npm ci --ignore-scripts/)
  assert.doesNotMatch(T(d), /npx\b/)
  assert.deepEqual(checkSign(jobs), [])
  const lock = JSON.parse(read('app/package-lock.json'))
  assert.ok(lock.packages['node_modules/@tauri-apps/cli-linux-x64-gnu'], 'package-lock 沒有 linux x64 的 tauri cli 原生套件，Linux runner 會裝不到')
})

test('#2024 desktop-sign 安裝相依套件一定要 npm ci --ignore-scripts（擋安裝腳本改掉 tauri cli 拿私鑰）', () => {
  assert.deepEqual(checkSignInstall(jobsOf(release)[SIGN_JOB]), [])
})

test('#2024 壞例子：改回 npm ci、改 npm install、多一行 npx／yarn／npm rebuild／npm run、ignore-scripts=false、npm_config_ignore_scripts、安裝挪到簽章之後，都會紅', () => {
  const seg = release.slice(release.indexOf('\n  desktop-sign:\n'), release.indexOf('\n  desktop-publish:\n'))
  const ok = '          npm ci --ignore-scripts'
  assert.ok(seg.includes(ok + '\n'), '找不到安裝那一行，壞例子無從替換')
  const bads = [
    seg.replace(ok, '          npm ci'),
    seg.replace(ok, '          npm install --ignore-scripts'),
    seg.replace(ok, ok + '\n          npx @tauri-apps/cli --version'),
    seg.replace(ok, ok + '\n          yarn install'),
    seg.replace(ok, ok + '\n          npm rebuild'),
    seg.replace(ok, ok + '\n          cd x && npm run build'),
    seg.replace(ok, '          npm ci --ignore-scripts=false'),
    seg.replace(ok, '          npm_config_ignore_scripts=false npm ci --ignore-scripts'),
    seg.replace(ok, ok + ' --foreground-scripts'),
    seg.replace(ok, '          true').replace(/(tauri\.js signer sign[^\n]*\n)/, '$1' + ok + '\n'),
  ]
  for (const [i, b] of bads.entries()) {
    const src = release.replace(seg, b)
    assert.equal(parseFailure(checkRelease(src)), undefined, '壞例子 ' + i + ' 本身要是合法的 YAML')
    assert.notDeepEqual(checkSignInstall(jobsOf(src)[SIGN_JOB]), [], '壞例子 ' + i + ' 沒有紅')
  }
})

test('#2022 ②-2 desktop-publish：休眠開關、needs desktop-sign、權限只有 contents: write、無 secrets／environment、不推 main、不觸發部署、順序與 target', () => {
  const jobs = jobsOf(release)
  const p = jobs[PUBLISH_JOB]
  assert.deepEqual(needsOf(p), ['desktop-sign'])
  assert.equal(sorted(permsOf(p)), 'contents: write')
  assert.equal(p.if, "vars.ASN_CI_PUBLISH == 'true'")
  assert.deepEqual(secretsOf(p), [])
  assert.equal(envNameOf(p), null)
  assert.doesNotMatch(T(p), /\bgit\s+push\b|\bworkflow\s+run\b/)
  assert.match(T(p), /name:\s*asn-installer-signed/)
  assert.match(T(p), /name:\s*asn-site-files/)
  assert.deepEqual(checkPublish(jobs), [])
  // run 區塊的全檔規則（不內插 ${{ }}、不 || true、不 set +e、不 continue-on-error）確實涵蓋這個 job：它至少有 3 個 run 區塊
  assert.ok(runCount(p) >= 3, 'desktop-publish 的 run 區塊命中數太少')
  // 下游 notify 沒有接 desktop-publish，所以它被略過時 notify 不受影響
  assert.ok(!needsOf(jobs.notify).includes(PUBLISH_JOB))
})

test('#2022 ②-2 壞例子：desktop-publish 的每條規則都會紅（休眠開關、needs、權限、secrets、environment、push、workflow run、順序、target、persist-credentials、token 位置、contents: write 別處）', () => {
  const IF = "    if: vars.ASN_CI_PUBLISH == 'true'\n"
  const anchor = '          set -euo pipefail\n          version="${TAG#v}"\n'
  assert.deepEqual(allProblems(release), [])
  // 休眠開關：拿掉、改成別的條件、改成 != false 都紅；重複寫兩次 if 是重複的鍵，解析器直接判失敗
  assert.ok(hit(mutate(IF, ''), /休眠開關/))
  assert.ok(hit(mutate(IF, "    if: vars.ASN_CI_PUBLISH != 'false'\n"), /休眠開關/))
  assert.ok(hit(mutate(IF, "    if: needs.guard.outputs.auto == 'true'\n"), /休眠開關/))
  assert.match(parseFailure(allProblems(mutate(IF, IF + IF))) ?? '', /重複|if/)
  // needs
  assert.ok(hit(mutate('  desktop-publish:\n    needs:\n      - desktop-sign\n', '  desktop-publish:\n    needs:\n      - desktop-sign\n      - attest\n'), /desktop-publish 的 needs/))
  assert.ok(hit(mutate('  desktop-publish:\n    needs:\n      - desktop-sign\n', '  desktop-publish:\n    needs:\n      - desktop\n'), /desktop-publish 的 needs/))
  // 權限
  assert.ok(hit(mutate('    permissions:\n      contents: write\n', '    permissions:\n      contents: read\n'), /desktop-publish 的權限|job desktop-publish 的 permissions/))
  assert.ok(hit(mutate('    permissions:\n      contents: write\n', '    permissions:\n      contents: write\n      id-token: write\n'), /desktop-publish 的權限|id-token 只能在 attest/))
  assert.ok(hit(mutate('    permissions:\n      contents: write\n', '    permissions:\n      contents: write\n      issues: write\n'), /desktop-publish 的權限|issues 只能在 notify/))
  assert.ok(hit(mutate('    timeout-minutes: 120\n    permissions:\n      contents: read', '    timeout-minutes: 120\n    permissions:\n      contents: write'), /只有 desktop-publish 可以/))
  assert.ok(hit(mutate('permissions:\n  contents: read\n\n# 每個標籤', 'permissions:\n  contents: write\n\n# 每個標籤'), /只有 desktop-publish 可以/))
  assert.ok(hit(mutate('          TARGET: ${{ github.sha }}\n', '          TARGET: ${{ github.sha }}\n          K: ${{ secrets.ASN_X }}\n'), /desktop-publish 不准用 secrets|不准出現 secrets/))
  assert.ok(hit(mutate('          TARGET: ${{ github.sha }}\n', '          TARGET: ${{ github.sha }}\n          K: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}\n'), /desktop-publish 不准用 secrets|不准出現 secrets/))
  assert.ok(hit(mutate(IF, IF + '    environment: release\n'), /desktop-publish 不准掛 environment|只有 desktop-sign 可以掛 environment/))
  // job 層 env
  assert.ok(hit(mutate(IF, IF + '    env:\n      GH_TOKEN: ${{ github.token }}\n'), /job 層放 env/))
  // checkout 憑證
  const co = '  desktop-publish:\n    needs:\n      - desktop-sign\n    if: vars.ASN_CI_PUBLISH == \'true\'\n    runs-on: ubuntu-24.04\n    timeout-minutes: 20\n    permissions:\n      contents: write\n    defaults:\n      run:\n        shell: bash\n    steps:\n      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0\n        with:\n          persist-credentials: '
  assert.ok(hit(mutate(co + 'false', co + 'true'), /persist-credentials/))
  // 不推 main、不觸發部署
  assert.ok(hit(mutate(anchor, anchor + '          git push origin HEAD:main\n'), /git push/))
  assert.ok(hit(mutate(anchor, anchor + '          gh workflow run site-deploy.yml\n'), /不准觸發 workflow/))
  assert.ok(hit(mutate(anchor, anchor + '          echo workflow run\n'), /不准觸發 workflow/))
  assert.ok(hit(mutate(anchor, anchor + '          npx firebase deploy\n'), /不准觸發 workflow/))
  // run 區塊全檔規則涵蓋新 job
  assert.ok(hit(mutate(anchor, anchor + '          echo "${{ github.ref_name }}"\n'), /run 內不准/))
  assert.ok(hit(mutate(anchor, anchor + '          node x.mjs || true\n'), /\|\| true/))
  assert.ok(hit(mutate(anchor, anchor + '          set +e\n'), /set \+e/))
  assert.ok(hit(mutate(IF, IF + '    continue-on-error: true\n'), /continue-on-error/))
  // token 位置：從步驟 env 拿掉
  assert.ok(hit(mutate('          GH_TOKEN: ${{ github.token }}\n          VERSION: ${{ steps.files.outputs.version }}\n          TARGET', '          VERSION: ${{ steps.files.outputs.version }}\n          TARGET'), /github\.token 只能以 GH_TOKEN/))
  // 順序與 target
  assert.ok(hit(mutate('--target "$TARGET"', ''), /target 要用觸發的 commit/))
  assert.ok(hit(mutate('TARGET: ${{ github.sha }}', 'TARGET: main'), /target 要用觸發的 commit/))
  assert.ok(hit(mutate('name: asn-site-files', 'name: asn-site-filez'), /desktop-publish 缺 name: asn-site-files/))
  assert.ok(hit(mutate('name: asn-installer-signed\n          path: signed-in', 'name: asn-installer-unsigned\n          path: signed-in'), /desktop-publish 缺 name: asn-installer-signed/))
  assert.ok(hit(mutate('release/ci_site_files.mjs', 'release/other.mjs'), /缺 release\/ci_site_files\.mjs/))
  // 註解裡提到不算
  assert.deepEqual(allProblems(`${release}\n# git push; workflow run; contents: write; secrets.ASN_X\n`), [])
})

test('#2022 ②-3 site-publish：休眠開關、needs desktop-publish、權限 contents: read＋actions: write、environment: site-publish、唯一一把 secret 在產短效 token 那一步、checkout 不留憑證且是 main、只推 main、只觸發 site-deploy.yml、notify 不接', () => {
  const jobs = jobsOf(release)
  const s = jobs[SITE_PUBLISH_JOB]
  assert.deepEqual(needsOf(s), ['desktop-publish'])
  assert.equal(sorted(permsOf(s)), 'actions: write, contents: read')
  assert.equal(s.if, "vars.ASN_CI_PUBLISH == 'true'")
  assert.deepEqual(secretsOf(s), [SITE_APP_KEY])
  assert.equal(envNameOf(s), SITE_ENV)
  const appStep = stepsOf(s).find(st => st.id === 'app')
  assert.equal(appStep.uses, SITE_APP_USES)
  assert.deepEqual(appStep.with, SITE_APP_WITH)
  assert.equal(stepsOf(s).find(st => typeof st.run === 'string' && st.run.includes('ci_site_push.mjs')).env.GH_TOKEN, '${{ steps.app.outputs.token }}')
  assert.match(T(s), /^ref: main$/m)
  assert.match(T(s), /persist-credentials: false/)
  assert.deepEqual(checkSitePublish(jobs), [])
  assert.equal([...T(s).matchAll(/workflow run site-deploy\.yml --ref main$/gm)].length, 1)
  // run 區塊全檔規則涵蓋這個 job：至少 3 個 run 區塊
  assert.ok(runCount(s) >= 3, 'site-publish 的 run 區塊命中數太少')
  assert.ok(!needsOf(jobs.notify).includes(SITE_PUBLISH_JOB))
  // desktop-publish 原本的規則還在：不准 git push、不准 workflow run（只放寬給 site-publish）
  assert.doesNotMatch(T(jobs[PUBLISH_JOB]), /\bgit\s+push\b|\bworkflow\s+run\b/)
  assert.deepEqual(checkPublish(jobs), [])
})

test('#2022 ②-3 壞例子：site-publish 的每條規則都會紅，desktop-publish 的 push／workflow run 規則仍然紅', () => {
  const SP = '  site-publish:\n'
  const IF = "    if: vars.ASN_CI_PUBLISH == 'true'\n"
  // 把替換限制在 site-publish 這一段之內
  const at = release.indexOf(SP), end = release.indexOf('  # ---- 3. 官網紀錄草稿')
  assert.ok(at > 0 && end > at)
  const sub = (from, to) => { const seg = release.slice(at, end); assert.ok(seg.includes(from), `site-publish 內找不到：${from}`); return release.slice(0, at) + seg.replace(from, to) + release.slice(end) }
  const RUN_PUSH = '          node release/ci_site_push.mjs --version "$VERSION" --files site-in\n'
  const TRIG = '          gh workflow run site-deploy.yml --ref main\n'
  assert.deepEqual(allProblems(release), [])
  assert.ok(hit(sub(IF, ''), /site-publish 要有/))
  assert.ok(hit(sub(IF, '    if: always()\n'), /site-publish 要有/))
  assert.ok(hit(sub('      - desktop-publish\n', '      - desktop-sign\n'), /site-publish 的 needs/))
  assert.ok(hit(sub('      - desktop-publish\n', '      - desktop-publish\n      - guard\n'), /site-publish 的 needs/))
  assert.ok(hit(sub('      actions: write\n', ''), /site-publish 的權限/))
  assert.ok(hit(sub('      actions: write\n', '      actions: write\n      issues: write\n'), /site-publish 的權限/))
  assert.ok(hit(sub('      contents: read\n', '      contents: write\n'), /site-publish 的權限/))
  assert.ok(hit(sub('      contents: read\n', '      contents: write\n'), /不准 contents: write/))
  assert.ok(hit(release.replace('    permissions:\n      contents: write\n    defaults', '    permissions:\n      contents: write\n      actions: write\n    defaults'), /actions: write 只有 site-publish/))
  assert.ok(hit(mutate('    timeout-minutes: 120\n    permissions:\n      contents: read', '    timeout-minutes: 120\n    permissions:\n      contents: read\n      actions: write'), /actions: write 只有 site-publish/))
  assert.ok(hit(mutate('    timeout-minutes: 120\n    permissions:\n      contents: read', '    timeout-minutes: 120\n    permissions:\n      contents: write'), /只有 desktop-publish 可以/))
  assert.ok(hit(mutate('permissions:\n  contents: read\n\n# 每個標籤', 'permissions:\n  contents: read\n  actions: write\n\n# 每個標籤'), /頂層 permissions|頂層不准 actions: write/))
  assert.ok(hit(sub('          VERSION: ${{ steps.ver.outputs.version }}\n', '          VERSION: ${{ steps.ver.outputs.version }}\n          K: ${{ secrets.ASN_X }}\n'), /site-publish 不准用 secrets|不准出現 secrets/))
  assert.ok(hit(sub('    environment: site-publish\n', '    environment: release\n'), /site-publish 要剛好有 environment: site-publish/))
  assert.ok(hit(sub('    environment: site-publish\n', ''), /site-publish 要剛好有 environment: site-publish/))
  assert.ok(hit(sub('    environment: site-publish\n', '    environment: site-record\n'), /site-publish 要剛好有 environment: site-publish/))
  assert.ok(hit(mutate('  notify:\n    needs:', '  notify:\n    environment: site-publish\n    needs:'), /只有 desktop-sign 可以掛 environment，但 notify 有/))
  assert.ok(hit(mutate('  site-draft:\n    needs: guard', '  site-draft:\n    environment: site-publish\n    needs: guard'), /只有 desktop-sign 可以掛 environment，但 site-draft 有/))
  assert.ok(hit(mutate('    timeout-minutes: 120\n', '    environment: site-publish\n    timeout-minutes: 120\n'), /只有 desktop-sign 可以掛 environment，但 desktop 有/))
  const GHT = '          GH_TOKEN: ${{ steps.app.outputs.token }}\n'
  const APPTOKEN = '          permission-contents: write\n'
  assert.ok(hit(sub(GHT, '          GH_TOKEN: ${{ github.token }}\n'), /推送步驟 GH_TOKEN 要是 steps\.app\.outputs\.token/))
  assert.ok(hit(sub('        env:\n          GH_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          gh workflow run', '        env:\n          GH_TOKEN: ${{ steps.app.outputs.token }}\n        run: |\n          set -euo pipefail\n          gh workflow run'), /觸發步驟 GH_TOKEN 要是 github\.token/))
  assert.ok(hit(sub('actions/create-github-app-token@acaece7d8da19e4b5d04e168913c70a76932682e', 'actions/create-github-app-token@v3'), /沒鎖到 40 位|完整 commit SHA/))
  assert.ok(hit(sub('actions/create-github-app-token@acaece7d8da19e4b5d04e168913c70a76932682e', 'actions/create-github-app-token@' + '0'.repeat(40)), /完整 commit SHA/))
  assert.ok(hit(sub(APPTOKEN, '          permission-contents: read\n'), /with: 要剛好是/))
  assert.ok(hit(sub(APPTOKEN, APPTOKEN + '          permission-actions: write\n'), /with: 要剛好是/))
  assert.ok(hit(sub(APPTOKEN, ''), /with: 要剛好是/))
  assert.ok(hit(sub('          repositories: ${{ github.event.repository.name }}\n', ''), /with: 要剛好是/))
  assert.ok(hit(sub('          repositories: ${{ github.event.repository.name }}\n', '          repositories: ${{ github.event.repository.name }},other\n'), /with: 要剛好是/))
  assert.ok(hit(sub('          owner: ${{ github.repository_owner }}\n', '          owner: other\n'), /with: 要剛好是/))
  assert.ok(hit(sub('${{ vars.ASN_SITE_PUBLISH_CLIENT_ID }}', '${{ vars.ASN_OTHER_ID }}'), /with: 要剛好是|vars 要剛好是/))
  assert.ok(hit(sub('${{ secrets.ASN_SITE_PUBLISH_APP_KEY }}', '${{ secrets.ASN_X }}'), /with: 要剛好是|不准出現 secrets/))
  assert.ok(hit(sub('        id: app\n', '        id: other\n'), /id: app/))
  assert.ok(hit(sub('        id: app\n', '        id: app\n        env:\n          K: v\n'), /不准有 env/))
  assert.ok(hit(sub('          GH_TOKEN: ${{ steps.app.outputs.token }}\n          VERSION: ${{ steps.ver.outputs.version }}\n', '          GH_TOKEN: ${{ steps.app.outputs.token }}\n          VERSION: ${{ steps.ver.outputs.version }}\n          T2: ${{ steps.app.outputs.token }}\n'), /只准傳給推送那一步/))
  assert.ok(hit(sub(TRIG, TRIG + '          echo "${{ secrets.ASN_SITE_PUBLISH_APP_KEY }}"\n'), /含 secrets 的步驟要剛好 1 個|run 內不准/))
  assert.ok(hit(sub('          VERSION: ${{ steps.ver.outputs.version }}\n', '          VERSION: ${{ steps.ver.outputs.version }}\n          K: ${{ secrets.ASN_SITE_PUBLISH_APP_KEY }}\n'), /含 secrets 的步驟要剛好 1 個/))
  assert.ok(hit(sub('          VERSION: ${{ steps.ver.outputs.version }}\n', '          VERSION: ${{ steps.ver.outputs.version }}\n          V: ${{ vars.ASN_X }}\n'), /vars 要剛好是/))
  assert.ok(hit(mutate('          TARGET: ${{ github.sha }}\n', '          TARGET: ${{ github.sha }}\n          K: ${{ secrets.ASN_SITE_PUBLISH_APP_KEY }}\n'), /不准用 secrets|只有 desktop-sign 的簽章步驟可以|不准碰 site-publish/))
  assert.ok(hit(mutate('          ISSUE: ${{ vars.ASN_RELEASE_ISSUE }}\n', '          ISSUE: ${{ vars.ASN_RELEASE_ISSUE }}\n          K: ${{ secrets.ASN_SITE_PUBLISH_APP_KEY }}\n'), /只有 desktop-sign 的簽章步驟可以|不准碰 site-publish/))
  assert.ok(hit(mutate('          ISSUE: ${{ vars.ASN_RELEASE_ISSUE }}\n', '          ISSUE: ${{ vars.ASN_RELEASE_ISSUE }}\n          T: ${{ steps.app.outputs.token }}\n'), /不准碰 site-publish/))
  const APP_STEP = '      - name: 產推送用的短效 token\n        id: app\n'
  assert.ok(hit(mutate('      - name: 確認標籤格式\n        id: ver\n', '      - name: 另一個\n        uses: actions/create-github-app-token@acaece7d8da19e4b5d04e168913c70a76932682e\n        with:\n          client-id: x\n\n      - name: 確認標籤格式\n        id: ver\n'), /不准碰 site-publish|剛好 1 個 create-github-app-token|with: 要剛好是/))
  assert.ok(hit(sub(IF, IF + '    env:\n      GH_TOKEN: ${{ github.token }}\n'), /site-publish 不准在 job 層放 env/))
  assert.ok(hit(sub('persist-credentials: false', 'persist-credentials: true'), /site-publish 的 checkout 要 persist-credentials/))
  assert.ok(hit(sub('          ref: main\n', ''), /site-publish 的 checkout 要 ref: main/))
  assert.ok(hit(sub('          ref: main\n', '          ref: master\n'), /site-publish 的 checkout 要 ref: main/))
  // 只准推 main：別的分支、強推、標籤、-f
  assert.ok(hit(sub(RUN_PUSH, RUN_PUSH + '          git push origin HEAD:other\n'), /只准 git push origin HEAD:main/))
  assert.ok(hit(sub(RUN_PUSH, RUN_PUSH + '          git push origin HEAD:main --force\n'), /只准 git push origin HEAD:main|不准強推/))
  assert.ok(hit(sub(RUN_PUSH, RUN_PUSH + '          git push -f origin HEAD:main\n'), /只准 git push origin HEAD:main|不准強推/))
  assert.ok(hit(sub(RUN_PUSH, RUN_PUSH + '          git push origin "$TAG"\n'), /只准 git push origin HEAD:main/))
  assert.ok(hit(sub(RUN_PUSH, RUN_PUSH + '          echo x --tags\n'), /不准強推|不准推標籤/))
  assert.ok(hit(sub(RUN_PUSH, RUN_PUSH + '          echo +HEAD:main\n'), /不准強推|不准推標籤/))
  // 只准觸發 site-deploy.yml
  assert.ok(hit(sub(TRIG, TRIG + '          gh workflow run asn-release.yml --ref main\n'), /只准觸發 site-deploy\.yml/))
  assert.ok(hit(sub(TRIG, '          gh workflow run site-deploy.yml --ref other\n'), /只准觸發 site-deploy\.yml/))
  assert.ok(hit(sub(TRIG, ''), /要用 gh workflow run site-deploy\.yml/))
  assert.ok(hit(sub(TRIG, TRIG + '          gh workflow enable x.yml\n'), /workflow run 以外/))
  assert.ok(hit(sub('        env:\n          GH_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          gh workflow run', '        run: |\n          set -euo pipefail\n          gh workflow run'), /觸發步驟 GH_TOKEN 要是 github\.token/))
  assert.ok(hit(sub(RUN_PUSH, RUN_PUSH + '          echo "${{ github.ref_name }}"\n'), /run 內不准/))
  assert.ok(hit(sub(RUN_PUSH, RUN_PUSH + '          x || true\n'), /\|\| true/))
  assert.ok(hit(sub(RUN_PUSH, RUN_PUSH + '          set +e\n'), /set \+e/))
  assert.ok(hit(sub(IF, IF + '    continue-on-error: true\n'), /continue-on-error/))
  assert.ok(hit(sub('release/ci_site_push.mjs', 'release/other.mjs'), /缺 release\/ci_site_push\.mjs/))
  assert.ok(hit(sub('name: asn-site-files', 'name: asn-site-filez'), /site-publish 缺 name: asn-site-files/))
  assert.ok(hit(sub(RUN_PUSH, RUN_PUSH + '          cp x site_official/public/index.html\n'), /不自己動網站檔/))
  const anchor = '          set -euo pipefail\n          version="${TAG#v}"\n          if ! [[ "$version" =~ ^[0-9]+\\.[0-9]+\\.[0-9]+$ ]]; then echo "標籤格式不對：$TAG" >&2; exit 1; fi\n          sha256sum'
  assert.ok(release.includes(anchor))
  assert.ok(hit(mutate(anchor, anchor.replace('sha256sum', 'git push origin HEAD:main\n          sha256sum')), /desktop-publish 不准 git push/))
  assert.ok(hit(mutate(anchor, anchor.replace('sha256sum', 'gh workflow run site-deploy.yml\n          sha256sum')), /desktop-publish 不准觸發 workflow/))
  // 註解裡提到不算
  assert.deepEqual(allProblems(`${release}\n# git push -f origin HEAD:main; gh workflow run x.yml; actions: write; secrets.ASN_X\n`), [])
})

test('#2022 不准 pull_request 類觸發：全檔（去註解後）沒有 pull_request（含 _target）', () => {
  assert.doesNotMatch(T(loadWorkflow(release, RELEASE).wf.doc), /pull_request/)
})

test('#2022 私鑰暫存檔規則：目前不落地（走環境變數）；若將來改成檔案，要 chmod 600、放 RUNNER_TEMP、之後有 if: always() 的刪除步驟', () => {
  assert.equal(usesKeyFile(T(jobsOf(release)[SIGN_JOB])), false)
})

test('2 secrets：除 asn-release-android.yml 外，其他 workflow 與 .github/actions/ 的 secret 名稱都在登記表內（逐檔恰為登記的那幾個）；演練檔與 actions 沒有 environment: release、contents: write', () => {
  const others = [...listFiles('.github/workflows/'), ...listFiles('.github/actions/')].filter(f => f !== RELEASE && f !== RELEASE_ANDROID)
  assert.ok(others.length >= 3, `其他檔只找到 ${others.length} 個，規則可能失效`)
  // 登記表（workflow-secrets.mjs 的 SECRET_NAMES）是唯一一份名單：site-deploy.yml（#1947 ④）只有官網部署金鑰、Linux 版（#2022 ②-1）只有更新簽章的兩個；沒登記的檔一個都沒有
  const textOfFile = f => T(loadWorkflow(read(f), f).wf.doc)
  for (const f of others) assert.deepEqual([...textOfFile(f).matchAll(/secrets\.(?!GITHUB_TOKEN\b)\w+/g)].map(m => m[0]).sort(), allowedSecrets(f).map(k => `secrets.${k}`).sort(), f)
  const strictFiles = ['.github/workflows/asn-release-rehearsal.yml', ...listFiles('.github/actions/')]
  assert.ok(strictFiles.length >= 2)
  for (const f of strictFiles) {
    assert.doesNotMatch(textOfFile(f), /environment:\s*release/, f)
    assert.doesNotMatch(textOfFile(f), /contents:\s*write/, f)
  }
})

test('3 權限白名單：逐 job 比對 3.2 表；頂層只有 contents: read；全檔 contents: write 只有 desktop-publish 一處（10 個 job 各一份 permissions）', () => {
  const w = loadWorkflow(release, RELEASE).wf
  const jobs = w.jobs
  assert.equal(Object.values(jobs).filter(j => j.permissions !== undefined).length, 10)
  for (const j of ALL_JOBS) assert.equal(sorted(permsOf(jobs[j])), sorted(TABLE[j].perms), j)
  assert.deepEqual(w.perms, { contents: 'read' })
  assert.equal([...T(w.doc).matchAll(/(?<![-\w])contents:\s*write/g)].length, 1)
  assert.deepEqual(Object.entries(jobs).filter(([, j]) => /(?<![-\w])contents:\s*write/.test(T(j))).map(([n]) => n), [PUBLISH_JOB])
  assert.doesNotMatch(T(w.doc), /write-all/)
  for (const [k, only] of [['id-token', 'attest'], ['attestations', 'attest'], ['issues', 'notify'], ['actions', 'guard']]) {
    const have = Object.entries(jobs).filter(([, j]) => k in (permsOf(j) ?? {})).map(([n]) => n)
    assert.deepEqual(have, k === 'actions' ? [only, SITE_PUBLISH_JOB] : [only], k)
  }
  // actions: write 只有 site-publish；guard 的 actions 仍是 read
  assert.deepEqual(Object.entries(jobs).filter(([, j]) => permsOf(j)?.actions === 'write').map(([n]) => n), [SITE_PUBLISH_JOB])
  assert.equal(permsOf(jobs.guard).actions, 'read')
})

test('3 timeout：desktop 120 分鐘，其餘 6 個 job 各 20 分鐘', () => {
  const jobs = jobsOf(release)
  for (const j of ALL_JOBS) assert.equal(Number(jobs[j]['timeout-minutes']), j === 'desktop' ? 120 : 20, j)
})

test('4 action 釘 SHA：asn-release.yml 的 uses: 至少 10 個、全是 40 位 commit 或 ./.github/actions/', () => {
  const w = loadWorkflow(release, RELEASE).wf
  const uses = usesOf(w)
  assert.ok(uses.length >= 10, `uses: 只找到 ${uses.length} 個，規則可能失效`)
  assert.ok(uses.some(u => u.startsWith('actions/attest-build-provenance@')) && uses.some(u => u.startsWith('actions/download-artifact@')))
  assert.deepEqual(usesProblems(w, { local: true, min: 10 }), [])
})

test('5 notify：always()、needs 含其他全部 job、無 environment；順序（attest 在 desktop 之後；site-draft 不依賴 desktop）', () => {
  const jobs = jobsOf(release)
  assert.deepEqual(needsOf(jobs.notify), NOTIFY_JOBS)
  assert.equal(jobs.notify.if, 'always()')
  assert.equal(envNameOf(jobs.notify), null)
  assert.ok(needsOf(jobs.attest).includes('desktop'))
  assert.deepEqual(needsOf(jobs['site-draft']), ['guard'])
  assert.deepEqual(needsOf(jobs.desktop), ['guard'])
  // notify_run 只傳實際在 needs 的 job：workflow 的 job（扣掉 guard、notify）都要是 notify_status 認得的
  const real = NOTIFY_JOBS.filter(j => j !== 'guard')
  assert.deepEqual(real.filter(j => !JOBS.includes(j)), [], 'notify_status 的 job 清單與 workflow 不一致')
})

test('6 不准略過：無 --skip-smoke／ASN_SKIP_WEZTERM／ACTIONS_STEP_DEBUG／set -x；多行 run 都以 set -euo pipefail 開頭（至少命中 10 次）', () => {
  const src = T(loadWorkflow(release, RELEASE).wf.doc)
  for (const s of ['--skip-smoke', 'ASN_SKIP_WEZTERM', 'ACTIONS_STEP_DEBUG']) assert.ok(!src.includes(s), s)
  assert.ok([...src.matchAll(/set -euo pipefail/g)].length >= 10, 'set -euo pipefail 命中數太少')
  assert.deepEqual(pipefailProblems(loadWorkflow(release, RELEASE).wf), [])
})

test('各 job 的接線：desktop 建置後才 npm test 且不略過；attest 只拿安裝檔；其他 job 不碰 attest-build-provenance', () => {
  const jobs = jobsOf(release)
  const d = T(jobs.desktop)
  assert.match(d, /runs-on:\s*windows-latest/)
  assert.ok(d.indexOf('git config --global core.autocrlf false') < d.indexOf('actions/checkout@'))
  assert.ok(d.indexOf('node ../release/release-ci.mjs') > 0 && d.indexOf('node ../release/release-ci.mjs') < d.indexOf('npm test'), 'npm test 要排在建置之後')
  assert.match(d, /GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/)
  assert.ok([...d.matchAll(/overwrite:\s*true/g)].length >= 2)
  assert.match(d, /name:\s*asn-installer-unsigned/); assert.match(d, /name:\s*asn-debug/)
  const a = T(jobs.attest)
  assert.equal([...a.matchAll(/actions\/download-artifact@/g)].length, 1)
  assert.match(a, /name:\s*asn-installer-unsigned/)
  assert.ok(!/asn-debug|asn-site-draft/.test(a))
  for (const j of ['guard', 'desktop', 'site-draft', 'notify']) assert.doesNotMatch(T(jobs[j]), /attest-build-provenance/, j)
  assert.match(T(jobs['site-draft']), /name:\s*asn-site-draft/)
})

test('#1953／#2033 desktop：e2e 失敗或提示視窗截圖有警告時上傳截圖與輸出（7 天、路徑跟 npm test 的 ASN_E2E_KEEP 一致）', () => {
  const dj = jobsOf(release).desktop
  const d = T(dj)
  assert.match(d, /ASN_E2E_KEEP:\s*\$\{\{\s*runner\.temp\s*\}\}\/asn-e2e-keep/)
  const steps = stepsOf(dj)
  const step = steps.find(s => /asn-e2e-shots/.test(T(s)) && /upload-artifact/.test(T(s)))
  assert.ok(step, '找不到 e2e 截圖上傳步驟')
  assert.match(step.if, /^failure\(\)\s*\|\|\s*steps\.shotwarn\.outputs\.warn\s*==\s*'true'$/)
  const warn = steps.find(s => s.id === 'shotwarn')
  assert.ok(warn, '找不到提示視窗截圖警告步驟（#2033）')
  assert.equal(warn.if, 'always()', '警告步驟在 e2e 失敗時也要跑')
  assert.ok(steps.indexOf(warn) < steps.indexOf(step), '警告步驟排在上傳之前')
  assert.ok(steps.some(s => s.env?.ASN_SHOT_TOAST_LENIENT === '1'), '發版 e2e 開提示視窗放寬（引號由解析器處理，值是字串 1）')
  assert.match(String(step.with?.path), /^\$\{\{\s*runner\.temp\s*\}\}\/asn-e2e-keep\//)
  assert.equal(step.with?.['retention-days'], '7')
  assert.ok(d.indexOf('asn-e2e-shots') > d.indexOf('npm test'), '上傳排在 npm test 之後')
})

test('auto 開關接線：guard 從 vars 讀、只有恰為 true 才輸出 true（實跑那一行：未設定、空字串、false、TRUE 皆 false）；下游 2 個 job 都看 auto', () => {
  const jobs = jobsOf(release)
  const line = /^\s*(if \[ "\$\{ASN_RELEASE_AUTO:-\}" = "true" \]; then auto=true; else auto=false; fi)$/m.exec(T(jobs.guard))
  assert.ok(line, '找不到判斷那一行')
  const probe = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' })
  if (probe.status !== 0) return // 沒有 bash 的環境只靠上面的字串守門
  const run = env => spawnSync('bash', ['-c', `${line[1]}; echo "$auto"`], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } }).stdout.trim()
  assert.equal(run({}), 'false')
  for (const v of ['', 'false', 'TRUE', 'True', '1', ' true']) assert.equal(run({ ASN_RELEASE_AUTO: v }), 'false', JSON.stringify(v))
  assert.equal(run({ ASN_RELEASE_AUTO: 'true' }), 'true')
  assert.equal(AUTO_GATED.filter(j => jobs[j].if === AUTO_IF.slice(4)).length, 2)
})

test('guard 的檢查步驟都在：標籤檢查、CHANGELOG 預檢、GitHub Release 狀態、沒有別的發版 run（各至少 1 次）；不再算 Play versionCode', () => {
  const g = T(jobsOf(release).guard)
  for (const k of ['release/tag_check.mjs', 'release/site_record_check.mjs', 'releaseState(', 'workflows/asn-release.yml/runs']) assert.ok(g.includes(k), k)
  assert.doesNotMatch(g, /play-version|version_code|versionCode/)
})

test('notify_run：needs 轉成通知文字（全成功不提 Play、guard 失敗帶卡住的步驟、auto=false 略過）；缺的 job 不算不明的略過', () => {
  const ok = Object.fromEntries(['desktop', 'attest', 'site-draft'].map(j => [j, { result: 'success' }]))
  const needs = over => ({ guard: { result: 'success', outputs: { auto: 'true', version: '0.2.37' } }, ...ok, ...over })
  const RUN = 'https://github.com/Yooliang/asn/actions/runs/9'
  const done = statusFromNeeds(needs(), { runUrl: RUN })
  assert.match(done.text, /【CI 完成】v0\.2\.37/); assert.doesNotMatch(done.text, /Play|異常/)
  const gf = statusFromNeeds({ guard: { result: 'failure', outputs: { auto: 'false', version: '' } } }, { runUrl: RUN, guardStep: '標籤與版本檔' })
  assert.match(gf.text, /【發版未開始】/); assert.match(gf.text, /卡在：標籤與版本檔/)
  const off = statusFromNeeds({ guard: { result: 'success', outputs: { auto: 'false', version: '0.2.37' } } })
  assert.match(off.text, /【發版略過】/)
  const df = statusFromNeeds(needs({ desktop: { result: 'failure' }, attest: { result: 'skipped' } }))
  assert.match(df.text, /電腦版/); assert.doesNotMatch(df.text, /Play/)
  assert.match(statusFromNeeds(needs({ 'site-draft': { result: 'failure' } })).text, /官網紀錄草稿沒產出/)
})

test('7 備援還在：package.json 的 release／release:play／publish:play 指向原腳本；.gitattributes 固定兩個網站檔 eol=lf；原腳本檔都在', () => {
  const scripts = JSON.parse(read('app/package.json')).scripts
  assert.equal(scripts.release, 'node ../release/release.mjs')
  assert.equal(scripts['release:play'], 'node ../release/release-play.mjs')
  assert.equal(scripts['publish:play'], 'node ../release/play-upload.mjs')
  const attrs = read('.gitattributes')
  for (const f of ['site_official/public/update/latest.json', 'site_official/public/index.html']) {
    assert.ok(fs.existsSync(new URL(f, root)), `${f} 不存在`)
    assert.ok(attrs.split('\n').some(l => l.trim() === `${f} text eol=lf`), `.gitattributes 缺 ${f} text eol=lf`)
  }
  for (const f of ['release/release.mjs', 'release/release-lib.mjs', 'release/release-play.mjs', 'release/play-upload.mjs', 'release/play-version.mjs', 'release/bump.mjs', 'release/github_release.mjs', 'release/site_predeploy.mjs']) assert.ok(fs.existsSync(new URL(f, root)), `${f} 不見了`)
})

// ---- 壞例子：每條規則都要真的會紅 ----
test('壞例子 1：加 pull_request／workflow_dispatch／branches／多一條標籤規則會紅', () => {
  assert.ok(flagged(mutate('on:\n  push:', 'on:\n  pull_request:\n  push:'), /on: 只能有 push|不准有 pull_request/))
  assert.ok(flagged(mutate('on:\n  push:', 'on:\n  workflow_dispatch:\n  push:'), /workflow_dispatch/))
  assert.ok(flagged(mutate("    tags:\n      - 'v*.*.*'", "    branches:\n      - main\n    tags:\n      - 'v*.*.*'"), /on\.push 底下只能有 tags|branches/))
  assert.ok(flagged(mutate("      - 'v*.*.*'", "      - 'v*.*.*'\n      - '*'"), /標籤規則只能是/))
})

test('壞例子：flow-style 的 on／permissions／needs 一律紅', () => {
  assert.ok(flagged('on: [push]\npermissions:\n  contents: read\n', /flow-style 的 on/))
  assert.ok(flagged('on:\n  push:\npermissions: {contents: read}\n', /flow-style 的 permissions/))
  assert.ok(flagged(mutate("    needs: guard\n    if: needs.guard.outputs.auto == 'true'\n    runs-on: ubuntu-24.04", "    needs: [guard]\n    if: needs.guard.outputs.auto == 'true'\n    runs-on: ubuntu-24.04"), /flow-style 的 needs/))
})

test('壞例子 2：任何 job 加 secrets.ASN_X、加 environment: release、secrets: inherit 都會紅；註解裡提到不算；GITHUB_TOKEN 例外', () => {
  const tagStep = '          TAG: ${{ github.ref_name }}\n        run: |\n          set -euo pipefail\n          node release/tag_check.mjs'
  assert.ok(flagged(mutate(tagStep, tagStep.replace('        run: |', '          X: ${{ secrets.ASN_X }}\n        run: |')), /不准出現 secrets\.ASN_X/))
  assert.ok(flagged(mutate('          set -euo pipefail\n          node ../release/release-ci.mjs', '          set -euo pipefail\n          echo ${{ secrets.ASN_X }}\n          node ../release/release-ci.mjs'), /不准出現 secrets\.ASN_X/))
  assert.ok(flagged(mutate('TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.ASN_X }}'), /不准引用 secrets\.ASN_X/))
  assert.ok(flagged(mutate('    timeout-minutes: 120\n', '    environment: release\n    timeout-minutes: 120\n'), /只有 desktop-sign 可以掛 environment/))
  assert.ok(flagged(mutate('  notify:\n    needs:', '  notify:\n    environment: release\n    needs:'), /只有 desktop-sign 可以掛 environment/))
  assert.ok(flagged(`${release}\n    secrets: inherit\n`, /secrets: inherit/))
  assert.ok(!flagged(`${release}\n# secrets.ASN_X environment: release 只是註解\n`, /secrets|environment/), '註解裡的不算')
  assert.ok(!flagged(`${release}\n# x: \${{ secrets.GITHUB_TOKEN }}\n`, /不准出現 secrets/), 'GITHUB_TOKEN 例外')
  assert.ok(!checkRelease(mutate('GH_TOKEN: ${{ github.token }}', 'GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}')).some(m => /不准出現 secrets/.test(m)), 'secrets.GITHUB_TOKEN 例外')
})

test('壞例子 2：演練檔與 actions 加 secrets／environment: release／contents: write 會紅（同一組判斷，吃解析後的結構）', () => {
  const act = read(listFiles('.github/actions/')[0])
  const strictBad = raw => { const r = loadWorkflow(raw, 'action'); if (r.error) return true; const s = T(r.wf.doc); return /secrets\.(?!GITHUB_TOKEN\b)\w+/.test(s) || /environment:\s*release/.test(s) || /contents:\s*write/.test(s) }
  assert.ok(!strictBad(act))
  for (const extra of ['K: ${{ secrets.ASN_X }}', 'environment: release', 'contents: write']) assert.ok(strictBad(`${act}\n${extra}\n`), extra)
})

test('壞例子 3：加 contents: write、id-token 放到別的 job、issues: write 放到別處、少寫 contents: read 都會紅', () => {
  assert.ok(flagged(mutate('permissions:\n  contents: read\n\n# 每個標籤', 'permissions:\n  contents: write\n\n# 每個標籤'), /contents: write|頂層 permissions/))
  assert.ok(flagged(mutate('    timeout-minutes: 120\n    permissions:\n      contents: read', '    timeout-minutes: 120\n    permissions:\n      contents: write'), /contents: write|job desktop 的 permissions/))
  assert.ok(flagged(mutate('    timeout-minutes: 120\n    permissions:\n      contents: read', '    timeout-minutes: 120\n    permissions:\n      contents: read\n      id-token: write'), /id-token 只能在 attest|job desktop 的 permissions/))
  assert.ok(flagged(mutate('      attestations: write\n', '      attestations: write\n      actions: read\n'), /job attest 的 permissions/))
  assert.ok(flagged(mutate('      contents: read\n      issues: write', '      issues: write'), /job notify 的 permissions/))
  assert.ok(flagged(mutate('      contents: read\n      actions: read', '      contents: read'), /job guard 的 permissions/))
})

test('壞例子 3：timeout 拿掉或改錯會紅', () => {
  assert.ok(flagged(mutate('    timeout-minutes: 120\n', ''), /desktop 缺 timeout-minutes/))
  assert.ok(flagged(mutate('    timeout-minutes: 120\n', '    timeout-minutes: 20\n'), /desktop 的 timeout-minutes/))
  assert.ok(flagged(mutate('    needs: desktop\n    runs-on: ubuntu-24.04\n    timeout-minutes: 20\n', '    needs: desktop\n    runs-on: ubuntu-24.04\n    timeout-minutes: 120\n'), /attest 的 timeout-minutes/))
})

test('壞例子 4：action 改 @v4、換成短 SHA、本地路徑不在 .github/actions/ 都會紅', () => {
  assert.ok(flagged(mutate('actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0\n        with:\n          name: asn-installer-unsigned', 'actions/download-artifact@v4\n        with:\n          name: asn-installer-unsigned'), /沒鎖到 40 位/))
  assert.ok(flagged(mutate('actions/attest-build-provenance@e8998f949152b193b063cb0ec769d69d929409be', 'actions/attest-build-provenance@e8998f9'), /沒鎖到 40 位/))
  assert.ok(flagged(mutate('uses: ./.github/actions/asn-node-setup', 'uses: ./scripts/evil'), /本地 action 只能放/))
})

test('壞例子 5：notify 拿掉 if: always()／少 needs；順序錯會紅', () => {
  assert.ok(flagged(mutate('    if: always()\n    runs-on: ubuntu-24.04', '    runs-on: ubuntu-24.04'), /notify 要有 if: always/))
  assert.ok(flagged(mutate('      - install-check\n      - site-draft\n    if: always()', '      - install-check\n    if: always()'), /notify 的 needs 缺 site-draft/))
  assert.ok(flagged(mutate('      - guard\n      - desktop\n      - attest', '      - guard\n      - attest'), /notify 的 needs 缺 desktop/))
  assert.ok(flagged(mutate('    needs: desktop\n    runs-on', '    needs: guard\n    runs-on'), /attest 要在 desktop 之後/))
  assert.ok(flagged(mutate("    needs: guard\n    if: needs.guard.outputs.auto == 'true'\n    runs-on: ubuntu-24.04", "    needs:\n      - guard\n      - desktop\n    if: needs.guard.outputs.auto == 'true'\n    runs-on: ubuntu-24.04"), /site-draft 只能依賴 guard/))
})

test('壞例子 6：--skip-smoke／ASN_SKIP_WEZTERM／ACTIONS_STEP_DEBUG／set -x 會紅；多行 run 沒有 set -euo pipefail 會紅；註解裡提到不算', () => {
  for (const s of ['--skip-smoke', 'ASN_SKIP_WEZTERM', 'ACTIONS_STEP_DEBUG']) {
    assert.ok(flagged(mutate('          npm test', `          npm test ${s}`), new RegExp(s)), s)
    assert.ok(!flagged(`${release}\n# ${s}\n`, new RegExp(s)), `${s} 在註解裡不該算`)
  }
  assert.ok(flagged(mutate('          npm test', '          set -x\n          npm test'), /set -x/))
  assert.ok(flagged(mutate('          set -euo pipefail\n          node ../release/release-ci.mjs', '          node ../release/release-ci.mjs'), /set -euo pipefail 開頭/))
})

test('壞例子：auto 開關接線拿掉、改成 != false、下游 job 沒看 auto 會紅', () => {
  assert.ok(flagged(mutate('[ "${ASN_RELEASE_AUTO:-}" = "true" ]', '[ "${ASN_RELEASE_AUTO:-}" != "false" ]'), /恰為 true/))
  assert.ok(flagged(mutate('ASN_RELEASE_AUTO: ${{ vars.ASN_RELEASE_AUTO }}', 'ASN_RELEASE_AUTO: ${{ inputs.auto }}'), /vars\.ASN_RELEASE_AUTO/))
  assert.ok(flagged(mutate("    needs: guard\n    if: needs.guard.outputs.auto == 'true'\n    runs-on: windows-latest", '    needs: guard\n    runs-on: windows-latest'), /job desktop 要有 if/))
  assert.ok(flagged(mutate("    needs: guard\n    if: needs.guard.outputs.auto == 'true'\n    runs-on: ubuntu-24.04", '    needs: guard\n    runs-on: ubuntu-24.04'), /job site-draft 要有 if/))
})

test('#2782 結構判斷：同一個 job 重複寫 permissions（含引號寫成同一個 key）會紅，不會只看第一個', () => {
  const head = '    timeout-minutes: 120\n    permissions:\n      contents: read\n'
  for (const dup of ['    permissions:\n      packages: write\n', '    "permissions":\n      packages: write\n']) assert.match(parseFailure(checkRelease(mutate(head, head + dup))) ?? '', /YAML 解析失敗（.*asn-release\.yml，第 \d+ 行）：重複的 key：permissions/, dup)
})

test('壞例子：縮排有 tab 或奇數空白會紅（這兩種寫法解析器本來就不收，排版規則另外點名）', () => {
  assert.ok(checkRelease(mutate('    timeout-minutes: 120\n', '\ttimeout-minutes: 120\n')).some(m => /有 tab/.test(m)))
  assert.ok(checkRelease(mutate('    timeout-minutes: 120\n', '   timeout-minutes: 120\n')).some(m => /縮排不是 2 的倍數/.test(m)))
})

test('guard 的「記錄卡在哪一步」輸出的每個名字都在通知的固定白名單裡（不然 notify 會悄悄丟掉步驟名）', () => {
  const names = [...release.matchAll(/name="([^"]+)"/g)].map(m => m[1])
  assert.ok(names.length >= 5, `只找到 ${names.length} 個步驟名`)
  for (const n of names) assert.ok(GUARD_STEPS.includes(n), `workflow 輸出「${n}」，但 GUARD_STEPS 沒有它`)
  // 壞例子：workflow 改了名字、白名單沒跟著改
  assert.ok(![...release.replace('name="標籤與版本檔"', 'name="標籤檢查"').matchAll(/name="([^"]+)"/g)].every(m => GUARD_STEPS.includes(m[1])))
})

// #1892 守門缺口：run: 區塊不得內插 ${{ }}（外部字串一律經 env:）；不准 || true、set +e、continue-on-error。規則本體在 helpers/workflow-model.mjs 的 runProblems。
// 唯一例外（整行精確相等才放行，附理由與至少命中次數）：
const RUN_ALLOW = [
  { line: `ids=$(printf '%s\\n' "$all" | grep -vx "$RUN_ID" | grep -v '^$' || true)`, min: 1, why: '取「其他發版 run 編號」：grep 沒找到（＝沒有別的 run）回 1 是正常，不該讓 guard 紅' },
]
const RUN_MIN = 12
const runCount = job => stepsOf(job).filter(s => typeof s.run === 'string').length
/** run 區塊規則（吃原文；解析不了就回那則失敗訊息） */
const runRule = raw => { const r = loadWorkflow(raw, RELEASE); return r.error ? [r.error] : runProblems(r.wf, { min: RUN_MIN, allow: RUN_ALLOW }) }
/** checkRelease 與 run 區塊規則合併後的訊息（run 裡的 ${{ }} 由 runRule 守） */
const allProblems = src => [...checkRelease(src), ...runRule(src).filter(m => !/^YAML 解析失敗/.test(m))]
const hit = (src, re) => strict(allProblems(src)).some(m => re.test(m))

test('#1892 run: 區塊不內插 ${{ }}、不用 || true／set +e／continue-on-error（白名單：guard 取其他 run 編號那行，至少命中 1 次；run 區塊至少 12 個）', () => {
  assert.deepEqual(runRule(release), [])
  const w = loadWorkflow(release, RELEASE).wf
  assert.ok(runBlocks(w).length >= RUN_MIN, 'run 區塊命中數太少')
  assert.ok([...T(w.doc).matchAll(/^\w+:\s*\$\{\{/gm)].length >= 15, 'env／with 的 ${{ }} 至少 15 處（確認外部值確實走 env:）')
})

test('#1892 壞例子：run 內加 ${{ }}、|| true、set +e、continue-on-error 會紅；白名單那行被改掉或拿掉會紅；env: 與註解裡的不算', () => {
  const has = (src, re) => strict(runRule(src)).some(m => re.test(m))
  const sub = (from, to) => { assert.ok(release.includes(from), `壞例子替換目標不存在：${from}`); return release.replace(from, () => to) }
  const anchor = '          set -euo pipefail\n'
  assert.ok(has(sub(anchor, `${anchor}          echo "\${{ github.ref_name }}"\n`), /\$\{\{/))
  assert.ok(has(sub(anchor, `${anchor}          npm test || true\n`), /\|\| true/))
  assert.ok(has(sub(anchor, `${anchor}          npm test ||true\n`), /\|\| true/))
  assert.ok(has(sub(anchor, `${anchor}          set +e\n`), /set \+e/))
  assert.ok(has(sub('    timeout-minutes:', '    continue-on-error: true\n    timeout-minutes:'), /continue-on-error/))
  // 白名單是整行相等：多接一段、換成別的 || true、拿掉 || true 都不放行
  assert.ok(has(sub("grep -v '^$' || true)", "grep -v '^$' || true); npm test || true"), /\|\| true/))
  assert.ok(has(sub("grep -v '^$' || true)", "grep -v '^x$' || true)"), /\|\| true/))
  assert.ok(has(sub("grep -v '^$' || true)", "grep -v '^$')"), /白名單/))
  // 二審補：run 內文「空白＋#」之後藏的東西、|| 換行接 true、set +eu／set +o errexit、|2 縮排指示符都要抓到
  assert.ok(has(sub(anchor, `${anchor}          echo "x #"; echo \${{ github.ref_name }}\n`), /\$\{\{/))
  assert.ok(has(sub(anchor, `${anchor}          echo "b #1"; npm test || true\n`), /\|\| true/))
  assert.ok(has(sub(anchor, `${anchor}          npm test ||\n            true\n`), /\|\| true/))
  assert.ok(has(sub(anchor, `${anchor}          set +eu\n`), /set \+e/))
  assert.ok(has(sub(anchor, `${anchor}          set +o errexit\n`), /set \+e/))
  assert.equal(runBlocks(loadWorkflow('jobs:\n  a:\n    steps:\n      - run: |2\n            echo hi\n', RELEASE).wf).length, 1, '|2 縮排指示符的 run 區塊要抓得到')
  // 不誤傷：註解裡提到不算
  assert.deepEqual(runRule(`${release}\n# echo "\${{ github.ref_name }}" || true; set +e; continue-on-error\n`), [])
})

// ---- #2022 desktop-sign 的壞例子：每條新規則都要真的會紅 ----
const SIGN_RUN = '          if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then echo "沒有拿到簽章私鑰（environment release 的 secret）" >&2; exit 1; fi\n'
const SIGN_STEP_NAME = '      - name: 驗簽、反向驗證、簽章前後雜湊\n'

test('#2022 壞例子：secret 寫進 run、secret 出現在簽章步驟 env 以外、換名字、多一個 secret 都會紅', () => {
  assert.deepEqual(allProblems(release), [])
  assert.ok(hit(mutate(SIGN_RUN, `${SIGN_RUN}          echo "\${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}"\n`), /run 內不准|secrets 只能在簽章步驟的 env/))
  // 別的步驟（驗簽）的 env 放 secret
  assert.ok(hit(mutate('          BEFORE_SHA: ${{ steps.pre.outputs.sha }}\n', '          BEFORE_SHA: ${{ steps.pre.outputs.sha }}\n          K: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}\n'), /含 secrets 的步驟要剛好 1 個/))
  // 別的 job 用到 TAURI_SIGNING 的 secret，或任何別的 secret
  assert.ok(hit(mutate('          GH_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          node ../release/release-ci.mjs', '          GH_TOKEN: ${{ github.token }}\n          K: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}\n        run: |\n          set -euo pipefail\n          node ../release/release-ci.mjs'), /只有 desktop-sign 的簽章步驟可以|TAURI_SIGNING_\* 只能出現在 desktop-sign/))
  assert.ok(hit(mutate('          INSTALLER: ${{ steps.pre.outputs.name }}\n        run: |\n          set -euo pipefail\n          if [ -z', '          INSTALLER: ${{ steps.pre.outputs.name }}\n          OTHER: ${{ secrets.ASN_X }}\n        run: |\n          set -euo pipefail\n          if [ -z'), /secrets 要剛好是|用到的 secrets/))
  assert.ok(hit(mutate('TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}'), /簽章步驟的 env: 缺 TAURI_SIGNING_PRIVATE_KEY_PASSWORD/))
  // 私鑰放在命令列參數
  assert.ok(hit(mutate('tauri.js signer sign "$INSTALLER"', 'tauri.js signer sign -k "$TAURI_SIGNING_PRIVATE_KEY" "$INSTALLER"'), /命令列參數/))
})

test('#2022 壞例子：environment 掛到 desktop／別的 job、desktop-sign 少了或改值、權限變大都會紅', () => {
  assert.ok(hit(mutate('    timeout-minutes: 120\n', '    environment: release\n    timeout-minutes: 120\n'), /只有 desktop-sign 可以掛 environment，但 desktop 有/))
  assert.ok(hit(mutate('  site-draft:\n    needs: guard', '  site-draft:\n    environment: release\n    needs: guard'), /只有 desktop-sign 可以掛 environment，但 site-draft 有/))
  assert.ok(hit(mutate('    environment: release\n', ''), /desktop-sign 要剛好有 environment: release/))
  assert.ok(hit(mutate('    environment: release\n', '    environment: staging\n'), /desktop-sign 要剛好有 environment: release/))
  assert.ok(hit(mutate('    environment: release\n    permissions:\n      contents: read\n', '    environment: release\n    permissions:\n      contents: read\n      id-token: write\n'), /job desktop-sign 的 permissions|id-token 只能在 attest|權限只有 contents: read/))
  assert.ok(hit(mutate('    environment: release\n    permissions:\n      contents: read\n', '    environment: release\n    permissions:\n      contents: write\n'), /contents: write|job desktop-sign 的 permissions/))
})

test('#2022 壞例子：pull_request 觸發、desktop-sign 的 needs 少一個、順序顛倒、建 Release 都會紅', () => {
  assert.ok(hit(mutate('on:\n  push:', 'on:\n  pull_request:\n  push:'), /pull_request/))
  assert.ok(hit(mutate('    needs:\n      - desktop\n      - attest\n      - install-check\n    runs-on: ubuntu-24.04\n    timeout-minutes: 20\n    environment', '    needs:\n      - desktop\n      - install-check\n    runs-on: ubuntu-24.04\n    timeout-minutes: 20\n    environment'), /desktop-sign 的 needs/))
  assert.ok(hit(mutate('          test -s "$INSTALLER.sig"\n', '          test -s "$INSTALLER.sig"\n          gh release create v1 "$INSTALLER"\n'), /不建 Release/))
})

test('#2022 壞例子：私鑰落地成檔案時，沒有 chmod 600／沒有 if: always() 的刪除步驟會紅；補齊就放行', () => {
  const write = '          printf \'%s\' "$TAURI_SIGNING_PRIVATE_KEY" > "$RUNNER_TEMP/asn.key"\n'
  const file = mutate(SIGN_RUN, `${SIGN_RUN}${write}`)
  assert.ok(hit(file, /chmod 600/), '沒 chmod 600 要紅')
  assert.ok(hit(file, /if: always\(\) 的刪除步驟/), '沒刪除步驟要紅')
  const chmod = file.replace(write, `${write}          chmod 600 "$RUNNER_TEMP/asn.key"\n`)
  assert.ok(!hit(chmod, /chmod 600/) && hit(chmod, /if: always\(\) 的刪除步驟/))
  const cleanup = '      - name: 刪掉私鑰暫存檔\n        if: always()\n        run: |\n          set -euo pipefail\n          rm -f "$RUNNER_TEMP/asn.key"\n\n'
  // 刪除步驟放在簽章之前（順序錯）：不算數
  const before = chmod.replace('      - name: 簽章（私鑰只在這一步的 env）\n', `${cleanup}      - name: 簽章（私鑰只在這一步的 env）\n`)
  assert.ok(hit(before, /if: always\(\) 的刪除步驟/))
  const ok = chmod.replace(SIGN_STEP_NAME, `${cleanup}${SIGN_STEP_NAME}`)
  assert.deepEqual(strict(checkRelease(ok)).filter(m => /暫存檔/.test(m)), [])
  // 有 always() 但沒有 rm：不算數
  assert.ok(hit(ok.replace('rm -f "$RUNNER_TEMP/asn.key"', 'echo done'), /if: always\(\) 的刪除步驟/))
  // 有 rm 但沒有 always()：不算數
  assert.ok(hit(ok.replace('        if: always()\n        run: |\n          set -euo pipefail\n          rm', '        run: |\n          set -euo pipefail\n          rm'), /if: always\(\) 的刪除步驟/))
})
