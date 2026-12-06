// Linux 發版 workflow（asn-release-linux.yml）的守門：只吃 linux-v 標籤、secrets／environment 只准 linux-sign 的簽章步驟（#2022 ②-1）、權限最小、action 釘 SHA。風格比照 release-workflow-guard（字串與正則、先正規化換行與剝註解）；每條規則附壞例子，證明會紅。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { secretUsageProblems } from '../helpers/workflow-secrets.mjs'
import { GUARD_STEPS, ALL_JOBS } from '../../../release/notify_status.mjs'

const root = new URL('../../../', import.meta.url)
const FILE = '.github/workflows/asn-release-linux.yml'
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const strip = src => src.replace(/\r\n/g, '\n').split('\n').map(l => l.replace(/(^|\s)#.*$/, '')).join('\n')
const topBlock = (src, key) => {
  const lines = src.split('\n')
  const i = lines.findIndex(l => l.startsWith(`${key}:`))
  if (i < 0) return null
  const body = []
  for (let j = i + 1; j < lines.length; j++) {
    if (lines[j].trim() === '') continue
    if (!/^\s/.test(lines[j])) break
    body.push(lines[j])
  }
  return body
}
const jobsOf = src => {
  const lines = src.split('\n')
  const i = lines.findIndex(l => l.startsWith('jobs:'))
  const out = {}
  let jobId = null
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j]
    if (l.trim() !== '' && !/^\s/.test(l)) break
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l)
    if (m) { jobId = m[1]; out[jobId] = []; continue }
    if (jobId) out[jobId].push(l)
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.join('\n')]))
}
const needsOf = text => {
  const m = /^ {4}needs:[ \t]*(\S.*)?$/m.exec(text)
  if (!m) return []
  if (m[1]) return [m[1].trim()]
  const out = []
  for (const l of text.slice(m.index + m[0].length).split('\n').slice(1)) { const x = /^ {6}- (\S+)\s*$/.exec(l); if (x) out.push(x[1]); else if (l.trim() !== '') break }
  return out
}
const permsOf = text => {
  const m = /^ {4}permissions:\s*\n((?: {6}\S.*\n?)+)/m.exec(text)
  return m ? Object.fromEntries(m[1].split('\n').filter(Boolean).map(l => l.trim().split(/:\s*/))) : null
}
const sorted = o => Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}: ${v}`).join(', ')

const JOBS_WANT = ['guard', 'linux', 'attest-linux', 'linux-sign', 'linux-publish', 'linux-site-publish', 'notify']
const TABLE = {
  guard: { contents: 'read', actions: 'read' },
  linux: { contents: 'read' },
  'attest-linux': { contents: 'read', 'id-token': 'write', attestations: 'write' },
  'linux-sign': { contents: 'read' },
  'linux-publish': { contents: 'write' },
  'linux-site-publish': { contents: 'write', actions: 'write' },
  notify: { contents: 'read', issues: 'write' },
}
const SIGN_JOB = 'linux-sign'
const PUBLISH_JOB = 'linux-publish'
const SITE_JOB = 'linux-site-publish'
const WRITE_RE = /^\s*contents:\s*write\b/
const SIGN_SECRETS = ['TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD']

const envOf = text => /^ {4}environment:\s*(\S+)\s*$/m.exec(text)?.[1] ?? null
const secretsOf = text => [...new Set([...text.matchAll(/secrets\.(?!GITHUB_TOKEN\b)([A-Za-z0-9_]+)/g)].map(m => m[1]))].sort()
/** job 文字切成步驟（以 6 空白的 "- " 開頭）；第 0 段是步驟之前的 job 欄位 */
const stepsOf = text => text.split(/\n(?= {6}- )/)
const signStepsOf = text => stepsOf(text).filter(st => /secrets\./.test(st)) // 含 secrets. 的步驟（別種寫法由 secretUsageProblems 擋）
/** 這個 job 有沒有把私鑰落地成檔案（比照電腦版：Linux 版一律不准） */
const usesKeyFile = t => /signer\s+sign\b[^\n]*\s(?:-f|--private-key-path)\b/.test(t) || /(?:echo|printf|cat)[^\n]*TAURI_SIGNING_PRIVATE_KEY[^\n]*>/.test(t) || /RUNNER_TEMP[^\n]*\.key\b/.test(t)

/** #2022 ②-1 linux-sign 的專屬規則（secrets、environment、金鑰檔、needs、權限、步驟順序、AppImage 剛好一個）；回違規訊息陣列 */
const checkSign = (src, jobs) => {
  const bad = []
  // environment：整檔剛好 1 次、值是 release、只在 linux-sign
  const envCount = [...src.matchAll(/^\s*environment\s*:/gm)].length
  if (envCount !== 1) bad.push(`environment 整檔要剛好 1 次，現在是 ${envCount} 次`)
  for (const [jobId, t] of Object.entries(jobs)) {
    const envs = [...t.matchAll(/^\s*environment\s*:.*$/gm)].map(m => m[0].trim())
    if (jobId === SIGN_JOB) { if (envs.join('|') !== 'environment: release' || envOf(t) !== 'release') bad.push(`linux-sign 要剛好有 environment: release，現在是 [${envs.join(' | ')}]`) }
    else if (envs.length) bad.push(`只有 linux-sign 可以掛 environment，但 ${jobId} 有（${envs.join(' | ')}）`)
  }
  // secrets：只有 linux-sign 的簽章步驟，只准那兩個名字
  for (const [jobId, t] of Object.entries(jobs)) {
    if (jobId === SIGN_JOB) continue
    for (const x of secretsOf(t)) bad.push(`不准出現 secrets.${x}（只有 linux-sign 的簽章步驟可以）`)
    if (/TAURI_SIGNING/.test(t)) bad.push(`TAURI_SIGNING_* 只能出現在 linux-sign（${jobId} 有）`)
  }
  const sj = jobs[SIGN_JOB]
  if (sj === undefined) return bad
  const used = secretsOf(sj)
  if (used.join() !== [...SIGN_SECRETS].sort().join()) bad.push(`linux-sign 用到的 secrets 要剛好是 ${SIGN_SECRETS.join('、')}，現在是 [${used.join(', ')}]`)
  const steps = signStepsOf(sj)
  if (steps.length !== 1) bad.push(`含 secrets 的步驟要剛好 1 個（簽章），現在是 ${steps.length} 個`)
  for (const st of steps) {
    const lines = st.split('\n')
    const ei = lines.findIndex(l => /^ {8}env:\s*$/.test(l))
    const envBody = []
    if (ei >= 0) for (let j = ei + 1; j < lines.length && /^ {10}\S/.test(lines[j]); j++) envBody.push(lines[j])
    for (const l of lines) if (/secrets\./.test(l) && !envBody.includes(l)) bad.push(`secrets 只能在簽章步驟的 env: 底下：${l.trim().slice(0, 60)}`)
    for (const k of SIGN_SECRETS) if (!envBody.some(l => new RegExp(`^ {10}${k}:\\s*\\$\\{\\{\\s*secrets\\.${k}\\s*\\}\\}\\s*$`).test(l))) bad.push(`簽章步驟的 env: 缺 ${k}`)
    if (!/signer\s+sign\b/.test(st)) bad.push('含 secrets 的步驟要是 tauri signer sign')
    if (/signer\s+sign\b[^\n]*\s(?:-k|--private-key|-p|--password)(?:\s|=)/.test(st)) bad.push('私鑰與密碼不准放在命令列參數（行程列表看得到）；改走環境變數')
  }
  if (usesKeyFile(sj)) bad.push('linux-sign 不准用金鑰檔（不 -f、不 --private-key-path、不 echo 寫檔）')
  // 步驟順序：驗簽之後才上傳
  const idx = k => sj.indexOf(k)
  const order = ['actions/checkout@', 'npm ci --ignore-scripts', 'name: asn-linux-unsigned', 'sha256sum -c SHA256SUMS.txt', 'signer sign', 'release/ci_verify_sig.mjs', 'name: asn-linux-signed']
  order.forEach((k, i) => { if (idx(k) < 0) bad.push(`linux-sign 缺 ${k}`); else if (i > 0 && idx(order[i - 1]) >= 0 && idx(k) < idx(order[i - 1])) bad.push(`linux-sign 的順序不對：${k} 要在 ${order[i - 1]} 之後`) })
  if (!/persist-credentials:\s*false/.test(sj)) bad.push('linux-sign 的 checkout 要 persist-credentials: false')
  const signed = sj.slice(Math.max(0, idx('name: asn-linux-signed')))
  if (!/retention-days:\s*14\b/.test(signed)) bad.push('asn-linux-signed 的保留天數要跟 unsigned 一樣是 14')
  if (!/if-no-files-found:\s*error/.test(signed)) bad.push('asn-linux-signed 找不到檔要紅（if-no-files-found: error）')
  if (/contents:\s*write|write-all|id-token|attestations/.test(sj)) bad.push('linux-sign 的權限只有 contents: read')
  if (needsOf(sj).slice().sort().join() !== 'attest-linux,linux') bad.push('linux-sign 的 needs 要剛好是 linux、attest-linux')
  if (/gh release|create-release|action-gh-release|site\/public|firebase/.test(sj)) bad.push('linux-sign 不建 Release、不動官網')
  // 只簽 AppImage：glob 要「剛好 1 個」，0 個或多個都明確失敗
  if (!/files=\(ASN_\*_amd64\.AppImage\)/.test(sj) || !/\[ "\$\{#files\[@\]\}" -ne 1 \]; then[^\n]*exit 1/.test(sj)) bad.push('linux-sign 要檢查 AppImage 剛好 1 個（0 個或多個都要失敗並說明）')
  if (/\.deb\b/.test(sj)) bad.push('linux-sign 只簽 AppImage，不碰 deb')
  return bad
}

/** #2022 ③④ linux-publish（休眠發佈 job）的專屬規則：開關、needs、權限、無 environment／secrets／job 層 env、不推 main 不觸發 workflow、步驟順序與 artifact 名稱；回違規訊息陣列 */
const checkPublish = jobs => {
  const bad = []
  const pj = jobs[PUBLISH_JOB]
  if (pj === undefined) return bad
  const cond = /^ {4}if:\s*(.*?)\s*$/m.exec(pj)?.[1]
  if (cond !== "vars.ASN_CI_PUBLISH == 'true'") bad.push(`linux-publish 的 if 要剛好是 vars.ASN_CI_PUBLISH == 'true'，現在是 ${cond}`)
  if (needsOf(pj).join() !== 'linux-sign') bad.push('linux-publish 的 needs 要剛好是 linux-sign')
  if (sorted(permsOf(pj) ?? {}) !== 'contents: write') bad.push('linux-publish 的權限只有 contents: write')
  if (/^\s*environment\s*:/m.test(pj)) bad.push('linux-publish 不准掛 environment')
  if (/secrets(?:\.|:)/.test(pj)) bad.push('linux-publish 不准用 secrets（只用 github.token）')
  if (/^ {4}env:/m.test(pj)) bad.push('linux-publish 不准 job 層 env（環境變數只放在需要的那一步）')
  if (!/ref:\s*main\s*\n\s*persist-credentials:\s*false/.test(pj)) bad.push('linux-publish 的 checkout 要 ref: main 與 persist-credentials: false')
  if (/git\s+push|workflow\s+run/.test(pj)) bad.push('linux-publish 不准 git push、不准觸發 workflow（官網部署是 2022-5）')
  const order = [/uses: actions\/checkout@/, /uses: actions\/setup-node@/, /name: asn-linux-signed\s*$/m, /name: asn-linux-unsigned\s*$/m, /release\/ci_linux_publish\.mjs/, /name: asn-linux-site-files\s*$/m]
  const at = order.map(re => pj.search(re))
  at.forEach((p, i) => { if (p < 0) bad.push(`linux-publish 缺 ${order[i].source}`); else if (i > 0 && at[i - 1] >= 0 && p < at[i - 1]) bad.push(`linux-publish 的順序不對：${order[i].source} 要在 ${order[i - 1].source} 之後`) })
  if (!/retention-days:\s*14\b/.test(pj)) bad.push('asn-linux-site-files 的保留天數要是 14')
  return bad
}

/** #2022 2022-5 linux-site-publish（休眠推 main 並觸發官網部署）的專屬規則：開關、needs、權限、無 environment／secrets／job 層 env、只准一個 gh workflow run、不強推不推標籤、不碰 site 檔、步驟順序；回違規訊息陣列 */
const checkSitePublish = (jobs, src) => {
  const bad = [], sj = jobs[SITE_JOB]
  for (const [id, t] of Object.entries(jobs)) if (id !== SITE_JOB && /workflow\s+run/.test(t)) bad.push(`只有 ${SITE_JOB} 可以觸發 workflow，但 ${id} 有`)
  if (/workflow_call|pull_request_target/.test(src)) bad.push('不准 workflow_call、pull_request_target（不能被別的 workflow 或 PR 事件觸發）')
  if (sj === undefined) return bad
  if (/^ {4}if:\s*(.*?)\s*$/m.exec(sj)?.[1] !== "vars.ASN_CI_PUBLISH == 'true'") bad.push("linux-site-publish 的 if 要剛好是 vars.ASN_CI_PUBLISH == 'true'")
  if (needsOf(sj).join() !== 'linux-publish') bad.push('linux-site-publish 的 needs 要剛好是 linux-publish')
  if (sorted(permsOf(sj) ?? {}) !== 'actions: write, contents: write') bad.push('linux-site-publish 的權限要剛好是 actions: write、contents: write')
  if (/^\s*environment\s*:|secrets(?:\.|:)|^ {4}env:/m.test(sj)) bad.push('linux-site-publish 不准 environment、secrets、job 層 env')
  if (!/ref:\s*main\s*\n\s*persist-credentials:\s*false/.test(sj)) bad.push('linux-site-publish 的 checkout 要 ref: main 與 persist-credentials: false')
  const gw = sj.match(/gh\s+workflow\s+run[^\n]*/g) ?? []
  if (gw.join('|') !== 'gh workflow run site-deploy.yml --ref main') bad.push('linux-site-publish 只准一個 gh workflow run site-deploy.yml --ref main')
  if (/git\s+(?:push|tag|commit)|--force|--tags|site\/public/.test(sj)) bad.push('linux-site-publish 的 workflow 不准 git push／tag／commit／強推，也不自己動 site 檔（推送只在腳本裡）')
  const order = [/uses: actions\/checkout@/, /uses: actions\/setup-node@/, /name: asn-linux-site-files\s*$/m, /release\/ci_linux_site_push\.mjs --version "\$VERSION" --files linux-site-in/, /gh workflow run/]
  const at = order.map(re => sj.search(re))
  at.forEach((p, i) => { if (p < 0) bad.push(`linux-site-publish 缺 ${order[i].source}`); else if (i > 0 && at[i - 1] >= 0 && p < at[i - 1]) bad.push(`linux-site-publish 的順序不對：${order[i].source} 要在 ${order[i - 1].source} 之後`) })
  return bad
}

/** 回違規訊息陣列，空陣列＝通過 */
export const checkLinux = raw => {
  const src = strip(raw)
  const bad = []
  for (const m of src.matchAll(/^\s*(on|permissions|needs):[ \t]*([\[{].*)$/gm)) bad.push(`flow-style 的 ${m[1]}:`)
  const on = topBlock(src, 'on') ?? []
  if (on.filter(l => /^ {2}\S/.test(l)).map(l => l.trim()).join() !== 'push:') bad.push('on: 只能有 push')
  if (on.filter(l => /^ {4}\S/.test(l)).map(l => l.trim()).join() !== 'tags:') bad.push('on.push 底下只能有 tags:')
  if (on.filter(l => /^ {6}- /.test(l)).map(l => l.trim().slice(2)).join() !== "'linux-v*.*.*'") bad.push("標籤規則只能是 'linux-v*.*.*'")
  if (/workflow_dispatch/.test(src)) bad.push('不准 workflow_dispatch')
  for (const x of secretsOf(src)) if (!SIGN_SECRETS.includes(x)) bad.push(`不准有 secrets.${x}（只准 ${SIGN_SECRETS.join('、')}）`)
  if (/secrets\s*:\s*inherit/.test(src)) bad.push('不准 secrets: inherit')
  bad.push(...secretUsageProblems(raw))
  if (/write-all/.test(src)) bad.push('不准 write-all')
  if (topBlock(src, 'permissions')?.map(l => l.trim()).join('|') !== 'contents: read') bad.push('頂層 permissions 只能是 contents: read')
  if (/\bset\s+-[A-Za-z]*x/.test(src)) bad.push('不准 set -x')
  const jobs = jobsOf(src)
  if (Object.keys(jobs).join() !== JOBS_WANT.join()) bad.push(`job 清單不對：[${Object.keys(jobs).join(', ')}]`)
  // contents: write 逐 job 計數：整檔的行數扣掉 linux-publish 內的行數，剩下的一律不准（頂層與其他 job）
  const writeLines = t => t.split('\n').filter(l => WRITE_RE.test(l)).length
  for (let i = writeLines(src) - writeLines(jobs[PUBLISH_JOB] ?? '') - writeLines(jobs[SITE_JOB] ?? ''); i > 0; i--) bad.push('不准 contents: write（只有 linux-publish 與 linux-site-publish 可以）')
  for (const jobId of JOBS_WANT) {
    const t = jobs[jobId]
    if (t === undefined) continue
    const p = permsOf(t)
    if (!p || sorted(p) !== sorted(TABLE[jobId])) bad.push(`job ${jobId} 的 permissions 要是 {${sorted(TABLE[jobId])}}`)
    if (!/^ {4}timeout-minutes:\s*\d+\s*$/m.test(t)) bad.push(`job ${jobId} 缺 timeout-minutes`)
  }
  for (const [k, only] of [['id-token', 'attest-linux'], ['attestations', 'attest-linux'], ['issues', 'notify']]) {
    for (const [jobId, t] of Object.entries(jobs)) if (jobId !== only && new RegExp(`^\\s+${k}:`, 'm').test(t)) bad.push(`${k} 只能在 ${only}，但 ${jobId} 有`)
  }
  // actions：guard 只准 read、write 只准 linux-site-publish（其餘 job 一律不准有）
  for (const [jobId, t] of Object.entries(jobs)) for (const m of t.matchAll(/^\s+actions:\s*(\S+)/gm)) if (!(jobId === 'guard' && m[1] === 'read') && !(jobId === SITE_JOB && m[1] === 'write')) bad.push(`actions: ${m[1]} 不准出現在 ${jobId}（guard 只准 read、write 只准 ${SITE_JOB}）`)
  for (const m of src.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) if (!/^[\w.-]+\/[\w.\/-]+@[0-9a-f]{40}$/.test(m[1])) bad.push(`action 沒鎖到 40 位 commit：${m[1]}`)
  // 每個 checkout 都關掉憑證留存
  const co = [...src.matchAll(/uses:\s*actions\/checkout@[^\n]*\n((?: {8,}\S.*\n)+)/g)]
  if (co.length < 4) bad.push('checkout 命中數太少')
  for (const m of co) if (!/persist-credentials:\s*false/.test(m[1])) bad.push('checkout 沒有 persist-credentials: false')
  // 下游看 auto、順序
  if (jobs.linux !== undefined && !/^ {4}if: needs\.guard\.outputs\.auto == 'true'\s*$/m.test(jobs.linux)) bad.push("job linux 要有 if: needs.guard.outputs.auto == 'true'")
  if (jobs.linux !== undefined && needsOf(jobs.linux).join() !== 'guard') bad.push('linux 只能依賴 guard')
  if (jobs['attest-linux'] !== undefined && needsOf(jobs['attest-linux']).join() !== 'linux') bad.push('attest-linux 要在 linux 之後')
  if (jobs.notify !== undefined) {
    if (!/^ {4}if:\s*always\(\)\s*$/m.test(jobs.notify)) bad.push('notify 要有 if: always()')
    for (const j of ['guard', 'linux', 'attest-linux']) if (!needsOf(jobs.notify).includes(j)) bad.push(`notify 的 needs 缺 ${j}`)
    // 比照電腦版 desktop-sign：linux-sign 刻意不接進通知
    if (needsOf(jobs.notify).includes(SIGN_JOB)) bad.push('notify 不接 linux-sign（notify_status 還不認得它）')
    for (const j of [PUBLISH_JOB, SITE_JOB]) if (needsOf(jobs.notify).includes(j)) bad.push(`notify 不接 ${j}（比照 desktop-publish）`)
  }
  bad.push(...checkSign(src, jobs), ...checkPublish(jobs), ...checkSitePublish(jobs, src))
  const g = jobs.guard ?? ''
  if (!/ASN_RELEASE_AUTO:\s*\$\{\{\s*vars\.ASN_RELEASE_AUTO\s*\}\}/.test(g)) bad.push('guard 要從 vars.ASN_RELEASE_AUTO 讀開關')
  if (!g.includes('[ "${ASN_RELEASE_AUTO:-}" = "true" ]')) bad.push('開關判斷要是「恰為 true」')
  if (!/^ {6}auto:\s*\$\{\{\s*steps\.auto\.outputs\.auto\s*\}\}\s*$/m.test(g)) bad.push('guard 要輸出 auto')
  if (!g.includes('release/tag_check.mjs "$TAG" --prefix linux-v')) bad.push('guard 要用 tag_check --prefix linux-v 檢查 linux-v 標籤本身')
  if (!g.includes('workflows/asn-release-linux.yml/runs')) bad.push('「別的 run 在跑」要查 asn-release-linux.yml')
  if (/releaseState|github_release/.test(g)) bad.push('guard 不准擋已公開的同版 Release（Linux 檔會附加到同一個 Release）')
  // rust-cache 不寫快取
  const rc = jobs.linux?.match(/Swatinem\/rust-cache@[^\n]*\n((?: {8,}\S.*\n)+)/)
  if (!rc || !/save-if:\s*false\s*$/m.test(rc[1])) bad.push('rust-cache 要 save-if: false')
  // 只收 deb 與 AppImage、SHA256SUMS、上傳 artifact
  const lt = jobs.linux ?? ''
  if (!/name:\s*asn-linux-unsigned/.test(lt) || !/if-no-files-found:\s*error/.test(lt) || !/retention-days:\s*14/.test(lt)) bad.push('linux 要上傳 asn-linux-unsigned（找不到檔就紅、保留 14 天）')
  if (!lt.includes('sha256sum -- *.deb *.AppImage > SHA256SUMS.txt')) bad.push('linux 要產 SHA256SUMS.txt（檔名不帶路徑）')
  if (!/sha256sum -c SHA256SUMS\.txt/.test(jobs['attest-linux'] ?? '')) bad.push('attest-linux 要核對 SHA256SUMS.txt')
  for (const m of src.matchAll(/^\s*run:\s*\|\s*\n\s*(.*)$/gm)) if (m[1].trim() !== 'set -euo pipefail') bad.push(`多行 run: 要以 set -euo pipefail 開頭：${m[1].trim().slice(0, 40)}`)
  return bad
}

const wf = read(FILE)
const flagged = (src, re) => checkLinux(src).some(m => re.test(m))
const mutate = (from, to) => { assert.ok(wf.includes(from), `壞例子替換目標不存在：${from}`); return wf.replace(from, to) }

test('Linux 發版 workflow 通過全部守門；job 與順序正確', () => {
  assert.ok(wf.length > 3000)
  assert.deepEqual(Object.keys(jobsOf(strip(wf))), JOBS_WANT)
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
  assert.ok(flagged(mutate('          APPIMAGE: ${{ steps.pre.outputs.name }}\n        run: |\n          set -euo pipefail\n          if [ -z', '          APPIMAGE: ${{ steps.pre.outputs.name }}\n          X: ${{ secrets.ASN_X }}\n        run: |\n          set -euo pipefail\n          if [ -z'), /不准有 secrets\.ASN_X|要剛好是/))
  assert.ok(flagged(`${wf}\n    secrets: inherit\n`, /inherit/))
  assert.ok(!flagged(`${wf}\n# secrets.ASN_X environment: release\n`, /secrets|environment/))
  assert.ok(!flagged(mutate('GH_TOKEN: ${{ github.token }}', 'GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}'), /secrets\./))
})

