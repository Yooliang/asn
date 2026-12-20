import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { secretUsageProblems, allowedSecrets } from '../helpers/workflow-secrets.mjs'
import { loadWorkflow, parseFailure, flowProblems, tagTriggerProblems, topPermsProblems, usesProblems, checkoutProblems, pipefailProblems, runProblems, runBlocks, usesOf, needsOf, permsOf, stepsOf, jobsOf, hasKeyDeep, envNameOf, secretsOf, textOf, sorted, isMap } from '../helpers/workflow-model.mjs'
import { GUARD_STEPS, ALL_JOBS } from '../../../release/notify_status.mjs'
import { BRIDGE_ARCHS, bridgeName, cliName } from '../../../release/linux_latest_lib.mjs'

const root = new URL('../../../', import.meta.url)
const FILE = '.github/workflows/asn-release-linux.yml'
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')

const JOBS_WANT = ['guard', 'linux', 'linux-bridge', 'attest-linux', 'linux-sign', 'linux-publish', 'linux-site-publish', 'notify', 'linux-site-record']
const TABLE = {
  guard: { contents: 'read', actions: 'read' },
  linux: { contents: 'read' },
  'linux-bridge': { contents: 'read' },
  'attest-linux': { contents: 'read', 'id-token': 'write', attestations: 'write' },
  'linux-sign': { contents: 'read' },
  'linux-publish': { contents: 'write' },
  'linux-site-publish': { contents: 'read', actions: 'write' },
  notify: { contents: 'read', issues: 'write' },
  'linux-site-record': { contents: 'read' },
}
const SIGN_JOB = 'linux-sign'
const PUBLISH_JOB = 'linux-publish'
const SITE_JOB = 'linux-site-publish'
const WRITE_RE = /^\s*contents:\s*write\b/
const SIGN_SECRETS = allowedSecrets(FILE).filter(k => k.startsWith('TAURI_'))
const RECORD_JOB = 'linux-site-record'
const SITE_ENV = 'site-publish'
const SITE_APP_KEY = 'ASN_SITE_PUBLISH_APP_KEY'
const SITE_APP_VAR = 'ASN_SITE_PUBLISH_CLIENT_ID'
const SITE_APP_USES = 'actions/create-github-app-token@acaece7d8da19e4b5d04e168913c70a76932682e'
const SITE_APP_WITH = { 'client-id': '${{ vars.ASN_SITE_PUBLISH_CLIENT_ID }}', 'private-key': '${{ secrets.ASN_SITE_PUBLISH_APP_KEY }}', owner: '${{ github.repository_owner }}', repositories: '${{ github.event.repository.name }}', 'permission-contents': 'write' }
const JOB_ENVIRONMENT = { [SIGN_JOB]: 'release', [RECORD_JOB]: 'site-record', [SITE_JOB]: SITE_ENV }
const AUTO_IF = "needs.guard.outputs.auto == 'true'"
const usesKeyFile = t => /signer\s+sign\b[^\n]*\s(?:-f|--private-key-path)\b/.test(t) || /(?:echo|printf|cat)[^\n]*TAURI_SIGNING_PRIVATE_KEY[^\n]*>/.test(t) || /RUNNER_TEMP[^\n]*\.key\b/.test(t)

const checkSign = wf => {
  const bad = []
  const jobs = wf.jobs
  const envCount = [...textOf(wf.doc).matchAll(/^environment\s*:/gm)].length
  if (envCount !== 3) bad.push(`environment 整檔要剛好 3 次，現在是 ${envCount} 次`)
  for (const [jobId, j] of Object.entries(jobs)) {
    const envs = [...textOf(j).matchAll(/^environment\s*:.*$/gm)].map(m => m[0].trim())
    const want = JOB_ENVIRONMENT[jobId]
    if (want) { if (envs.join('|') !== `environment: ${want}` || envNameOf(j) !== want) bad.push(`${jobId} 要剛好有 environment: ${want}，現在是 [${envs.join(' | ')}]`) }
    else if (envs.length) bad.push(`只有 linux-sign 可以掛 environment，但 ${jobId} 有（${envs.join(' | ')}）`)
  }
  for (const [jobId, j] of Object.entries(jobs)) {
    if (jobId === SIGN_JOB) continue
    for (const x of secretsOf(j)) if (!(jobId === RECORD_JOB && x === 'ASN_SITE_RECORD_KEY') && !(jobId === SITE_JOB && x === SITE_APP_KEY)) bad.push(`不准出現 secrets.${x}（只有 linux-sign 的簽章步驟可以）`)
    if (/TAURI_SIGNING/.test(textOf(j))) bad.push(`TAURI_SIGNING_* 只能出現在 linux-sign（${jobId} 有）`)
  }
  const sj = jobs[SIGN_JOB]
  if (sj === undefined) return bad
  const used = secretsOf(sj)
  if (used.join() !== [...SIGN_SECRETS].sort().join()) bad.push(`linux-sign 用到的 secrets 要剛好是 ${SIGN_SECRETS.join('、')}，現在是 [${used.join(', ')}]`)
  const steps = stepsOf(sj).filter(st => /secrets\./.test(textOf(st))) // 含 secrets. 的步驟（別種寫法由 secretUsageProblems 擋）
  if (steps.length !== 1) bad.push(`含 secrets 的步驟要剛好 1 個（簽章），現在是 ${steps.length} 個`)
  for (const st of steps) {
    for (const [k, v] of Object.entries(st)) if (k !== 'env') for (const l of textOf({ [k]: v }).split('\n')) if (/secrets\./.test(l)) bad.push(`secrets 只能在簽章步驟的 env: 底下：${l.trim().slice(0, 60)}`)
    for (const k of SIGN_SECRETS) if (!new RegExp(`^\\$\\{\\{\\s*secrets\\.${k}\\s*\\}\\}$`).test(String(st.env?.[k] ?? ''))) bad.push(`簽章步驟的 env: 缺 ${k}`)
    const t = textOf(st)
    if (!/signer\s+sign\b/.test(t)) bad.push('含 secrets 的步驟要是 tauri signer sign')
    if (/signer\s+sign\b[^\n]*\s(?:-k|--private-key|-p|--password)(?:\s|=)/.test(t)) bad.push('私鑰與密碼不准放在命令列參數（行程列表看得到）；改走環境變數')
  }
  const st = textOf(sj)
  if (usesKeyFile(st)) bad.push('linux-sign 不准用金鑰檔（不 -f、不 --private-key-path、不 echo 寫檔）')
  // 步驟順序：驗簽之後才上傳
  const idx = k => st.indexOf(k)
  const order = ['actions/checkout@', 'npm ci --ignore-scripts', 'name: asn-linux-unsigned', 'sha256sum -c SHA256SUMS.txt', 'signer sign', 'release/ci_verify_sig.mjs', 'name: asn-linux-signed']
  order.forEach((k, i) => { if (idx(k) < 0) bad.push(`linux-sign 缺 ${k}`); else if (i > 0 && idx(order[i - 1]) >= 0 && idx(k) < idx(order[i - 1])) bad.push(`linux-sign 的順序不對：${k} 要在 ${order[i - 1]} 之後`) })
  if (!/persist-credentials:\s*false/.test(st)) bad.push('linux-sign 的 checkout 要 persist-credentials: false')
  // AppImage 自己的驗簽那一行（asn-bridge 也呼叫同一支，只看檔名出現過會漏掉）
  if (!/release\/ci_verify_sig\.mjs [^\n]*--exe "linux-in\/\$APPIMAGE"/.test(st)) bad.push('linux-sign 缺 release/ci_verify_sig.mjs 驗 AppImage')
  const signed = st.slice(Math.max(0, idx('name: asn-linux-signed')))
  if (!/retention-days:\s*14\b/.test(signed)) bad.push('asn-linux-signed 的保留天數要跟 unsigned 一樣是 14')
  if (!/if-no-files-found:\s*error/.test(signed)) bad.push('asn-linux-signed 找不到檔要紅（if-no-files-found: error）')
  if (/contents:\s*write|write-all|id-token|attestations/.test(st)) bad.push('linux-sign 的權限只有 contents: read')
  if (needsOf(sj).slice().sort().join() !== 'attest-linux,linux') bad.push('linux-sign 的 needs 要剛好是 linux、attest-linux')
  if (/gh release|create-release|action-gh-release|site_official\/public|firebase/.test(st)) bad.push('linux-sign 不建 Release、不動官網')
  if (!/files=\(ASN_\*_amd64\.AppImage\)/.test(st) || !/\[ "\$\{#files\[@\]\}" -ne 1 \]; then[^\n]*exit 1/.test(st)) bad.push('linux-sign 要檢查 AppImage 剛好 1 個（0 個或多個都要失敗並說明）')
  if (/\.deb\b/.test(st)) bad.push('linux-sign 只簽 AppImage，不碰 deb')
  return bad
}