test('2b linux-sign 的專屬規則：secret 只在簽章步驟 env、不用金鑰檔、needs／權限／步驟順序／上傳／AppImage 剛好 1 個；壞例子會紅', () => {
  const jobs = jobsOf(strip(wf))
  assert.deepEqual(checkSign(strip(wf), jobs), [])
  const has = (src, re) => checkLinux(src).some(m => re.test(m))
  // secret 搬到 run: 裡
  assert.ok(has(mutate('          test -s "$APPIMAGE.sig"', '          echo "${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}" > /dev/null\n          test -s "$APPIMAGE.sig"'), /只能在簽章步驟的 env/))
  // 金鑰檔、命令列參數
  assert.ok(has(mutate('signer sign "$APPIMAGE" > /dev/null', 'signer sign -f key.txt "$APPIMAGE" > /dev/null'), /金鑰檔/))
  assert.ok(has(mutate('signer sign "$APPIMAGE" > /dev/null', 'signer sign -k abc "$APPIMAGE" > /dev/null'), /命令列參數/))
  // 權限
  assert.ok(has(mutate('    environment: release\n    permissions:\n      contents: read', '    environment: release\n    permissions:\n      contents: write'), /linux-sign 的權限|job linux-sign 的 permissions/))
  // needs
  assert.ok(has(mutate('      - linux\n      - attest-linux\n    runs-on', '      - linux\n    runs-on'), /linux-sign 的 needs/))
  // 拿掉 npm ci --ignore-scripts
  assert.ok(has(mutate('          npm ci --ignore-scripts\n', '          npm ci\n'), /缺 npm ci --ignore-scripts/))
  // 上傳名稱改回 unsigned
  assert.ok(has(mutate('name: asn-linux-signed', 'name: asn-linux-unsigned'), /缺 name: asn-linux-signed|順序不對/))
  // 保留天數
  assert.ok(has(mutate('          retention-days: 14\n          overwrite: true\n\n  # ---- 2d', '          retention-days: 90\n          overwrite: true\n\n  # ---- 2d'), /保留天數/))
  // 驗簽被拿掉
  assert.ok(has(mutate('release/ci_verify_sig.mjs', 'release/other.mjs'), /缺 release\/ci_verify_sig/))
  // 發 Release／動官網
  assert.ok(has(mutate('          test -s "$APPIMAGE.sig"', '          test -s "$APPIMAGE.sig"\n          gh release create x'), /不建 Release/))
  // checkout 憑證留存
  assert.ok(has(mutate('      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0\n        with:\n          persist-credentials: false\n\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0\n        with:\n          node-version: \'22\'\n          cache: npm\n          cache-dependency-path: app/package-lock.json\n\n      - name: 安裝 tauri cli', '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0\n        with:\n          fetch-depth: 1\n\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0\n        with:\n          node-version: \'22\'\n          cache: npm\n          cache-dependency-path: app/package-lock.json\n\n      - name: 安裝 tauri cli'), /persist-credentials/))
  // AppImage 剛好 1 個的檢查拿掉
  assert.ok(has(mutate('          if [ "${#files[@]}" -ne 1 ]; then echo "AppImage 要剛好一個，實際 ${#files[@]} 個" >&2; exit 1; fi\n', ''), /AppImage 剛好 1 個/))
  // notify 接 linux-sign 也紅
  assert.ok(has(mutate('      - attest-linux\n    if: always()', '      - attest-linux\n      - linux-sign\n    if: always()'), /notify 不接 linux-sign/))
  // on 加 pull_request
  assert.ok(has(mutate('on:\n  push:', 'on:\n  pull_request:\n  push:'), /只能有 push/))
})

test('2c linux-publish 的專屬規則：休眠開關、needs、權限、無 environment／secrets／job 層 env、不推 main、步驟順序與 artifact 名稱；壞例子會紅', () => {
  const jobs = jobsOf(strip(wf))
  assert.deepEqual(checkPublish(jobs), [])
  assert.equal([...strip(wf).matchAll(/^\s*contents:\s*write\b/gm)].length, 2, '整檔 contents: write 剛好 2 次（只有 linux-publish 與 linux-site-publish）')
  const IF = "    if: vars.ASN_CI_PUBLISH == 'true'\n"
  assert.ok(flagged(mutate(IF, "    if: vars.ASN_CI_PUBLISH != 'false'\n"), /linux-publish 的 if/))
  assert.ok(flagged(mutate(IF, ''), /linux-publish 的 if/))
  assert.ok(flagged(mutate('    needs: linux-sign\n    if: vars', '    needs: linux\n    if: vars'), /linux-publish 的 needs/))
  assert.ok(flagged(mutate('    timeout-minutes: 90\n    permissions:\n      contents: read', '    timeout-minutes: 90\n    permissions:\n      contents: write'), /不准 contents: write/))
  assert.ok(flagged(mutate(IF, `${IF}    environment: release\n`), /linux-publish 不准掛 environment/))
  assert.ok(flagged(mutate('          GH_TOKEN: ${{ github.token }}\n          TAG:', '          GH_TOKEN: ${{ github.token }}\n          X: ${{ secrets.ASN_X }}\n          TAG:'), /linux-publish 不准用 secrets/))
  assert.ok(flagged(mutate(IF, `${IF}    env:\n      X: y\n`), /job 層 env/))
  assert.ok(flagged(mutate('on:\n  push:', 'on:\n  pull_request:\n  push:'), /只能有 push/))
  assert.ok(flagged(mutate('name: asn-linux-signed\n          path: signed-in', 'name: asn-linux-signed-x\n          path: signed-in'), /缺 name: asn-linux-signed/))
  assert.ok(flagged(mutate('--out "$RUNNER_TEMP/linux-site-files"', '--out "$RUNNER_TEMP/linux-site-files"\n          git push origin main'), /git push/))
  assert.ok(flagged(mutate('          ref: main\n', ''), /ref: main/))
  assert.ok(flagged(mutate('      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0\n        with:\n          node-version: \'22\'\n\n      - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0\n        with:\n          name: asn-linux-signed\n          path: signed-in\n', '      - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0\n        with:\n          name: asn-linux-signed\n          path: signed-in\n\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0\n        with:\n          node-version: \'22\'\n'), /順序不對/))
  assert.ok(flagged(mutate('      - attest-linux\n    if: always()', '      - attest-linux\n      - linux-publish\n    if: always()'), /notify 不接 linux-publish/))
})