/** #2022 ③④ linux-publish（休眠發佈 job）的專屬規則（#2795）：開關、needs、權限、無 environment／secrets／job 層 env、不推 main 不觸發 workflow、步驟順序與 artifact 名稱；回違規訊息陣列 */
const checkPublish = wf => {
  const bad = []
  const pj = wf.jobs[PUBLISH_JOB]
  if (pj === undefined) return bad
  if (pj.if !== "vars.ASN_CI_PUBLISH == 'true'") bad.push(`linux-publish 的 if 要剛好是 vars.ASN_CI_PUBLISH == 'true'，現在是 ${pj.if}`)
  if (needsOf(pj).join() !== 'linux-sign') bad.push('linux-publish 的 needs 要剛好是 linux-sign')
  if (sorted(permsOf(pj) ?? {}) !== 'contents: write') bad.push('linux-publish 的權限只有 contents: write')
  const t = textOf(pj)
  if (/^\s*environment\s*:/m.test(t)) bad.push('linux-publish 不准掛 environment')
  if (/secrets(?:\.|:)/.test(t)) bad.push('linux-publish 不准用 secrets（只用 github.token）')
  if (pj.env !== undefined) bad.push('linux-publish 不准 job 層 env（環境變數只放在需要的那一步）')
  const steps = stepsOf(pj)
  const isCheckout = s => /^actions\/checkout@/.test(s.uses ?? '')
  // 取最新 main 的網站檔，且不留憑證：同一個 checkout 步驟要同時有 ref: main 與 persist-credentials: false
  if (!steps.some(s => isCheckout(s) && isMap(s.with) && s.with.ref === 'main' && s.with['persist-credentials'] === 'false')) bad.push('linux-publish 的 checkout 要 ref: main 與 persist-credentials: false')
  if (/git\s+push|workflow\s+run/.test(t)) bad.push('linux-publish 不准 git push、不准觸發 workflow（官網部署是 2022-5）')
  // 步驟順序：checkout → setup-node → 下載已簽章 → 下載未簽章 → 附加到 Release 並產官網檔 → 上傳官網檔
  const order = [
    ['uses: actions/checkout@', isCheckout],
    ['uses: actions/setup-node@', s => /^actions\/setup-node@/.test(s.uses ?? '')],
    ['name: asn-linux-signed', s => s.with?.name === 'asn-linux-signed'],
    ['name: asn-linux-unsigned', s => s.with?.name === 'asn-linux-unsigned'],
    ['release/ci_linux_publish.mjs', s => typeof s.run === 'string' && s.run.includes('release/ci_linux_publish.mjs')],
    ['name: asn-linux-site-files', s => s.with?.name === 'asn-linux-site-files'],
  ]
  const at = order.map(([, pred]) => steps.findIndex(pred))
  at.forEach((p, i) => { if (p < 0) bad.push(`linux-publish 缺 ${order[i][0]}`); else if (i > 0 && at[i - 1] >= 0 && p < at[i - 1]) bad.push(`linux-publish 的順序不對：${order[i][0]} 要在 ${order[i - 1][0]} 之後`) })
  if (String(steps.find(s => s.with?.name === 'asn-linux-site-files')?.with?.['retention-days']) !== '14') bad.push('asn-linux-site-files 的保留天數要是 14')
  return bad
}

const checkSitePublish = wf => {
  const bad = [], jobs = wf.jobs, sj = jobs[SITE_JOB]
  for (const [id, j] of Object.entries(jobs)) if (id !== SITE_JOB && /workflow\s+run/.test(textOf(j))) bad.push(`只有 ${SITE_JOB} 可以觸發 workflow，但 ${id} 有`)
  if (hasKeyDeep(wf.doc, 'workflow_call') || hasKeyDeep(wf.doc, 'pull_request_target')) bad.push('不准 workflow_call、pull_request_target（不能被別的 workflow 或 PR 事件觸發）')
  if (sj === undefined) return bad
  if (sj.if !== "vars.ASN_CI_PUBLISH == 'true'") bad.push("linux-site-publish 的 if 要剛好是 vars.ASN_CI_PUBLISH == 'true'")
  if (needsOf(sj).join() !== 'linux-publish') bad.push('linux-site-publish 的 needs 要剛好是 linux-publish')
  if (sorted(permsOf(sj) ?? {}) !== 'actions: write, contents: read') bad.push('linux-site-publish 的權限要剛好是 actions: write、contents: read')
  const t = textOf(sj)
  if (/secrets\s*:/.test(t) || sj.env !== undefined) bad.push('linux-site-publish 不准 secrets: 區塊、job 層 env')
  if (!(t.split('\n').filter(l => /^environment\s*:/.test(l)).join('|') === `environment: ${SITE_ENV}` && envNameOf(sj) === SITE_ENV)) bad.push(`linux-site-publish 要剛好有 environment: ${SITE_ENV}`)
  const steps = stepsOf(sj)
  const appSteps = steps.filter(st => /create-github-app-token/.test(textOf(st)))
  if (appSteps.length !== 1) bad.push(`linux-site-publish 要剛好 1 個 create-github-app-token 步驟，現在是 ${appSteps.length} 個`)
  const secretSteps = steps.filter(st => /secrets\./.test(textOf(st)))
  if (secretSteps.length !== 1 || secretSteps[0] !== appSteps[0]) bad.push(`linux-site-publish 含 secrets 的步驟要剛好 1 個，而且是產短效 token 那一步，現在是 ${secretSteps.length} 個`)
  if (secretsOf(sj).join() !== SITE_APP_KEY) bad.push(`linux-site-publish 用到的 secrets 要剛好是 ${SITE_APP_KEY}，現在是 [${secretsOf(sj).join(', ')}]`)
  const varNames = [...new Set([...t.matchAll(/\bvars\.([A-Za-z0-9_]+)/g)].map(m => m[1]))].sort().join()
  if (varNames !== ['ASN_CI_PUBLISH', SITE_APP_VAR].sort().join()) bad.push(`linux-site-publish 用到的 vars 要剛好是 ASN_CI_PUBLISH、${SITE_APP_VAR}，現在是 [${varNames}]`)
  const app = appSteps[0]
  if (app !== undefined) {
    if (app.id !== 'app') bad.push('linux-site-publish 的產短效 token 步驟要 id: app')
    if (app.uses !== SITE_APP_USES) bad.push(`linux-site-publish 的 create-github-app-token 要釘完整 commit SHA：${SITE_APP_USES}`)
    const wk = o => JSON.stringify(Object.entries(isMap(o) ? o : {}).sort(([a], [b]) => (a < b ? -1 : 1)))
    if (wk(app.with) !== wk(SITE_APP_WITH)) bad.push('linux-site-publish 的 create-github-app-token 的 with: 要剛好是 client-id、private-key、owner、repositories（限本 repo）、permission-contents: write')
    for (const k of Object.keys(app)) if (!['name', 'id', 'uses', 'with'].includes(k)) bad.push(`linux-site-publish 的產短效 token 步驟不准有 ${k}（不放 env、run、if）`)
  }
  const pushStep = steps.find(s => typeof s.run === 'string' && s.run.includes('release/ci_linux_site_push.mjs'))
  const trigStep = steps.find(s => typeof s.run === 'string' && /\bworkflow\s+run\b/.test(s.run))
  if (!(pushStep && isMap(pushStep.env) && /^\$\{\{\s*steps\.app\.outputs\.token\s*\}\}$/.test(String(pushStep.env.GH_TOKEN)))) bad.push('linux-site-publish 的推送步驟 GH_TOKEN 要是 steps.app.outputs.token')
  if (!(trigStep && isMap(trigStep.env) && /^\$\{\{\s*github\.token\s*\}\}$/.test(String(trigStep.env.GH_TOKEN)))) bad.push('linux-site-publish 的觸發步驟 GH_TOKEN 要是 github.token')
  if ([...t.matchAll(/steps\.app\.outputs\.token/g)].length !== 1) bad.push('linux-site-publish 的短效 token 只准傳給推送那一步，且只傳一次')
  if ([...t.matchAll(/github\.token/g)].length !== 1) bad.push('linux-site-publish 的 github.token 只准用在觸發步驟，且只用一次')
  for (const [id, j] of Object.entries(jobs)) if (id !== SITE_JOB && /create-github-app-token|ASN_SITE_PUBLISH|steps\.app\.outputs/.test(textOf(j))) bad.push(`${id} 不准碰 linux-site-publish 的 App token、secret 或 variable`)
  const isCheckout = s => /^actions\/checkout@/.test(s.uses ?? '')
  if (!steps.some(s => isCheckout(s) && isMap(s.with) && s.with.ref === 'main' && s.with['persist-credentials'] === 'false')) bad.push('linux-site-publish 的 checkout 要 ref: main 與 persist-credentials: false')
  const gw = steps.filter(s => typeof s.run === 'string').flatMap(s => s.run.match(/gh\s+workflow\s+run[^\n]*/g) ?? [])
  if (gw.join('|') !== 'gh workflow run site-deploy.yml --ref main') bad.push('linux-site-publish 只准一個 gh workflow run site-deploy.yml --ref main')
  if (/git\s+(?:push|tag|commit)|--force|--tags|site_official\/public/.test(t)) bad.push('linux-site-publish 的 workflow 不准 git push／tag／commit／強推，也不自己動 site 檔（推送只在腳本裡）')
  const runHas = str => s => typeof s.run === 'string' && s.run.includes(str)
  const order = [
    ['uses: actions/checkout@', isCheckout],
    ['uses: actions/setup-node@', s => /^actions\/setup-node@/.test(s.uses ?? '')],
    ['name: asn-linux-site-files', s => s.with?.name === 'asn-linux-site-files'],
    ['uses: actions/create-github-app-token@', s => /^actions\/create-github-app-token@/.test(s.uses ?? '')],
    ['release/ci_linux_site_push.mjs --version "$VERSION" --files linux-site-in', runHas('release/ci_linux_site_push.mjs --version "$VERSION" --files linux-site-in')],
    ['gh workflow run', runHas('gh workflow run')],
  ]
  const at = order.map(([, pred]) => steps.findIndex(pred))
  at.forEach((p, i) => { if (p < 0) bad.push(`linux-site-publish 缺 ${order[i][0]}`); else if (i > 0 && at[i - 1] >= 0 && p < at[i - 1]) bad.push(`linux-site-publish 的順序不對：${order[i][0]} 要在 ${order[i - 1][0]} 之後`) })
  return bad
}

/** #2863 無視窗橋（asn-bridge）：自己的 job 建兩個架構；attest-linux 只照預期檔名併進未簽章包；之後的來源證明、簽章、驗簽、上傳兩個架構缺一不可；回違規訊息陣列 */
const BRIDGE_JOB = 'linux-bridge'
const checkBridge = wf => {
  const bad = [], jobs = wf.jobs
  const bj = jobs[BRIDGE_JOB] ?? {}, aj = jobs['attest-linux'] ?? {}
  const runs = id => stepsOf(jobs[id] ?? {}).map(s => s.run ?? '').join('\n')
  const has = (text, line) => text.split('\n').some(l => l.trim() === line)
  const uploadOf = (job, name) => stepsOf(job).find(s => /^actions\/upload-artifact@/.test(s.uses ?? '') && s.with?.name === name)?.with
  const build = runs(BRIDGE_JOB), merge = runs('attest-linux')
  const attested = String(stepsOf(aj).find(s => /^actions\/attest-build-provenance@/.test(s.uses ?? ''))?.with?.['subject-path'] ?? '')
  const signed = String(uploadOf(jobs[SIGN_JOB] ?? {}, 'asn-linux-signed')?.path ?? '')
  const sign = runs(SIGN_JOB)
  if (bj.if !== AUTO_IF || needsOf(bj).join() !== 'guard') bad.push('linux-bridge 要依賴 guard 並看自動發版開關')
  if (bj.environment !== undefined || bj.env !== undefined || /secrets\./.test(textOf(bj))) bad.push('linux-bridge 不准 environment、secrets、job 層 env')
  if (sorted(permsOf(bj) ?? {}) !== 'contents: read') bad.push('linux-bridge 的權限只有 contents: read')
  if (!has(String(stepsOf(bj).map(s => s.env?.VERSION ?? '').join('\n')), '${{ needs.guard.outputs.version }}') || !build.includes('if [ "$got" != "asn-bridge $VERSION" ]; then')) bad.push('linux-bridge 要實跑 x86_64 的 --version 對 guard 的版本')
  const bu = uploadOf(bj, 'asn-bridge-unsigned')
  if (!bu || bu['if-no-files-found'] !== 'error' || String(bu['retention-days']) !== '14') bad.push('linux-bridge 要上傳 asn-bridge-unsigned（找不到檔就紅、保留 14 天）')
  if (stepsOf(bj).filter(s => /^actions\/upload-artifact@/.test(s.uses ?? '')).length !== 1) bad.push('linux-bridge 只准上傳一包')
  if (!/"\$venv\/bin\/pip" install --require-hashes --no-deps --only-binary=:all: -r "\$GITHUB_WORKSPACE\/ci\/ziglang-requirements\.txt"/.test(build)) bad.push('zig 要用雜湊鎖定安裝（--require-hashes）')
  if (!/^cargo install cargo-zigbuild --locked --version \d+\.\d+\.\d+$/m.test(build)) bad.push('cargo-zigbuild 要釘版本並 --locked')
  for (const [id, j] of Object.entries(jobs)) if (id !== BRIDGE_JOB && /zigbuild|ziglang|zig-venv|build:linux-bridge|-unknown-linux-musl|cargo\s+install/.test(textOf(j))) bad.push(`${id} 不准裝橋的建置工具或建橋`)
  const dl = name => stepsOf(aj).find(s => /^actions\/download-artifact@/.test(s.uses ?? '') && s.with?.name === name)?.with?.path
  if (dl('asn-linux-installers') !== 'linux-in' || dl('asn-bridge-unsigned') !== 'bridge-in') bad.push('attest-linux 要把兩包下載到不同資料夾（橋那一包在 bridge-in）')
  if (/bridge-in\/\*|bridge-in\/\.(?:\s|$)|cp\s+-r/m.test(merge) || (merge.match(/^\s*cp\s.*$/gm) ?? []).map(l => l.trim()).join('|') !== 'cp "../bridge-in/$bridge" "$bridge"') bad.push('合併只准照預期檔名一個一個取（不准整包複製）')
  const steps = ['line=$(awk -v n="$bridge" \'$2 == n\' ../bridge-in/SHA256SUMS.txt)', '(cd ../bridge-in && printf \'%s\\n\' "$line" | sha256sum -c --strict -)', 'if [ -e "$bridge" ]; then echo "安裝檔那一包已經有 $bridge：不覆蓋" >&2; exit 1; fi', 'cp "../bridge-in/$bridge" "$bridge"']
  const at = steps.map(l => merge.split('\n').findIndex(x => x.trim() === l))
  if (at.some((p, i) => p < 0 || (i > 0 && p < at[i - 1]))) bad.push('合併要依序：取雜湊行、核對、確認不覆蓋、複製')
  const au = uploadOf(aj, 'asn-linux-unsigned')
  if (!au || au.path !== 'linux-in/*' || au['if-no-files-found'] !== 'error' || String(au['retention-days']) !== '14') bad.push('attest-linux 要上傳合併後的 asn-linux-unsigned')
  const order = stepsOf(aj).map(s => s.uses?.split('@')[0] ?? 'run').join(',')
  if (order !== 'actions/download-artifact,actions/download-artifact,run,actions/attest-build-provenance,actions/upload-artifact') bad.push('attest-linux 的順序要是：下載兩包、合併、來源證明、上傳')
  for (const [id, j] of Object.entries(jobs)) if (id !== 'attest-linux' && uploadOf(j, 'asn-linux-unsigned')) bad.push(`只有 attest-linux 可以上傳 asn-linux-unsigned（${id} 有）`)
  for (const arch of BRIDGE_ARCHS) {
    const ARCH = arch.toUpperCase()
    const out = arch === 'x86_64' ? 'asn-bridge' : `asn-bridge-${arch}`
    const asset = bridgeName('*', arch)
    if (!has(build, `npm run build:linux-bridge -- --target ${arch}-unknown-linux-musl`)) bad.push(`${arch}：linux-bridge 沒有建 asn-bridge`)
    if (!has(build, `cp src-tauri/target/linux/${out} "$out/${bridgeName('${VERSION}', arch)}"`)) bad.push(`${arch}：asn-bridge 沒有收進成品資料夾`)
    if (!has(merge, `for bridge in ${[bridgeName, cliName].flatMap(n => BRIDGE_ARCHS.map(a => n('${version}', a))).join(' ')}; do`)) bad.push(`${arch}：asn-bridge 沒有併進未簽章包`)
    if (!has(attested, `linux-in/${asset}`)) bad.push(`${arch}：asn-bridge 沒有來源證明`)
    if (!has(sign, `for bridge in ${BRIDGE_ARCHS.map(a => `"$BRIDGE_${a.toUpperCase()}"`).join(' ')}; do`)) bad.push(`${arch}：asn-bridge 沒有簽章`)
    if (!has(sign, `node release/ci_verify_sig.mjs --conf app/src-tauri/tauri.conf.json --exe "linux-in/$BRIDGE_${ARCH}" --before-sha "$BEFORE_SHA_${ARCH}"`)) bad.push(`${arch}：asn-bridge 簽完沒有驗簽`)
    for (const p of [`linux-in/${asset}`, `linux-in/${asset}.sig`]) if (!has(signed, p)) bad.push(`${arch}：asn-linux-signed 少了 ${p}`)
  }
  if (!has(sign, `for arch in ${BRIDGE_ARCHS.join(' ')}; do`) || !sign.includes('if [ ! -s "$bridge" ]; then echo "缺 $bridge" >&2; exit 1; fi')) bad.push('linux-sign 要先確認兩個 asn-bridge 都在')
  if (!has(sign, 'node ../app/node_modules/@tauri-apps/cli/tauri.js signer sign "$bridge" > /dev/null') || !has(sign, 'test -s "$bridge.sig"')) bad.push('asn-bridge 沒有簽章：簽章迴圈要用同一支 tauri signer 並確認 .sig 不是空的')
  return bad
}