test('2d linux-site-publish 的專屬規則：休眠開關、needs、權限、不能被呼叫、只准一個 gh workflow run、步驟順序；壞例子會紅', () => {
  assert.deepEqual(checkSitePublish(jobsOf(strip(wf)), strip(wf)), [])
  const SJ = '    needs: linux-publish\n    if: vars.ASN_CI_PUBLISH == \'true\'\n'
  assert.ok(flagged(mutate('      contents: write\n    defaults', '      contents: write\n      actions: write\n    defaults'), /actions: write 不准出現在 linux-publish|linux-publish 的權限/))
  assert.ok(flagged(mutate('      contents: write\n      actions: write\n', '      contents: write\n'), /linux-site-publish 的權限/))
  assert.ok(flagged(mutate(SJ, SJ.replace('linux-publish', 'linux-sign')), /linux-site-publish 的 needs/))
  assert.ok(flagged(mutate(SJ, '    needs: linux-publish\n'), /linux-site-publish 的 if/))
  assert.ok(flagged(mutate('ref: main\n          persist-credentials: false\n          fetch-depth: 0', 'ref: main\n          persist-credentials: true\n          fetch-depth: 0'), /linux-site-publish 的 checkout/))
  assert.ok(flagged(mutate('gh workflow run site-deploy.yml --ref main', 'gh workflow run site-deploy.yml --ref main\n          gh workflow run asn-release.yml --ref main'), /只准一個 gh workflow run/))
  assert.ok(flagged(mutate('gh workflow run site-deploy.yml --ref main', 'git push origin main'), /不准 git push|只准一個/))
  assert.ok(flagged(mutate('      - attest-linux\n    if: always()', '      - attest-linux\n      - linux-site-publish\n    if: always()'), /notify 不接 linux-site-publish/))
  assert.ok(flagged(mutate('on:\n  push:', 'on:\n  workflow_call:\n  push:'), /workflow_call/))
  assert.ok(flagged(mutate('on:\n  push:', 'on:\n  pull_request_target:\n  push:'), /pull_request_target/))
})