// #1892 守門缺口：run: 區塊不得內插 ${{ }}（外部字串一律經 env:）；不准 || true、set +e、continue-on-error。
// 唯一例外（整行精確相等才放行，附理由與至少命中次數）：
const RUN_ALLOW = [
  { line: `ids=$(printf '%s\\n' "$all" | grep -vx "$RUN_ID" | grep -v '^$' || true)`, min: 1, why: '取「其他發版 run 編號」：grep 沒找到（＝沒有別的 run）回 1 是正常，不該讓 guard 紅' },
]
const RUN_MIN = 15

/** 回違規訊息陣列，空陣列＝通過 */
export const checkLinux = raw => {
  const bad = [...secretUsageProblems(raw, allowedSecrets(FILE))]
  const { wf, error } = loadWorkflow(raw, FILE)
  if (error) return [...bad, error]
  bad.push(...flowProblems(wf), ...tagTriggerProblems(wf, 'linux-v*.*.*'))
  const all = textOf(wf.doc)
  if (/workflow_dispatch/.test(all)) bad.push('不准 workflow_dispatch')
  if (/secrets\s*:\s*inherit/.test(all)) bad.push('不准 secrets: inherit')
  if (/write-all/.test(all)) bad.push('不准 write-all')
  bad.push(...topPermsProblems(wf))
  if (/\bset\s+-[A-Za-z]*x/.test(all)) bad.push('不准 set -x')
  const jobs = wf.jobs
  if (Object.keys(jobs).join() !== JOBS_WANT.join()) bad.push(`job 清單不對：[${Object.keys(jobs).join(', ')}]`)
  const writeLines = t => t.split('\n').filter(l => WRITE_RE.test(l)).length
  for (let i = writeLines(all) - writeLines(textOf(jobs[PUBLISH_JOB] ?? {})); i > 0; i--) bad.push('不准 contents: write（只有 linux-publish 可以）')
  for (const jobId of JOBS_WANT) {
    const j = jobs[jobId]
    if (j === undefined) continue
    const p = permsOf(j)
    if (!p || sorted(p) !== sorted(TABLE[jobId])) bad.push(`job ${jobId} 的 permissions 要是 {${sorted(TABLE[jobId])}}`)
    if (!/^\d+$/.test(String(j['timeout-minutes'] ?? ''))) bad.push(`job ${jobId} 缺 timeout-minutes`)
  }
  for (const [k, only] of [['id-token', 'attest-linux'], ['attestations', 'attest-linux'], ['issues', 'notify']]) {
    for (const [jobId, j] of Object.entries(jobs)) if (jobId !== only && new RegExp(`^${k}:`, 'm').test(textOf(j))) bad.push(`${k} 只能在 ${only}，但 ${jobId} 有`)
  }
  // actions：guard 只准 read、write 只准 linux-site-publish（其餘 job 一律不准有）
  for (const [jobId, j] of Object.entries(jobs)) for (const m of textOf(j).matchAll(/^actions:\s*(\S+)/gm)) if (!(jobId === 'guard' && m[1] === 'read') && !(jobId === SITE_JOB && m[1] === 'write')) bad.push(`actions: ${m[1]} 不准出現在 ${jobId}（guard 只准 read、write 只准 ${SITE_JOB}）`)
  bad.push(...usesProblems(wf), ...checkoutProblems(wf, 4))
  // 下游看 auto、順序
  if (jobs.linux !== undefined && jobs.linux.if !== AUTO_IF) bad.push(`job linux 要有 if: ${AUTO_IF}`)
  if (jobs.linux !== undefined && needsOf(jobs.linux).join() !== 'guard') bad.push('linux 只能依賴 guard')
  if (jobs['attest-linux'] !== undefined && needsOf(jobs['attest-linux']).join() !== 'linux,linux-bridge') bad.push('attest-linux 要在 linux 與 linux-bridge 之後')
  if (jobs.notify !== undefined) {
    if (jobs.notify.if !== 'always()') bad.push('notify 要有 if: always()')
    for (const j of ['guard', 'linux', 'linux-bridge', 'attest-linux']) if (!needsOf(jobs.notify).includes(j)) bad.push(`notify 的 needs 缺 ${j}`)
    // 比照電腦版 desktop-sign：linux-sign 刻意不接進通知
    if (needsOf(jobs.notify).includes(SIGN_JOB)) bad.push('notify 不接 linux-sign（notify_status 還不認得它）')
    for (const j of [PUBLISH_JOB, SITE_JOB]) if (needsOf(jobs.notify).includes(j)) bad.push(`notify 不接 ${j}（比照 desktop-publish）`)
  }
  bad.push(...checkSign(wf), ...checkPublish(wf), ...checkSitePublish(wf), ...checkBridge(wf))
  const g = jobs.guard ?? {}
  const gt = textOf(g)
  if (!/ASN_RELEASE_AUTO:\s*\$\{\{\s*vars\.ASN_RELEASE_AUTO\s*\}\}/.test(gt)) bad.push('guard 要從 vars.ASN_RELEASE_AUTO 讀開關')
  if (!gt.includes('[ "${ASN_RELEASE_AUTO:-}" = "true" ]')) bad.push('開關判斷要是「恰為 true」')
  if (!/^\$\{\{\s*steps\.auto\.outputs\.auto\s*\}\}$/.test(String(g.outputs?.auto ?? ''))) bad.push('guard 要輸出 auto')
  if (!gt.includes('release/tag_check.mjs "$TAG" --prefix linux-v')) bad.push('guard 要用 tag_check --prefix linux-v 檢查 linux-v 標籤本身')
  if (!gt.includes('workflows/asn-release-linux.yml/runs')) bad.push('「別的 run 在跑」要查 asn-release-linux.yml')
  if (/releaseState|github_release/.test(gt)) bad.push('guard 不准擋已公開的同版 Release（Linux 檔會附加到同一個 Release）')
  // rust-cache 不寫快取
  const rc = stepsOf(jobs.linux).find(s => /^Swatinem\/rust-cache@/.test(s.uses ?? ''))
  if (!rc || rc.with?.['save-if'] !== 'false') bad.push('rust-cache 要 save-if: false')
  // 只收 deb 與 AppImage、SHA256SUMS、上傳 artifact
  const lt = textOf(jobs.linux)
  if (!/name:\s*asn-linux-installers/.test(lt) || !/if-no-files-found:\s*error/.test(lt) || !/retention-days:\s*14/.test(lt)) bad.push('linux 要上傳 asn-linux-installers（找不到檔就紅、保留 14 天）')
  if (!lt.includes('sha256sum -- *.deb *.AppImage > SHA256SUMS.txt')) bad.push('linux 要產 SHA256SUMS.txt（檔名不帶路徑）')
  if ((textOf(jobs['attest-linux']).match(/^\s*sha256sum -c SHA256SUMS\.txt$/gm) ?? []).length !== 2) bad.push('attest-linux 要核對 SHA256SUMS.txt（合併前後各一次）')
  bad.push(...pipefailProblems(wf))
  return bad
}

const wf = read(FILE)
const flagged = (src, re) => {
  const p = checkLinux(src)
  assert.equal(parseFailure(p), undefined, '壞例子本身要是合法的 YAML（否則只是被解析失敗擋下，沒測到那條規則）')
  return p.some(m => re.test(m))
}
const mutate = (from, to) => { assert.ok(wf.includes(from), `壞例子替換目標不存在：${from}`); return wf.replace(from, to) }

test('Linux 發版 workflow 通過全部守門；job 與順序正確', () => {
  assert.ok(wf.length > 3000)
  assert.deepEqual(Object.keys(jobsOf(wf)), JOBS_WANT)
  assert.deepEqual(checkLinux(wf), [])
})

test('1 只吃 linux-v 標籤：壞例子（加 workflow_dispatch／branches／改標籤規則／多一條）會紅', () => {
  assert.ok(flagged(mutate('on:\n  push:', 'on:\n  workflow_dispatch:\n  push:'), /workflow_dispatch|只能有 push/))
  assert.ok(flagged(mutate("      - 'linux-v*.*.*'", "      - 'v*.*.*'"), /標籤規則只能是/))
  assert.ok(flagged(mutate("      - 'linux-v*.*.*'", "      - 'linux-v*.*.*'\n      - '*'"), /標籤規則只能是/))
  assert.ok(flagged(mutate('    tags:\n', '    branches:\n      - main\n    tags:\n'), /只能有 tags/))
})

test('2 secrets／environment：別的 job 加 secret 或 environment、linux-sign 多一個 secret 都會紅，註解與 GITHUB_TOKEN 不算', () => {
  assert.ok(flagged(mutate('          RUN_ID: ${{ github.run_id }}', '          RUN_ID: ${{ github.run_id }}\n          X: ${{ secrets.ASN_X }}'), /secrets\./))
  // 別的 job（linux、notify）加那兩個 TAURI secret 也紅
  assert.ok(flagged(mutate("          ASN_SHIPPING_BUILD: '1'", "          ASN_SHIPPING_BUILD: '1'\n          TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}"), /只有 linux-sign|TAURI_SIGNING_\* 只能/))
  assert.ok(flagged(mutate('          GUARD_STEP: ${{ needs.guard.outputs.failed_step }}', '          GUARD_STEP: ${{ needs.guard.outputs.failed_step }}\n          TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}'), /只有 linux-sign|TAURI_SIGNING_\* 只能/))
  // 別的 job 掛 environment 紅（linux、notify）
  assert.ok(flagged(mutate('    timeout-minutes: 90\n', '    environment: release\n    timeout-minutes: 90\n'), /environment/))
  assert.ok(flagged(mutate('    if: always()\n', '    if: always()\n    environment: release\n'), /只有 linux-sign 可以掛 environment|剛好 1 次/))
  // linux-sign 的 environment 值不是 release 紅
  assert.ok(flagged(mutate('    environment: release\n', '    environment: staging\n'), /environment: release/))
  // linux-sign 多一個別的 secret 紅
  assert.ok(flagged(mutate('          APPIMAGE: ${{ steps.pre.outputs.name }}\n        run: |\n          set -euo pipefail\n          if [ -z', '          APPIMAGE: ${{ steps.pre.outputs.name }}\n          X: ${{ secrets.ASN_X }}\n        run: |\n          set -euo pipefail\n          if [ -z'), /不准引用 secrets\.ASN_X|要剛好是/))
  assert.ok(flagged(`${wf}\n    secrets: inherit\n`, /inherit/))
  assert.ok(!flagged(`${wf}\n# secrets.ASN_X environment: release\n`, /secrets|environment/))
  assert.ok(!flagged(mutate('GH_TOKEN: ${{ github.token }}', 'GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}'), /secrets\./))
})

test('2b linux-sign 的專屬規則：secret 只在簽章步驟 env、不用金鑰檔、needs／權限／步驟順序／上傳／AppImage 剛好 1 個；壞例子會紅', () => {
  assert.deepEqual(checkSign(loadWorkflow(wf, FILE).wf), [])
  const has = flagged
  assert.ok(has(mutate('          test -s "$APPIMAGE.sig"', '          echo "${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}" > /dev/null\n          test -s "$APPIMAGE.sig"'), /只能在簽章步驟的 env/))
  assert.ok(has(mutate('signer sign "$APPIMAGE" > /dev/null', 'signer sign -f key.txt "$APPIMAGE" > /dev/null'), /金鑰檔/))
  assert.ok(has(mutate('signer sign "$APPIMAGE" > /dev/null', 'signer sign -k abc "$APPIMAGE" > /dev/null'), /命令列參數/))
  assert.ok(has(mutate('    environment: release\n    permissions:\n      contents: read', '    environment: release\n    permissions:\n      contents: write'), /linux-sign 的權限|job linux-sign 的 permissions/))
  assert.ok(has(mutate('      - linux\n      - attest-linux\n    runs-on', '      - linux\n    runs-on'), /linux-sign 的 needs/))
  assert.ok(has(mutate('          npm ci --ignore-scripts\n', '          npm ci\n'), /缺 npm ci --ignore-scripts/))
  assert.ok(has(mutate('name: asn-linux-signed', 'name: asn-linux-unsigned'), /缺 name: asn-linux-signed|順序不對/))
  assert.ok(has(mutate('          retention-days: 14\n          overwrite: true\n\n  linux-site-publish:', '          retention-days: 90\n          overwrite: true\n\n  linux-site-publish:'), /保留天數/))
  assert.ok(has(mutate('release/ci_verify_sig.mjs', 'release/other.mjs'), /缺 release\/ci_verify_sig/))
  assert.ok(has(mutate('          test -s "$APPIMAGE.sig"', '          test -s "$APPIMAGE.sig"\n          gh release create x'), /不建 Release/))
  assert.ok(has(mutate('      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0\n        with:\n          persist-credentials: false\n\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0\n        with:\n          node-version: \'22\'\n          cache: npm\n          cache-dependency-path: app/package-lock.json\n\n      - name: 安裝 tauri cli', '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0\n        with:\n          fetch-depth: 1\n\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0\n        with:\n          node-version: \'22\'\n          cache: npm\n          cache-dependency-path: app/package-lock.json\n\n      - name: 安裝 tauri cli'), /persist-credentials/))
  assert.ok(has(mutate('          if [ "${#files[@]}" -ne 1 ]; then echo "AppImage 要剛好一個，實際 ${#files[@]} 個" >&2; exit 1; fi\n', ''), /AppImage 剛好 1 個/))
  assert.ok(has(mutate('      - attest-linux\n    if: always()', '      - attest-linux\n      - linux-sign\n    if: always()'), /notify 不接 linux-sign/))
  assert.ok(has(mutate('on:\n  push:', 'on:\n  pull_request:\n  push:'), /只能有 push/))
})