test('3 權限：頂層 contents: read；id-token／attestations 只在 attest-linux；無 contents: write；壞例子會紅', () => {
  const jobs = jobsOf(strip(wf))
  for (const j of JOBS_WANT) assert.equal(sorted(permsOf(jobs[j])), sorted(TABLE[j]), j)
  assert.ok(flagged(mutate('permissions:\n  contents: read\n\n# 每個標籤', 'permissions:\n  contents: write\n\n# 每個標籤'), /contents: write|頂層/))
  assert.ok(flagged(mutate('    timeout-minutes: 90\n    permissions:\n      contents: read', '    timeout-minutes: 90\n    permissions:\n      contents: read\n      id-token: write'), /id-token 只能在|job linux 的 permissions/))
  assert.ok(flagged(mutate('      attestations: write\n', '      attestations: write\n      actions: read\n'), /job attest-linux 的 permissions/))
  assert.ok(flagged(mutate('    timeout-minutes: 90\n', ''), /linux 缺 timeout/))
})

test('4 action 全釘 40 碼 SHA：uses 至少 10 個；壞例子（@v4、短 SHA）會紅', () => {
  const uses = [...strip(wf).matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map(m => m[1])
  assert.ok(uses.length >= 10, `uses 只找到 ${uses.length}`)
  assert.ok(flagged(mutate('actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093', 'actions/download-artifact@v4'), /沒鎖到 40 位/))
  assert.ok(flagged(mutate('actions/attest-build-provenance@e8998f949152b193b063cb0ec769d69d929409be', 'actions/attest-build-provenance@e8998f9'), /沒鎖到 40 位/))
})

test('5 checkout 都 persist-credentials: false（至少 4 個）；壞例子會紅', () => {
  assert.ok(flagged(mutate('        with:\n          persist-credentials: false\n\n      # apt', '        with:\n          fetch-depth: 1\n\n      # apt'), /persist-credentials/))
})

test('6 下游看 auto、順序、notify always()：壞例子會紅', () => {
  assert.ok(flagged(mutate("    needs: guard\n    if: needs.guard.outputs.auto == 'true'\n", '    needs: guard\n'), /job linux 要有 if/))
  assert.ok(flagged(mutate('    needs: linux\n', '    needs: guard\n'), /attest-linux 要在 linux 之後/))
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
  const names = [...strip(wf).matchAll(/name="([^"]+)"/g)].map(m => m[1])
  assert.deepEqual([...new Set(names)].sort(), ['其他', '別的發版 run 在跑', '標籤與版本檔'].sort())
  for (const n of names) assert.ok(GUARD_STEPS.includes(n), `「${n}」不在 GUARD_STEPS`)
  assert.ok(![...wf.replace('name="標籤與版本檔"', 'name="標籤檢查"').matchAll(/name="([^"]+)"/g)].every(m => GUARD_STEPS.includes(m[1])))
  // linux-sign 刻意不接進通知（比照電腦版 desktop-sign），所以不要求 ALL_JOBS 認得它
  const real = JOBS_WANT.filter(j => j !== 'guard' && j !== 'notify' && j !== SIGN_JOB && j !== PUBLISH_JOB && j !== SITE_JOB)
  assert.deepEqual(real.filter(j => !ALL_JOBS.includes(j)), [], 'notify_status 認不得 workflow 的 job')
})

test('9 rust-cache save-if: false；壞例子（改成 main 才存）會紅', () => {
  assert.ok(flagged(mutate('          save-if: false', "          save-if: ${{ github.ref == 'refs/heads/main' }}"), /save-if/))
})

test('10 只收 deb 與 AppImage、SHA256SUMS 檔名不帶路徑、artifact 找不到檔就紅：壞例子會紅', () => {
  assert.ok(flagged(mutate('sha256sum -- *.deb *.AppImage > SHA256SUMS.txt', 'sha256sum ./* > SHA256SUMS.txt'), /SHA256SUMS/))
  assert.ok(flagged(mutate('          if-no-files-found: error\n          retention-days: 14', '          if-no-files-found: warn\n          retention-days: 14'), /asn-linux-unsigned/))
  assert.ok(flagged(mutate('sha256sum -c SHA256SUMS.txt', 'true'), /核對 SHA256SUMS/))
})

test('11 測試全跑、不略過：npm test、test:rust、金鑰庫、e2e、冒煙、npm run build 都在，且順序正確', () => {
  const t = jobsOf(strip(wf)).linux
  const at = s => { const i = t.indexOf(s); assert.ok(i > 0, s); return i }
  assert.ok(at('npm test') < at('npm run test:rust') && at('npm run test:rust') < at('keystore::linux') && at('keystore::linux') < at('-- npm run build') && at('-- npm run build') < at('test/ui/e2e.test.mjs') && at('test/ui/e2e.test.mjs') < at('test/smoke/smoke-ui.mjs'))
})

test('12 多行 run 都以 set -euo pipefail 開頭：壞例子會紅', () => {
  assert.ok(flagged(mutate('          set -euo pipefail\n          npm ci', '          npm ci'), /set -euo pipefail 開頭/))
})


// #1892 守門缺口：run: 區塊不得內插 ${{ }}（外部字串一律經 env:）；不准 || true、set +e、continue-on-error。
// 唯一例外（整行精確相等才放行，附理由與至少命中次數）：
const RUN_ALLOW = [
  { line: `ids=$(printf '%s\\n' "$all" | grep -vx "$RUN_ID" | grep -v '^$' || true)`, min: 1, why: '取「其他發版 run 編號」：grep 沒找到（＝沒有別的 run）回 1 是正常，不該讓 guard 紅' },
]
const runBodies = raw => {
  // 不剝註解：Actions 連 shell 註解裡的 ${{ }} 也會展開，「空白＋#」之後的東西正是要守的地方（整行 YAML 註解不會落在 run 區塊的縮排內，不受影響）
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(- )?run:[ \t]*(.*)$/.exec(lines[i])
    if (!m) continue
    // 區塊純量標頭：| 或 >，可帶縮排指示符（1～9）與保留記號，後面可接 YAML 註解（|2、|-、>+ 都算）
    if (!/^[|>](?:[1-9][+-]?|[+-][1-9]?)?(?:\s+#.*)?$/.test(m[3].trim())) { out.push([m[3]]); continue }
    const keyCol = m[1].length + (m[2] ? 2 : 0)
    const body = []
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() === '') { body.push(''); continue }
      if (lines[j].search(/\S/) <= keyCol) break
      body.push(lines[j])
    }
    out.push(body)
  }
  return out
}
/** 回違規訊息陣列，空陣列＝通過 */
const runProblems = raw => {
  const bad = []
  const bodies = runBodies(raw)
  if (bodies.length < 15) bad.push(`run 區塊命中數太少：${bodies.length}`)
  const hits = new Map(RUN_ALLOW.map(a => [a.line, 0]))
  for (const body of bodies) {
    const kept = []
    for (const l of body) {
      const t = l.trim()
      if (hits.has(t)) { hits.set(t, hits.get(t) + 1); continue }
      kept.push(l)
    }
    const text = kept.join('\n')
    const at = text.indexOf('${{')
    if (at >= 0) bad.push(`run 內不准 \${{ }}（改經 env:）：${text.slice(Math.max(0, at - 20), at + 40).replace(/\n/g, ' ')}`)
    if (/\|\|\s*true\b/.test(text)) bad.push('不准 || true（含 || 後換行再接 true）')
    if (/\bset\s+(?:-\w+\s+)*\+[a-z]*e[a-z]*\b/.test(text) || /\bset\s+\+o\s+errexit\b/.test(text)) bad.push('不准 set +e／set +eu／set +o errexit')
  }
  for (const a of RUN_ALLOW) if (hits.get(a.line) < a.min) bad.push(`白名單「${a.line.slice(0, 40)}」命中 ${hits.get(a.line)} 次，少於 ${a.min}（${a.why}）`)
  if (/continue-on-error/.test(strip(raw))) bad.push('不准 continue-on-error')
  return bad
}

test('#1892 run: 區塊不內插 ${{ }}、不用 || true／set +e／continue-on-error（白名單：guard 取其他 run 編號那行，至少命中 1 次；run 區塊至少 15 個）', () => {
  const W = wf
  assert.deepEqual(runProblems(W), [])
  assert.ok(runBodies(W).length >= 15, 'run 區塊命中數太少')
  assert.ok([...strip(W).matchAll(/^\s+\w+:\s*\$\{\{/gm)].length >= 15, 'env／with 的 ${{ }} 至少 15 處（確認外部值確實走 env:）')
})

test('#1892 壞例子：run 內加 ${{ }}、|| true、set +e、continue-on-error 會紅；白名單那行被改掉或拿掉會紅；env: 與註解裡的不算', () => {
  const W = wf
  const has = (src, re) => runProblems(src).some(m => re.test(m))
  const sub = (from, to) => { assert.ok(W.includes(from), `壞例子替換目標不存在：${from}`); return W.replace(from, () => to) }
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
  assert.equal(runBodies(`jobs:\n  a:\n    steps:\n      - run: |2\n            echo hi\n`).length, 1, '|2 縮排指示符的 run 區塊要抓得到')
  // 不誤傷：註解裡提到不算
  assert.deepEqual(runProblems(`${W}\n# echo "\${{ github.ref_name }}" || true; set +e; continue-on-error\n`), [])
})