test('2c linux-publish 的專屬規則：休眠開關、needs、權限、無 environment／secrets／job 層 env、不推 main、步驟順序與 artifact 名稱；壞例子會紅', () => {
  const w = loadWorkflow(wf, FILE).wf
  assert.deepEqual(checkPublish(w), [])
  assert.equal([...textOf(w.doc).matchAll(/^\s*contents:\s*write\b/gm)].length, 1, '整檔 contents: write 剛好 1 次（只有 linux-publish）')
  const IF = "    if: vars.ASN_CI_PUBLISH == 'true'\n"
  assert.ok(flagged(mutate(IF, "    if: vars.ASN_CI_PUBLISH != 'false'\n"), /linux-publish 的 if/))
  assert.ok(flagged(mutate(IF, ''), /linux-publish 的 if/))
  assert.ok(flagged(mutate('    needs: linux-sign\n    if: vars', '    needs: linux\n    if: vars'), /linux-publish 的 needs/))
  assert.ok(flagged(mutate('    timeout-minutes: 90\n    permissions:\n      contents: read', '    timeout-minutes: 90\n    permissions:\n      contents: write'), /不准 contents: write/))
  assert.ok(flagged(mutate(IF, `${IF}    environment: release\n`), /linux-publish 不准掛 environment/))
  assert.ok(flagged(mutate('前提不成立就在上傳前停下）\n        env:\n          GH_TOKEN: ${{ github.token }}\n          TAG:', '前提不成立就在上傳前停下）\n        env:\n          GH_TOKEN: ${{ github.token }}\n          X: ${{ secrets.ASN_X }}\n          TAG:'), /linux-publish 不准用 secrets/))
  assert.ok(flagged(mutate(IF, `${IF}    env:\n      X: y\n`), /job 層 env/))
  assert.ok(flagged(mutate('on:\n  push:', 'on:\n  pull_request:\n  push:'), /只能有 push/))
  assert.ok(flagged(mutate('name: asn-linux-signed\n          path: signed-in', 'name: asn-linux-signed-x\n          path: signed-in'), /缺 name: asn-linux-signed/))
  assert.ok(flagged(mutate('--out "$RUNNER_TEMP/linux-site-files"', '--out "$RUNNER_TEMP/linux-site-files"\n          git push origin main'), /git push/))
  assert.ok(flagged(mutate('          ref: main\n', ''), /ref: main/))
  assert.ok(flagged(mutate('      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0\n        with:\n          node-version: \'22\'\n\n      - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0\n        with:\n          name: asn-linux-signed\n          path: signed-in\n', '      - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0\n        with:\n          name: asn-linux-signed\n          path: signed-in\n\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0\n        with:\n          node-version: \'22\'\n'), /順序不對/))
  assert.ok(flagged(mutate('      - attest-linux\n    if: always()', '      - attest-linux\n      - linux-publish\n    if: always()'), /notify 不接 linux-publish/))
  assert.ok(flagged(mutate('          ref: main\n          persist-credentials: false\n\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0\n        with:\n          node-version: \'22\'\n\n      - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0\n        with:\n          name: asn-linux-signed', '          ref: main\n\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0\n        with:\n          node-version: \'22\'\n          persist-credentials: false\n\n      - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0\n        with:\n          name: asn-linux-signed'), /ref: main 與 persist-credentials/))
  assert.ok(flagged(mutate('          if-no-files-found: error\n          retention-days: 14\n          overwrite: true\n\n  linux-site-publish:', '          if-no-files-found: error\n          retention-days: 90\n          overwrite: true\n\n  linux-site-publish:'), /asn-linux-site-files 的保留天數/))
  assert.ok(!flagged(mutate('          ref: main\n', '          ref: "main"\n'), /ref: main/))
})

test('2d linux-site-publish 的專屬規則：休眠開關、needs、權限、不能被呼叫、只准一個 gh workflow run、步驟順序；壞例子會紅', () => {
  assert.deepEqual(checkSitePublish(loadWorkflow(wf, FILE).wf), [])
  const SJ = '    needs: linux-publish\n    if: vars.ASN_CI_PUBLISH == \'true\'\n'
  assert.ok(flagged(mutate('      contents: write\n    defaults', '      contents: write\n      actions: write\n    defaults'), /actions: write 不准出現在 linux-publish|linux-publish 的權限/))
  assert.ok(flagged(mutate('      contents: read\n      actions: write\n', '      contents: read\n'), /linux-site-publish 的權限/))
  assert.ok(flagged(mutate('      contents: read\n      actions: write\n', '      contents: write\n      actions: write\n'), /linux-site-publish 的權限|不准 contents: write/))
  assert.ok(flagged(mutate('      contents: read\n      actions: write\n', '      contents: write\n      actions: write\n'), /不准 contents: write/))
  assert.ok(flagged(mutate('      contents: read\n      actions: write\n', '      contents: read\n      actions: write\n      issues: write\n'), /linux-site-publish 的權限/))
  assert.ok(flagged(mutate(SJ, SJ.replace('linux-publish', 'linux-sign')), /linux-site-publish 的 needs/))
  assert.ok(flagged(mutate(SJ, '    needs: linux-publish\n'), /linux-site-publish 的 if/))
  assert.ok(flagged(mutate('ref: main\n          persist-credentials: false\n          fetch-depth: 0', 'ref: main\n          persist-credentials: true\n          fetch-depth: 0'), /linux-site-publish 的 checkout/))
  assert.ok(flagged(mutate('gh workflow run site-deploy.yml --ref main', 'gh workflow run site-deploy.yml --ref main\n          gh workflow run asn-release.yml --ref main'), /只准一個 gh workflow run/))
  assert.ok(flagged(mutate('gh workflow run site-deploy.yml --ref main', 'git push origin main'), /不准 git push|只准一個/))
  assert.ok(flagged(mutate('      - attest-linux\n    if: always()', '      - attest-linux\n      - linux-site-publish\n    if: always()'), /notify 不接 linux-site-publish/))
  assert.ok(flagged(mutate('on:\n  push:', 'on:\n  workflow_call:\n  push:'), /workflow_call/))
  const GHT = '          GH_TOKEN: ${{ steps.app.outputs.token }}\n'
  const APPTOKEN = '          permission-contents: write\n'
  assert.ok(flagged(mutate('    environment: site-publish\n', '    environment: release\n'), /linux-site-publish 要剛好有 environment: site-publish/))
  assert.ok(flagged(mutate('    environment: site-publish\n', ''), /linux-site-publish 要剛好有 environment: site-publish|environment 整檔要剛好 3 次/))
  assert.ok(flagged(mutate('    if: always()\n', '    if: always()\n    environment: site-publish\n'), /只有 linux-sign 可以掛 environment，但 notify 有|整檔要剛好 3 次/))
  assert.ok(flagged(mutate('    timeout-minutes: 90\n', '    environment: site-publish\n    timeout-minutes: 90\n'), /只有 linux-sign 可以掛 environment，但 linux 有/))
  assert.ok(flagged(mutate(GHT, '          GH_TOKEN: ${{ github.token }}\n'), /推送步驟 GH_TOKEN 要是 steps\.app\.outputs\.token/))
  assert.ok(flagged(mutate('          GH_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          gh workflow run', '          GH_TOKEN: ${{ steps.app.outputs.token }}\n        run: |\n          set -euo pipefail\n          gh workflow run'), /觸發步驟 GH_TOKEN 要是 github\.token/))
  assert.ok(flagged(mutate('actions/create-github-app-token@acaece7d8da19e4b5d04e168913c70a76932682e', 'actions/create-github-app-token@v3'), /沒鎖到 40 位|完整 commit SHA/))
  assert.ok(flagged(mutate(APPTOKEN, '          permission-contents: read\n'), /with: 要剛好是/))
  assert.ok(flagged(mutate(APPTOKEN, APPTOKEN + '          permission-actions: write\n'), /with: 要剛好是/))
  assert.ok(flagged(mutate('          repositories: ${{ github.event.repository.name }}\n', ''), /with: 要剛好是/))
  assert.ok(flagged(mutate('          owner: ${{ github.repository_owner }}\n', '          owner: other\n'), /with: 要剛好是/))
  assert.ok(flagged(mutate('${{ vars.ASN_SITE_PUBLISH_CLIENT_ID }}', '${{ vars.ASN_OTHER_ID }}'), /with: 要剛好是|vars 要剛好是/))
  assert.ok(flagged(mutate('        id: app\n', '        id: app\n        env:\n          K: v\n'), /不准有 env/))
  assert.ok(flagged(mutate('          VERSION: ${{ steps.ver.outputs.version }}\n        run: |\n          set -euo pipefail\n          node release/ci_linux_site_push.mjs', '          VERSION: ${{ steps.ver.outputs.version }}\n          K: ${{ secrets.ASN_SITE_PUBLISH_APP_KEY }}\n        run: |\n          set -euo pipefail\n          node release/ci_linux_site_push.mjs'), /含 secrets 的步驟要剛好 1 個/))
  assert.ok(flagged(mutate('          VERSION: ${{ steps.ver.outputs.version }}\n        run: |\n          set -euo pipefail\n          node release/ci_linux_site_push.mjs', '          VERSION: ${{ steps.ver.outputs.version }}\n          V: ${{ vars.ASN_X }}\n        run: |\n          set -euo pipefail\n          node release/ci_linux_site_push.mjs'), /vars 要剛好是/))
  assert.ok(flagged(mutate('          GUARD_STEP: ${{ needs.guard.outputs.failed_step }}', '          GUARD_STEP: ${{ needs.guard.outputs.failed_step }}\n          K: ${{ secrets.ASN_SITE_PUBLISH_APP_KEY }}'), /不准出現 secrets\.ASN_SITE_PUBLISH_APP_KEY|不准碰 linux-site-publish/))
  assert.ok(flagged(mutate('          GUARD_STEP: ${{ needs.guard.outputs.failed_step }}', '          GUARD_STEP: ${{ needs.guard.outputs.failed_step }}\n          T: ${{ steps.app.outputs.token }}'), /不准碰 linux-site-publish/))
  assert.ok(flagged(mutate('on:\n  push:', 'on:\n  pull_request_target:\n  push:'), /pull_request_target/))
})

test('3 權限：頂層 contents: read；id-token／attestations 只在 attest-linux；contents: write 只有 linux-publish；linux-site-publish 是 contents: read；壞例子會紅', () => {
  const jobs = jobsOf(wf)
  for (const j of JOBS_WANT) assert.equal(sorted(permsOf(jobs[j])), sorted(TABLE[j]), j)
  assert.ok(flagged(mutate('permissions:\n  contents: read\n\n# 每個標籤', 'permissions:\n  contents: write\n\n# 每個標籤'), /contents: write|頂層/))
  assert.ok(flagged(mutate('    timeout-minutes: 90\n    permissions:\n      contents: read', '    timeout-minutes: 90\n    permissions:\n      contents: read\n      id-token: write'), /id-token 只能在|job linux 的 permissions/))
  assert.ok(flagged(mutate('      attestations: write\n', '      attestations: write\n      actions: read\n'), /job attest-linux 的 permissions/))
  assert.ok(flagged(mutate('    timeout-minutes: 90\n', ''), /linux 缺 timeout/))
})

test('4 action 全釘 40 碼 SHA：uses 至少 10 個；壞例子（@v4、短 SHA）會紅', () => {
  assert.ok(usesOf(loadWorkflow(wf, FILE).wf).length >= 10, 'uses 數量不足，規則可能失效')
  assert.ok(flagged(mutate('actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093', 'actions/download-artifact@v4'), /沒鎖到 40 位/))
  assert.ok(flagged(mutate('actions/attest-build-provenance@e8998f949152b193b063cb0ec769d69d929409be', 'actions/attest-build-provenance@e8998f9'), /沒鎖到 40 位/))
})

test('5 checkout 都 persist-credentials: false（至少 4 個）；壞例子會紅', () => {
  assert.ok(flagged(mutate('        with:\n          persist-credentials: false\n\n      # apt', '        with:\n          fetch-depth: 1\n\n      # apt'), /persist-credentials/))
})

test('6 下游看 auto、順序、notify always()：壞例子會紅', () => {
  assert.ok(flagged(mutate("    needs: guard\n    if: needs.guard.outputs.auto == 'true'\n", '    needs: guard\n'), /job linux 要有 if/))
  assert.ok(flagged(mutate('      - linux\n      - linux-bridge\n    runs-on', '      - linux\n    runs-on'), /attest-linux 要在 linux 與 linux-bridge 之後/))
  assert.ok(flagged(mutate('    if: always()\n', ''), /notify 要有 if: always/))
  assert.ok(flagged(mutate('      - attest-linux\n    if: always()', '    if: always()'), /notify 的 needs 缺 attest-linux/))
  assert.ok(flagged(mutate('[ "${ASN_RELEASE_AUTO:-}" = "true" ]', '[ "${ASN_RELEASE_AUTO:-}" != "false" ]'), /恰為 true/))
})

test('7 guard：用 tag_check --prefix linux-v、查 Linux 自己的 run、不擋已公開的同版 Release；壞例子會紅', () => {
  assert.ok(flagged(mutate('"$TAG" --prefix linux-v', '"${TAG#linux-}"'), /--prefix linux-v/))
  assert.ok(flagged(mutate('workflows/asn-release-linux.yml/runs', 'workflows/asn-release.yml/runs'), /asn-release-linux\.yml/))
  assert.ok(flagged(mutate('          echo "自動發版開關：$auto"', '          echo "自動發版開關：$auto"\n          node release/github_release.mjs'), /不准擋已公開/))
})

test('8 guard 步驟名與 GUARD_STEPS 一一對應：workflow 輸出的每個名字都在白名單，且涵蓋預設「其他」；壞例子會被抓到', () => {
  const names = [...textOf(loadWorkflow(wf, FILE).wf.doc).matchAll(/name="([^"]+)"/g)].map(m => m[1])
  assert.deepEqual([...new Set(names)].sort(), ['其他', '別的發版 run 在跑', '標籤與版本檔'].sort())
  for (const n of names) assert.ok(GUARD_STEPS.includes(n), `「${n}」不在 GUARD_STEPS`)
  assert.ok(![...wf.replace('name="標籤與版本檔"', 'name="標籤檢查"').matchAll(/name="([^"]+)"/g)].every(m => GUARD_STEPS.includes(m[1])))
  const real = JOBS_WANT.filter(j => !['guard', 'notify', SIGN_JOB, PUBLISH_JOB, SITE_JOB, RECORD_JOB].includes(j))
  assert.deepEqual(real.filter(j => !ALL_JOBS.includes(j)), [], 'notify_status 認不得 workflow 的 job')
})

test('9 rust-cache save-if: false；壞例子（改成 main 才存）會紅', () => {
  assert.ok(flagged(mutate('          save-if: false', "          save-if: ${{ github.ref == 'refs/heads/main' }}"), /save-if/))
})

test('10 只收 deb 與 AppImage、SHA256SUMS 檔名不帶路徑、artifact 找不到檔就紅：壞例子會紅', () => {
  assert.ok(flagged(mutate('sha256sum -- *.deb *.AppImage > SHA256SUMS.txt', 'sha256sum ./* > SHA256SUMS.txt'), /SHA256SUMS/))
  assert.ok(flagged(mutate('          if-no-files-found: error\n          retention-days: 14', '          if-no-files-found: warn\n          retention-days: 14'), /asn-linux-installers/))
  assert.ok(flagged(mutate('sha256sum -c SHA256SUMS.txt', 'true'), /核對 SHA256SUMS/))
})

test('#2863 asn-bridge：橋的 job 拿到密鑰或寫入權、工具跑進安裝檔 job、下游沒等、合併能蓋掉安裝檔、拿掉任一架構的任一關都會紅', () => {
  assert.deepEqual(checkBridge(loadWorkflow(wf, FILE).wf), [])
  const drop = line => mutate(`${line}\n`, '')
  const HEAD = '    timeout-minutes: 45\n    permissions:\n      contents: read\n'
  for (const k of ['contents: write', 'contents: read\n      id-token: write']) assert.ok(flagged(mutate(HEAD, HEAD.replace('contents: read', k)), /linux-bridge 的權限|job linux-bridge 的 permissions/))
  assert.ok(flagged(mutate(HEAD, `${HEAD}    environment: release\n`), /linux-bridge 不准 environment/))
  assert.ok(flagged(mutate('      - name: 安裝交叉編譯工具\n', '      - name: 安裝交叉編譯工具\n        env:\n          K: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}\n'), /linux-bridge 不准 environment、secrets/))
  for (const cmd of ['cargo install cargo-zigbuild', 'npm run build:linux-bridge', 'pip install ziglang']) assert.ok(flagged(mutate('          npm ci\n', `          npm ci\n          ${cmd}\n`), /^linux 不准裝橋的建置工具/))
  assert.ok(flagged(mutate('      - linux\n      - linux-bridge\n    runs-on', '      - linux\n    runs-on'), /要在 linux 與 linux-bridge 之後/))
  assert.ok(flagged(drop('      - linux-bridge\n      - attest-linux').replace('    if: always()', '      - attest-linux\n    if: always()'), /notify 的 needs 缺 linux-bridge/))
  assert.ok(flagged(mutate('cp "../bridge-in/$bridge" "$bridge"', 'cp ../bridge-in/* .'), /不准整包複製/))
  assert.ok(flagged(mutate('          path: bridge-in\n', '          path: linux-in\n'), /不同資料夾/))
  assert.ok(flagged(drop(`            (cd ../bridge-in && printf '%s\\n' "$line" | sha256sum -c --strict -)`), /合併要依序/))
  assert.ok(flagged(drop('            if [ -e "$bridge" ]; then echo "安裝檔那一包已經有 $bridge：不覆蓋" >&2; exit 1; fi'), /合併要依序/))
  assert.ok(flagged(mutate('--require-hashes ', ''), /雜湊鎖定/))
  assert.ok(flagged(mutate('cargo-zigbuild --locked --version 0.24.1', 'cargo-zigbuild'), /釘版本/))
  assert.ok(flagged(mutate('if [ "$got" != "asn-bridge $VERSION" ]; then', 'if false; then'), /--version/))
  const SUBJECTS = '            linux-in/*.AppImage\n            linux-in/asn-bridge_*_linux_x86_64\n            linux-in/asn-bridge_*_linux_aarch64\n'
  for (const arch of BRIDGE_ARCHS) {
    const ARCH = arch.toUpperCase(), other = BRIDGE_ARCHS.find(a => a !== arch).toUpperCase()
    assert.ok(flagged(drop(`          npm run build:linux-bridge -- --target ${arch}-unknown-linux-musl`), new RegExp(`${arch}：linux-bridge 沒有建`)))
    assert.ok(flagged(mutate(`"$out/asn-bridge_\${VERSION}_linux_${arch}"`, '"$out/x"'), new RegExp(`${arch}：.*收進成品`)))
    assert.ok(flagged(mutate(SUBJECTS, SUBJECTS.replace(`            linux-in/asn-bridge_*_linux_${arch}\n`, '')), new RegExp(`${arch}：asn-bridge 沒有來源證明`)))
    assert.ok(flagged(mutate('for bridge in "$BRIDGE_X86_64" "$BRIDGE_AARCH64"; do', `for bridge in "$BRIDGE_${other}"; do`), new RegExp(`${arch}：asn-bridge 沒有簽章`)))
    assert.ok(flagged(drop(`          node release/ci_verify_sig.mjs --conf app/src-tauri/tauri.conf.json --exe "linux-in/$BRIDGE_${ARCH}" --before-sha "$BEFORE_SHA_${ARCH}"`), new RegExp(`${arch}：.*沒有驗簽`)))
    assert.ok(flagged(drop(`            linux-in/asn-bridge_*_linux_${arch}.sig`), new RegExp(`${arch}：asn-linux-signed 少了`)))
  }
})

test('11 測試全跑、不略過：npm test、test:rust、金鑰庫、e2e、冒煙、npm run build 都在，且順序正確', () => {
  const t = textOf(jobsOf(wf).linux)
  const at = s => { const i = t.indexOf(s); assert.ok(i > 0, s); return i }
  assert.ok(at('npm test') < at('npm run test:rust') && at('npm run test:rust') < at('keystore::linux') && at('keystore::linux') < at('-- npm run build') && at('-- npm run build') < at('test/ui/e2e.test.mjs') && at('test/ui/e2e.test.mjs') < at('test/smoke/smoke-ui.mjs'))
})

test('12 多行 run 都以 set -euo pipefail 開頭：壞例子會紅', () => {
  assert.ok(flagged(mutate('          set -euo pipefail\n          npm ci', '          npm ci'), /set -euo pipefail 開頭/))
})

test('#1892 run: 區塊不內插 ${{ }}、不用 || true／set +e／continue-on-error（白名單：guard 取其他 run 編號那行，至少命中 1 次；run 區塊至少 15 個）', () => {
  const w = loadWorkflow(wf, FILE).wf
  assert.deepEqual(runProblems(w, { min: RUN_MIN, allow: RUN_ALLOW }), [])
  assert.ok(runBlocks(w).length >= RUN_MIN, 'run 區塊命中數太少')
  assert.ok([...textOf(w.doc).matchAll(/^\w+:\s*\$\{\{/gm)].length >= 15, 'env／with 的 ${{ }} 至少 15 處（確認外部值確實走 env:）')
})

test('#1892 壞例子：run 內加 ${{ }}、|| true、set +e、continue-on-error 會紅；白名單那行被改掉或拿掉會紅；env: 與註解裡的不算', () => {
  const has = (src, re) => { const r = loadWorkflow(src, FILE); return (r.error ? [r.error] : runProblems(r.wf, { min: RUN_MIN, allow: RUN_ALLOW })).some(m => re.test(m)) }
  const sub = (from, to) => { assert.ok(wf.includes(from), `壞例子替換目標不存在：${from}`); return wf.replace(from, () => to) }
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
  assert.equal(runBlocks(loadWorkflow('jobs:\n  a:\n    steps:\n      - run: |2\n            echo hi\n', FILE).wf).length, 1, '|2 縮排指示符的 run 區塊要抓得到')
  // 不誤傷：註解裡提到不算
  assert.deepEqual(runProblems(loadWorkflow(`${wf}\n# echo "\${{ github.ref_name }}" || true; set +e; continue-on-error\n`, FILE).wf, { min: RUN_MIN, allow: RUN_ALLOW }), [])
})
