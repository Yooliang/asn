// #1944 手機版發版 workflow（asn-release-android.yml）的守門：只吃 android-v 標籤、Play 的 3 個 job 依 3.2 表帶 environment: release 與指定 secrets、其餘 job 沒有。
// #2782：先用 helpers/workflow-yaml.mjs 真正解析 YAML，再看解析後的結構（on、permissions、job、步驟、env、needs），不再逐行比對文字；
// 腳本內容（run）與「這段裡有沒有某個詞」的規則，吃的是解析後的值（註解已經不在裡面）。通則：
//   1. 解析不了的寫法一律判失敗；flow-style 的 on／permissions／needs 一律判失敗；
//   2. 每條規則附「至少命中 N 次」計數；3. 每條規則附「壞例子」，證明規則會紅（還原驗證）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { secretUsageProblems, allowedSecrets } from '../helpers/workflow-secrets.mjs'
import { loadWorkflow, parseFailure, flowProblems, tagTriggerProblems, topPermsProblems, usesProblems, checkoutProblems, pipefailProblems, indentProblems, runProblems, runBlocks, needsOf, permsOf, stepsOf, envNameOf, secretsOf, textOf, sorted, isMap, FORBIDDEN_TRIGGERS } from '../helpers/workflow-model.mjs'
import { statusFromNeeds } from '../../../release/notify_run.mjs'
import { JOBS, GUARD_STEPS } from '../../../release/notify_status.mjs'

const root = new URL('../../../', import.meta.url)
const FILE = '.github/workflows/asn-release-android.yml'
const DESKTOP = '.github/workflows/asn-release.yml'
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const jobsOf = raw => loadWorkflow(raw, FILE).wf.jobs

// ---- 規格 3.2 的白名單表（Play 的 3 個 job）----
const ALL_JOBS = ['guard', 'preflight-play', 'android-build', 'android-upload', 'notify']
const TABLE = {
  guard: { env: null, secrets: [], perms: { contents: 'read', actions: 'read' } },
  'preflight-play': { env: 'release', secrets: ['ASN_PLAY_SA_JSON_B64'], perms: { contents: 'read' } },
  'android-build': { env: 'release', secrets: ['ASN_GOOGLE_SERVICES_JSON', 'ASN_PLAY_UPLOAD_JKS', 'ASN_PLAY_UPLOAD_PASSWORD'], perms: { contents: 'read' } },
  'android-upload': { env: 'release', secrets: ['ASN_PLAY_SA_JSON_B64'], perms: { contents: 'read' } },
  notify: { env: null, secrets: [], perms: { contents: 'read', issues: 'write' } },
}
const SECRET_JOBS = ALL_JOBS.filter(j => TABLE[j].secrets.length)
const TIMEOUT = { 'android-build': 60 }
const AUTO_IF = "needs.guard.outputs.auto == 'true'"
const AUTO_GATED = ['preflight-play', 'android-build', 'android-upload']
const SECRET_ENV = /^\$\{\{\s*secrets\.[A-Z0-9_]+\s*\}\}$/

// #1892 守門缺口：run: 區塊不得內插 ${{ }}（外部字串一律經 env:）；不准 || true、set +e、continue-on-error。
// 唯一例外（整行精確相等才放行，附理由與至少命中次數）：
const RUN_ALLOW = [
  { line: `ids=$(printf '%s\\n' "$all" | grep -vx "$RUN_ID" | grep -v '^$' || true)`, min: 1, why: '取「其他發版 run 編號」：grep 沒找到（＝沒有別的 run）回 1 是正常，不該讓 guard 紅' },
]
const RUN_MIN = 20

/** secrets 只能經步驟的 env: 傳入（形如 KEY: ${{ secrets.X }}）；其他任何位置（run、with、job 欄位）都不准 */
const secretPlaceProblems = wf => {
  const bad = []
  const hit = l => /secrets\.(?!GITHUB_TOKEN\b)/.test(l)
  const flag = l => bad.push(`secrets 只能放在 env: 的 KEY: \${{ secrets.X }}：${l.trim()}`)
  for (const j of Object.values(wf.jobs)) {
    const { steps, ...jobRest } = j
    for (const l of textOf(jobRest).split('\n')) if (hit(l)) flag(l)
    for (const { env, ...rest } of stepsOf({ steps })) {
      for (const l of textOf(rest).split('\n')) if (hit(l)) flag(l)
      for (const [k, v] of Object.entries(isMap(env) ? env : {})) if (hit(String(v)) && !(/^[A-Z][A-Z0-9_]*$/.test(k) && SECRET_ENV.test(String(v)))) flag(`${k}: ${v}`)
    }
  }
  return bad
}

/** 檢查一份手機版發版 workflow；回違規訊息陣列，空陣列＝通過 */
export const checkAndroidRelease = raw => {
  const bad = [...secretUsageProblems(raw, allowedSecrets(FILE)), ...indentProblems(raw)]
  const { wf, error } = loadWorkflow(raw, FILE)
  if (error) return [...bad, error]
  bad.push(...flowProblems(wf), ...tagTriggerProblems(wf, 'android-v*.*.*'))
  const all = textOf(wf.doc)
  for (const s of ['--skip-smoke', 'ASN_SKIP_WEZTERM', 'ACTIONS_STEP_DEBUG', 'pull_request_target', 'workflow_dispatch']) if (all.includes(s)) bad.push(`不准出現 ${s}`)
  if (/\bset\s+-[A-Za-z]*x/.test(all) || /\bbash\s+-[A-Za-z]*x/.test(all)) bad.push('不准 set -x')
  if (/secrets\s*:\s*inherit/.test(all)) bad.push('不准 secrets: inherit')
  if (/write-all/.test(all)) bad.push('不准 write-all')
  for (const m of all.matchAll(/^contents:\s*write\b/gm)) bad.push(`不准 ${m[0].trim()}`)
  bad.push(...topPermsProblems(wf))
  const conc = isMap(wf.doc.concurrency) ? Object.entries(wf.doc.concurrency).map(([k, v]) => `${k}: ${v}`).join('|') : ''
  if (conc !== 'group: asn-release-android-${{ github.ref_name }}|cancel-in-progress: false') bad.push(`concurrency 不對：${conc}`)

  const jobs = wf.jobs
  if (Object.keys(jobs).sort().join() !== [...ALL_JOBS].sort().join()) bad.push(`job 清單不對：[${Object.keys(jobs).join(', ')}]`)
  bad.push(...secretPlaceProblems(wf))
  for (const name of ALL_JOBS) {
    const j = jobs[name]
    if (j === undefined) continue
    const want = TABLE[name]
    const p = permsOf(j)
    if (!p) bad.push(`job ${name} 缺 permissions:（job 層要明寫）`)
    else if (sorted(p) !== sorted(want.perms)) bad.push(`job ${name} 的 permissions 要是 {${sorted(want.perms)}}，現在是 {${sorted(p)}}`)
    const secrets = secretsOf(j)
    if (secrets.join() !== [...want.secrets].sort().join()) bad.push(`job ${name} 的 secrets 要是 [${want.secrets.join(', ')}]，現在是 [${secrets.join(', ')}]`)
    const env = envNameOf(j)
    if (env !== want.env) bad.push(`job ${name} 的 environment 要是 ${want.env ?? '（無）'}，現在是 ${env ?? '（無）'}`)
    const tm = String(j['timeout-minutes'] ?? '')
    if (!/^\d+$/.test(tm)) bad.push(`job ${name} 缺 timeout-minutes`)
    else if (Number(tm) !== (TIMEOUT[name] ?? 20)) bad.push(`job ${name} 的 timeout-minutes 是 ${tm}，不是規格的值`)
  }
  for (const [k, only] of [['id-token', null], ['attestations', null], ['issues', 'notify'], ['actions', 'guard']]) {
    for (const [name, j] of Object.entries(jobs)) if (name !== only && new RegExp(`^${k}:`, 'm').test(textOf(j))) bad.push(`${k} 只能在 ${only ?? '（沒有 job）'}，但 ${name} 有`)
  }
  bad.push(...usesProblems(wf, { local: true }), ...checkoutProblems(wf, 5)) // 每個 checkout 都不留憑證（#2802）
  // notify 與順序
  const nt = jobs.notify
  if (nt !== undefined) {
    if (nt.if !== 'always()') bad.push('notify 要有 if: always()')
    const got = needsOf(nt)
    for (const j of ALL_JOBS.filter(x => x !== 'notify')) if (!got.includes(j)) bad.push(`notify 的 needs 缺 ${j}`)
  }
  if (jobs['android-build'] !== undefined) {
    const n = needsOf(jobs['android-build'])
    for (const j of ['guard', 'preflight-play']) if (!n.includes(j)) bad.push(`android-build 的 needs 缺 ${j}`)
    if (/--upload|play-upload|ASN_PLAY_SA_FILE/.test(textOf(jobs['android-build']))) bad.push('android-build 不准 --upload／play-upload／服務帳戶')
  }
  if (jobs['android-upload'] !== undefined && !needsOf(jobs['android-upload']).includes('android-build')) bad.push('android-upload 要在 android-build 之後')
  for (const [name, j] of Object.entries(jobs)) if (!['preflight-play', 'android-upload'].includes(name) && /play-upload/.test(textOf(j))) bad.push(`play-upload 只能在 preflight-play 與 android-upload，但 ${name} 有`)
  if (jobs['preflight-play'] !== undefined && !/play-upload\.mjs --check-only /.test(textOf(jobs['preflight-play']))) bad.push('preflight-play 要只跑 play-upload 的 --check-only')
  // 碰 secrets 的 job：第一步 RUNNER_DEBUG 檢查、if: always() 的 rm -f 清理步驟
  for (const name of SECRET_JOBS) {
    const j = jobs[name]
    if (j === undefined) continue
    if (!textOf(stepsOf(j)[0] ?? null).includes('RUNNER_DEBUG')) bad.push(`job ${name} 的第一步要檢查 RUNNER_DEBUG`)
    if (!stepsOf(j).some(s => s.if === 'always()' && typeof s.run === 'string' && /^\s*rm -f /.test(s.run))) bad.push(`job ${name} 要有 if: always() 的 rm -f 清理步驟`)
  }
  // 開關接線
  const g = jobs.guard ?? {}
  const gt = textOf(g)
  if (!/ASN_RELEASE_AUTO:\s*\$\{\{\s*vars\.ASN_RELEASE_AUTO\s*\}\}/.test(gt)) bad.push('guard 要從 vars.ASN_RELEASE_AUTO 讀開關')
  if (!gt.includes('[ "${ASN_RELEASE_AUTO:-}" = "true" ]')) bad.push('開關判斷要是「恰為 true」（未設定用 :- 當空字串）')
  if (!/^\$\{\{\s*steps\.auto\.outputs\.auto\s*\}\}$/.test(String(g.outputs?.auto ?? ''))) bad.push('guard 要輸出 auto')
  if (!/^\$\{\{\s*steps\.code\.outputs\.version_code\s*\}\}$/.test(String(g.outputs?.version_code ?? ''))) bad.push('guard 要輸出 version_code')
  for (const name of AUTO_GATED) if (jobs[name] !== undefined && jobs[name].if !== AUTO_IF) bad.push(`job ${name} 要有 if: ${AUTO_IF}`)
  bad.push(...pipefailProblems(wf))
  return bad
}

const wf = read(FILE)
const flagged = (src, re) => {
  const p = checkAndroidRelease(src)
  assert.equal(parseFailure(p), undefined, '壞例子本身要是合法的 YAML（否則只是被解析失敗擋下，沒測到那條規則）')
  return p.some(m => re.test(m))
}
const mutate = (from, to) => {
  assert.ok(wf.includes(from), `壞例子的替換目標不存在：${from}`)
  return wf.replace(from, to)
}

test('手機版 workflow 存在、掃得到全部 job，且通過全部守門', () => {
  assert.ok(wf.length > 3000, 'workflow 不見了或是空的')
  assert.deepEqual(Object.keys(jobsOf(wf)), ALL_JOBS)
  assert.deepEqual(checkAndroidRelease(wf), [])
})

test('1 只吃 android-v 標籤：on 只有 push＋tags 一條規則；標籤規則不是 v*.*.*（不會連電腦版標籤一起吃）；沒有 workflow_dispatch／pull_request', () => {
  const { on } = loadWorkflow(wf, FILE).wf
  assert.ok(isMap(on) && textOf(on).split('\n').length >= 3, 'on: 區塊讀不到，規則可能失效')
  assert.deepEqual(on, { push: { tags: ['android-v*.*.*'] } })
  for (const k of FORBIDDEN_TRIGGERS) assert.ok(!textOf(on).split('\n').some(l => l.startsWith(`${k}:`)), k)
  // 電腦版那份不吃 android- 標籤：它的規則是 'v*.*.*'，GitHub 的標籤樣式從頭比對，android-v0.2.38 不符
  const d = loadWorkflow(read(DESKTOP), DESKTOP).wf.on
  assert.deepEqual(d.push.tags, ['v*.*.*']); assert.doesNotMatch(textOf(d), /android/)
})

test('2 secrets：只在 3.2 表指定的 3 個 job、都有 environment: release、其餘 job 沒有、只經 env:（至少命中 5 次）', () => {
  const w = loadWorkflow(wf, FILE).wf
  const all = textOf(w.doc)
  const hits = [...all.matchAll(/secrets\.(?!GITHUB_TOKEN\b)[A-Za-z0-9_]+/g)]
  assert.ok(hits.length >= 5, `secrets 只找到 ${hits.length} 處，規則可能失效`)
  assert.equal([...all.matchAll(/^environment:\s*release\s*$/gm)].length, 3)
  assert.doesNotMatch(all, /secrets\s*:\s*inherit/)
  assert.deepEqual(SECRET_JOBS, ['preflight-play', 'android-build', 'android-upload'])
  for (const j of ALL_JOBS) {
    assert.deepEqual(secretsOf(w.jobs[j]), [...TABLE[j].secrets].sort(), j)
    assert.equal(envNameOf(w.jobs[j]), TABLE[j].env, j)
  }
  assert.deepEqual(secretPlaceProblems(w), [])
  // 名稱白名單登記的就是這 3 個 job 用到的聯集
  assert.deepEqual([...allowedSecrets(FILE)].sort(), [...new Set(SECRET_JOBS.flatMap(j => TABLE[j].secrets))].sort())
})

test('2 secrets：電腦版 workflow、演練檔與 .github/actions/ 沒有 environment: release 以外的 environment（名稱白名單由 workflow-secrets.test.mjs 逐檔守）', () => {
  const dir = new URL('.github/workflows/', root)
  const others = fs.readdirSync(dir).filter(f => /\.ya?ml$/.test(f)).map(f => `.github/workflows/${f}`).filter(f => f !== FILE)
  assert.ok(others.length >= 3, `其他 workflow 只找到 ${others.length} 個，規則可能失效`)
  assert.ok(others.includes(DESKTOP))
  for (const f of others) {
    const s = textOf(loadWorkflow(read(f), f).wf.doc)
    // 電腦版與 Linux 版（#2022 ②-1）只准各自的簽章 job 掛 environment: release 一次
    if (f === DESKTOP || f === '.github/workflows/asn-release-linux.yml') assert.deepEqual([...s.matchAll(/^environment\s*:\s*(\S+)/gm)].map(m => m[1]), ['release'], f)
    if (f.includes('rehearsal')) assert.doesNotMatch(s, /^environment\s*:/m, f)
  }
  const actions = fs.readdirSync(new URL('.github/actions/', root), { recursive: true }).map(String).filter(f => /\.ya?ml$/.test(f))
  assert.ok(actions.length >= 1)
  for (const f of actions) assert.doesNotMatch(textOf(loadWorkflow(read(`.github/actions/${f.replaceAll('\\', '/')}`), f).wf.doc), /^environment:/m, f)
})

test('3 權限：逐 job 比對 3.2 表；頂層只有 contents: read；全檔無 contents: write；id-token／attestations 沒有；issues 只在 notify；actions 只在 guard', () => {
  const w = loadWorkflow(wf, FILE).wf
  assert.equal(Object.values(w.jobs).filter(j => j.permissions !== undefined).length, 5)
  for (const j of ALL_JOBS) assert.equal(sorted(permsOf(w.jobs[j])), sorted(TABLE[j].perms), j)
  assert.deepEqual(w.perms, { contents: 'read' })
  assert.doesNotMatch(textOf(w.doc), /contents:\s*write|write-all|id-token|attestations/)
  for (const [k, only] of [['issues', 'notify'], ['actions', 'guard']]) {
    const have = Object.entries(w.jobs).filter(([, j]) => k in (permsOf(j) ?? {})).map(([n]) => n)
    assert.deepEqual(have, [only], k)
  }
})

test('3 timeout：android-build 60 分鐘，其餘 4 個 job 各 20 分鐘', () => {
  const jobs = jobsOf(wf)
  for (const j of ALL_JOBS) assert.equal(Number(jobs[j]['timeout-minutes']), TIMEOUT[j] ?? 20, j)
})

test('4 action 釘 SHA：uses: 至少 10 個、全是 40 位 commit 或 ./.github/actions/', () => {
  const w = loadWorkflow(wf, FILE).wf
  assert.deepEqual(usesProblems(w, { local: true, min: 10 }), [])
})

test('5 順序與 notify：always()、needs 含其他全部 job；android-build 在 guard 與 preflight-play 之後；android-upload 在 android-build 之後；沒有電腦版／官網的 job', () => {
  const jobs = jobsOf(wf)
  assert.deepEqual(needsOf(jobs.notify), ALL_JOBS.filter(j => j !== 'notify'))
  assert.equal(jobs.notify.if, 'always()')
  assert.equal(envNameOf(jobs.notify), null)
  assert.deepEqual(needsOf(jobs['android-build']), ['guard', 'preflight-play'])
  assert.ok(needsOf(jobs['android-upload']).includes('android-build'))
  assert.ok(needsOf(jobs['preflight-play']).includes('guard'))
  for (const j of ['desktop', 'attest', 'site-draft']) assert.equal(jobs[j], undefined, `${j} 是電腦版的 job`)
  assert.deepEqual(ALL_JOBS.filter(j => j !== 'guard' && j !== 'notify').filter(j => !JOBS.includes(j)), [], 'notify_status 的 job 清單與 workflow 不一致')
})

test('6 碰 secrets 的 3 個 job：第一步 RUNNER_DEBUG 檢查、if: always() 的 rm -f 清理；不准略過冒煙；多行 run 以 set -euo pipefail 開頭（至少 15 次）', () => {
  const w = loadWorkflow(wf, FILE).wf
  const all = textOf(w.doc)
  for (const s of ['--skip-smoke', 'ASN_SKIP_WEZTERM', 'ACTIONS_STEP_DEBUG']) assert.ok(!all.includes(s), s)
  assert.equal(SECRET_JOBS.length, 3)
  for (const j of SECRET_JOBS) {
    assert.ok(textOf(stepsOf(w.jobs[j])[0]).includes('RUNNER_DEBUG'), j)
    assert.ok(stepsOf(w.jobs[j]).some(s => s.if === 'always()' && /^\s*rm -f /.test(s.run ?? '')), j)
  }
  assert.ok([...all.matchAll(/set -euo pipefail/g)].length >= 15, 'set -euo pipefail 命中數太少')
})

test('各 job 的接線：android-build 不帶 --upload、開硬擋、NDK 固定版與 ring 編譯器環境；android-upload 不 npm ci；preflight-play 只做 --check-only', () => {
  const jobs = jobsOf(wf)
  const b = textOf(jobs['android-build'])
  assert.match(b, /ASN_REQUIRE_UPLOAD_KEY:\s*1/)
  assert.match(b, /node \.\.\/release\/release-play\.mjs\s*$/m)
  assert.doesNotMatch(b, /--upload|play-upload|ASN_PLAY_SA_FILE|--skip-smoke/)
  assert.match(b, /ASN_NDK_VERSION:\s*\d+\.\d+\.\d+/)
  for (const k of ['NDK_HOME=', 'CC_aarch64_linux_android=', 'AR_aarch64_linux_android=', 'CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=', 'test -x']) assert.ok(b.includes(k), `缺 ${k}`)
  assert.ok(b.includes('GITHUB_SHA'), '要確認 HEAD 等於標籤 commit')
  assert.ok(b.indexOf('缺上傳金鑰就失敗') > 0 && b.indexOf('缺 google-services.json 就失敗') > 0, '兩個缺檔要各一步')
  assert.match(b, /name:\s*asn-aab/)
  const u = textOf(jobs['android-upload'])
  assert.doesNotMatch(u, /npm ci|gradle|asn-node-setup|ASN_PLAY_UPLOAD|ASN_GOOGLE/)
  assert.match(u, /play-upload\.mjs "--aab=/)
  assert.match(textOf(jobs['preflight-play']), /play-upload\.mjs --check-only /)
  assert.doesNotMatch(textOf(jobs['preflight-play']), /npm ci|asn-node-setup|--aab/)
})

test('guard：標籤檢查帶 --prefix android-v；算 version_code；查的是 android workflow 的 run；沒有 CHANGELOG 官網預檢與 Release 狀態檢查（那是電腦版的事）', () => {
  const g = textOf(jobsOf(wf).guard)
  assert.match(g, /node release\/tag_check\.mjs "\$TAG" --prefix android-v/)
  assert.match(g, /playVersionCode/); assert.ok(g.includes('./release/play-version.mjs'))   // 這一步在倉庫根目錄跑 node -e，路徑從根算
  assert.ok(g.includes('workflows/asn-release-android.yml/runs'))
  assert.doesNotMatch(g, /workflows\/asn-release\.yml|site_record_check|releaseState|github_release/)
})

test('guard 的「記錄卡在哪一步」輸出的每個名字都在通知的固定白名單裡（不然 notify 會悄悄丟掉步驟名）', () => {
  const names = [...wf.matchAll(/name="([^"]+)"/g)].map(m => m[1])
  assert.ok(names.length >= 4, `只找到 ${names.length} 個步驟名`)
  for (const n of names) assert.ok(GUARD_STEPS.includes(n), `workflow 輸出「${n}」，但 GUARD_STEPS 沒有它`)
  assert.ok(![...wf.replace('name="Play 版號計算"', 'name="版號"').matchAll(/name="([^"]+)"/g)].every(m => GUARD_STEPS.includes(m[1])))
})

test('notify_run：只有 Play 系列 job 的 needs → 文字只講 Play（成功講 Play 內部測試已就緒、不提安裝檔；失敗點名 Play 步驟）', () => {
  const PLAY = ['preflight-play', 'android-build', 'android-upload']
  const RUN = 'https://github.com/Yooliang/asn/actions/runs/9'
  const needs = over => ({ guard: { result: 'success', outputs: { auto: 'true', version: '0.2.38' } }, ...Object.fromEntries(PLAY.map(j => [j, { result: 'success' }])), ...over })
  const done = statusFromNeeds(needs(), { runUrl: RUN })
  assert.match(done.text, /【CI 完成】v0\.2\.38/); assert.match(done.text, /Play 內部測試已就緒/); assert.doesNotMatch(done.text, /安裝檔|要簽|異常/)
  const up = statusFromNeeds(needs({ 'android-upload': { result: 'failure' } }), { runUrl: RUN })
  assert.match(up.text, /Play 上傳失敗/); assert.doesNotMatch(up.text, /電腦版|異常/)
  const pre = statusFromNeeds(needs({ 'preflight-play': { result: 'failure' }, 'android-build': { result: 'skipped' }, 'android-upload': { result: 'skipped' } }))
  assert.match(pre.text, /版號預檢/); assert.doesNotMatch(pre.text, /異常|不明/)
  const gf = statusFromNeeds({ guard: { result: 'failure', outputs: { auto: 'false', version: '' } } }, { runUrl: RUN, guardStep: 'Play 版號計算' })
  assert.match(gf.text, /卡在：Play 版號計算/)
  assert.match(statusFromNeeds({ guard: { result: 'success', outputs: { auto: 'false', version: '0.2.38' } } }).text, /【發版略過】/)
})

test('auto 開關接線：下游 3 個 job 都看 auto', () => {
  const jobs = jobsOf(wf)
  assert.equal(AUTO_GATED.filter(j => jobs[j].if === AUTO_IF).length, 3)
})

// ---- 壞例子：每條規則都要真的會紅 ----
test('壞例子 1：加 workflow_dispatch／pull_request／branches、標籤改成 v*.*.*、多一條標籤規則會紅', () => {
  assert.ok(flagged(mutate('on:\n  push:', 'on:\n  workflow_dispatch:\n  push:'), /workflow_dispatch/))
  assert.ok(flagged(mutate('on:\n  push:', 'on:\n  pull_request:\n  push:'), /on: 只能有 push|不准有 pull_request/))
  assert.ok(flagged(mutate("    tags:\n      - 'android-v*.*.*'", "    branches:\n      - main\n    tags:\n      - 'android-v*.*.*'"), /on\.push 底下只能有 tags|branches/))
  assert.ok(flagged(mutate("      - 'android-v*.*.*'", "      - 'v*.*.*'"), /標籤規則只能是/))
  assert.ok(flagged(mutate("      - 'android-v*.*.*'", "      - 'android-v*.*.*'\n      - 'v*.*.*'"), /標籤規則只能是/))
})

test('壞例子：flow-style 的 on／permissions／needs 一律紅', () => {
  assert.ok(flagged('on: [push]\npermissions:\n  contents: read\n', /flow-style 的 on/))
  assert.ok(flagged(mutate('permissions:\n  contents: read\n\n# 每個標籤', 'permissions: {contents: read}\n\n# 每個標籤'), /flow-style 的 permissions/))
  assert.ok(flagged(mutate('  preflight-play:\n    needs: guard', '  preflight-play:\n    needs: [guard]'), /flow-style 的 needs/))
})

test('壞例子 2：guard 加 secrets、白名單 job 拿到別的 secret／少一個、secrets 放進 run、secrets: inherit、environment 搬走或亂加都會紅；註解與 GITHUB_TOKEN 不算', () => {
  const tagStep = '          TAG: ${{ github.ref_name }}\n        run: |\n          set -euo pipefail\n          node release/tag_check.mjs'
  assert.ok(flagged(mutate(tagStep, tagStep.replace('        run: |', '          X: ${{ secrets.ASN_X }}\n        run: |')), /job guard 的 secrets/))
  assert.ok(flagged(mutate('SA_B64: ${{ secrets.ASN_PLAY_SA_JSON_B64 }}', 'SA_B64: ${{ secrets.ASN_PLAY_UPLOAD_PASSWORD }}'), /secrets 要是/))
  assert.ok(flagged(mutate('          UPLOAD_PASSWORD: ${{ secrets.ASN_PLAY_UPLOAD_PASSWORD }}\n', ''), /job android-build 的 secrets/))
  assert.ok(flagged(mutate('          set -euo pipefail\n          node ../release/release-play.mjs', '          set -euo pipefail\n          echo ${{ secrets.ASN_PLAY_UPLOAD_PASSWORD }}\n          node ../release/release-play.mjs'), /secrets 只能放在 env/))
  assert.ok(flagged(mutate('  notify:\n    needs:', '  notify:\n    environment: release\n    needs:'), /job notify 的 environment/))
  assert.ok(flagged(mutate('    environment: release\n    timeout-minutes: 60\n', '    timeout-minutes: 60\n'), /job android-build 的 environment 要是 release/))
  assert.ok(flagged(`${wf}\n    secrets: inherit\n`, /secrets: inherit/))
  assert.ok(!flagged(`${wf}\n# secrets.ASN_X environment: release 只是註解\n`, /secrets|environment/), '註解裡的不算')
  assert.ok(!checkAndroidRelease(mutate('GH_TOKEN: ${{ github.token }}', 'GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}')).some(m => /secrets/.test(m)), 'GITHUB_TOKEN 例外')
})

test('壞例子 3：加 contents: write、id-token、issues 放到別處、少寫權限、timeout 拿掉或改錯都會紅', () => {
  assert.ok(flagged(mutate('permissions:\n  contents: read\n\n# 每個標籤', 'permissions:\n  contents: write\n\n# 每個標籤'), /contents: write|頂層 permissions/))
  assert.ok(flagged(mutate('    timeout-minutes: 60\n    permissions:\n      contents: read', '    timeout-minutes: 60\n    permissions:\n      contents: write'), /contents: write|job android-build 的 permissions/))
  assert.ok(flagged(mutate('    timeout-minutes: 60\n    permissions:\n      contents: read', '    timeout-minutes: 60\n    permissions:\n      contents: read\n      id-token: write'), /id-token/))
  assert.ok(flagged(mutate('      contents: read\n      issues: write', '      issues: write'), /job notify 的 permissions/))
  assert.ok(flagged(mutate('    timeout-minutes: 60\n', ''), /android-build 缺 timeout-minutes/))
  assert.ok(flagged(mutate('    timeout-minutes: 60\n', '    timeout-minutes: 20\n'), /android-build 的 timeout-minutes/))
  assert.ok(flagged(mutate('    environment: release\n    timeout-minutes: 20\n    permissions:\n      contents: read\n    defaults:\n      run:\n        shell: bash\n    steps:\n      - name: 不准開除錯記錄', '    environment: release\n    timeout-minutes: 90\n    permissions:\n      contents: read\n    defaults:\n      run:\n        shell: bash\n    steps:\n      - name: 不准開除錯記錄'), /timeout-minutes/))
})

test('壞例子 4：action 改 @v4、換成短 SHA、本地路徑不在 .github/actions/ 都會紅', () => {
  assert.ok(flagged(mutate('actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2', 'actions/upload-artifact@v4'), /沒鎖到 40 位/))
  assert.ok(flagged(mutate('actions/setup-java@c5195efecf7bdfc987ee8bae7a71cb8b11521c00', 'actions/setup-java@c5195ef'), /沒鎖到 40 位/))
  assert.ok(flagged(mutate('uses: ./.github/actions/asn-node-setup', 'uses: ./scripts/evil'), /本地 action 只能放/))
})

test('#2802 壞例子：5 個 checkout 任何一個把 persist-credentials 改成 true 都會紅', () => {
  assert.equal(wf.split('persist-credentials: false').length - 1, 5)
  for (let i = 0; i < 5; i++) {
    let n = 0
    const src = wf.replace(/persist-credentials: false/g, m => (n++ === i ? 'persist-credentials: true' : m))
    assert.ok(flagged(src, /checkout 沒有 persist-credentials: false/), `第 ${i + 1} 個`)
  }
})

test('壞例子 5：notify 拿掉 if: always()／少 needs；android-build 缺 preflight-play；android-upload 不在 android-build 之後；play-upload 出現在別的 job 會紅', () => {
  assert.ok(flagged(mutate('    if: always()\n    runs-on: ubuntu-24.04\n    timeout-minutes: 20\n    permissions:\n      contents: read\n      issues: write', '    runs-on: ubuntu-24.04\n    timeout-minutes: 20\n    permissions:\n      contents: read\n      issues: write'), /notify 要有 if: always/))
  assert.ok(flagged(mutate('      - android-build\n      - android-upload\n    if: always()', '      - android-build\n    if: always()'), /notify 的 needs 缺 android-upload/))
  assert.ok(flagged(mutate('    needs:\n      - guard\n      - preflight-play\n    if:', '    needs:\n      - guard\n    if:'), /android-build 的 needs 缺 preflight-play/))
  assert.ok(flagged(mutate('      - guard\n      - android-build\n    if:', '      - guard\n    if:'), /android-upload 要在 android-build 之後/))
  assert.ok(flagged(mutate('node ../release/release-play.mjs\n', 'node ../release/release-play.mjs --upload\n'), /android-build 不准/))
  assert.ok(flagged(mutate('node ../release/play-upload.mjs --check-only', 'node ../release/play-upload.mjs'), /preflight-play 要只跑/))
  assert.ok(flagged(mutate('          node release/notify_run.mjs', '          node ../release/play-upload.mjs\n          node release/notify_run.mjs'), /play-upload 只能在/))
})

test('壞例子 6：--skip-smoke／ACTIONS_STEP_DEBUG／set -x 會紅；拿掉 RUNNER_DEBUG 檢查或 if: always() 的 rm -f 會紅；多行 run 沒有 set -euo pipefail 會紅；註解裡提到不算', () => {
  for (const s of ['--skip-smoke', 'ASN_SKIP_WEZTERM', 'ACTIONS_STEP_DEBUG']) {
    assert.ok(flagged(mutate('          node ../release/release-play.mjs', `          node ../release/release-play.mjs ${s}`), new RegExp(s)), s)
    assert.ok(!flagged(`${wf}\n# ${s}\n`, new RegExp(s)), `${s} 在註解裡不該算`)
  }
  assert.ok(flagged(mutate('          node ../release/release-play.mjs', '          set -x\n          node ../release/release-play.mjs'), /set -x/))
  assert.ok(flagged(mutate('        run: rm -f "$RUNNER_TEMP/play-sa.json"\n\n  # ---- 2.', '        run: echo done\n\n  # ---- 2.'), /job preflight-play 要有 if: always/))
  assert.ok(flagged(mutate('        run: rm -f "$RUNNER_TEMP/play-key/upload.jks"', '        run: echo "$RUNNER_TEMP/play-key/upload.jks"'), /job android-build 要有 if: always/))
  assert.ok(flagged(wf.replaceAll('RUNNER_DEBUG', 'XRUNNER'), /RUNNER_DEBUG/))
  assert.ok(flagged(mutate('          set -euo pipefail\n          node ../release/release-play.mjs', '          node ../release/release-play.mjs'), /set -euo pipefail 開頭/))
})

test('壞例子：auto 開關接線拿掉、改成 != false、下游 job 沒看 auto、version_code 輸出拿掉、縮排有 tab 或奇數空白會紅', () => {
  assert.ok(flagged(mutate('[ "${ASN_RELEASE_AUTO:-}" = "true" ]', '[ "${ASN_RELEASE_AUTO:-}" != "false" ]'), /恰為 true/))
  assert.ok(flagged(mutate('ASN_RELEASE_AUTO: ${{ vars.ASN_RELEASE_AUTO }}', 'ASN_RELEASE_AUTO: ${{ inputs.auto }}'), /vars\.ASN_RELEASE_AUTO/))
  assert.ok(flagged(mutate("    needs: guard\n    if: needs.guard.outputs.auto == 'true'\n    runs-on: ubuntu-24.04\n    environment: release", '    needs: guard\n    runs-on: ubuntu-24.04\n    environment: release'), /job preflight-play 要有 if/))
  assert.ok(flagged(mutate('      version_code: ${{ steps.code.outputs.version_code }}\n', ''), /guard 要輸出 version_code/))
  // 縮排壞掉的檔本身就不是合法的 YAML：解析失敗之外，排版規則也要點名「有 tab」「縮排不是 2 的倍數」
  assert.ok(checkAndroidRelease(mutate('    timeout-minutes: 60\n', '\ttimeout-minutes: 60\n')).some(m => /有 tab/.test(m)))
  assert.ok(checkAndroidRelease(mutate('    timeout-minutes: 60\n', '   timeout-minutes: 60\n')).some(m => /縮排不是 2 的倍數/.test(m)))
})

// ---- #1946 一審：Play 上傳收不回來，上傳前一定要核對 AAB 的 sha256 等於建置 job 的輸出 ----
const uploadHashProblems = src => {
  const jobs = jobsOf(src)
  const problems = []
  const b = jobs['android-build'] ?? {}
  const u = textOf(jobs['android-upload'] ?? {})
  if (!/^\$\{\{\s*steps\.aab\.outputs\.sha256\s*\}\}$/.test(String(b.outputs?.aab_sha256 ?? ''))) problems.push('android-build 沒有輸出 aab_sha256')
  const check = u.indexOf('核對 AAB 的 SHA256')
  const upload = u.indexOf('play-upload.mjs "--aab=')
  if (check < 0) problems.push('android-upload 沒有「核對 AAB 的 SHA256」那一步')
  if (!/WANT:\s*\$\{\{\s*needs\.android-build\.outputs\.aab_sha256\s*\}\}/.test(u)) problems.push('期望的雜湊不是來自 android-build 的輸出')
  if (!/test -n "\$WANT" && test "\$got" = "\$WANT"/.test(u)) problems.push('沒有比對「實際雜湊 = 建置輸出」（或沒擋空值）')
  if (!/sha256sum -c SHA256SUMS\.txt/.test(u)) problems.push('沒有核對 SHA256SUMS.txt')
  if (check >= 0 && upload >= 0 && check > upload) problems.push('核對雜湊排在上傳之後')
  return problems
}

test('#1946 android-upload：上傳前核對 AAB 的 sha256 等於建置 job 的輸出（空值也擋）；核對排在上傳之前（至少 6 條規則命中）', () => {
  assert.deepEqual(uploadHashProblems(wf), [])
})

test('#1946 壞例子：拿掉比對那行、期望值改成別處、不擋空值、核對排到上傳之後、建置沒輸出雜湊、拿掉整個核對步驟都會紅', () => {
  const bad = (from, to, re) => assert.ok(uploadHashProblems(mutate(from, to)).some(m => re.test(m)), `${from.slice(0, 40)} → ${re}`)
  bad('          test -n "$WANT" && test "$got" = "$WANT" || { echo "AAB 的 SHA256 與建置 job 的輸出不一致" >&2; exit 1; }\n', '', /沒有比對/)
  bad('WANT: ${{ needs.android-build.outputs.aab_sha256 }}', 'WANT: ${{ needs.guard.outputs.version }}', /不是來自 android-build/)
  bad('test -n "$WANT" && test "$got" = "$WANT"', 'test "$got" = "$WANT"', /沒有比對/)
  bad('      aab_sha256: ${{ steps.aab.outputs.sha256 }}\n', '', /沒有輸出 aab_sha256/)
  bad('          sha256sum -c SHA256SUMS.txt\n', '          true\n', /SHA256SUMS/)
  bad('      - name: 核對 AAB 的 SHA256', '      - name: 略過的步驟', /沒有「核對 AAB 的 SHA256」/)
})

// ---- 正式 run 44753597348：android-build 少了「檢查中文字型」，冒煙 3 個情境每個都等滿 6 秒才判失敗 ----
const fontProblems = src => {
  const b = textOf(jobsOf(src)['android-build'] ?? {})
  const problems = []
  const font = b.indexOf('name: 檢查中文字型')
  const java = b.indexOf('actions/setup-java@')
  const smoke = b.indexOf('node ../release/release-play.mjs')
  if (font < 0) problems.push('android-build 沒有「檢查中文字型」那一步')
  if (!/\$\(fc-list :lang=zh\)/.test(b)) problems.push('沒有用 fc-list :lang=zh 檢查中文字型')
  if (!/apt-install\.sh"? --no-install-recommends fonts-noto-cjk/.test(b)) problems.push('沒有用共用的 apt-install.sh 補裝 fonts-noto-cjk')
  if (!/裝完仍然沒有中文字型[\s\S]{0,40}exit 1/.test(b)) problems.push('裝完仍沒有中文字型時沒有直接失敗')
  if (font >= 0 && smoke >= 0 && font > smoke) problems.push('檢查中文字型排在建置（冒煙）之後')
  if (font >= 0 && java >= 0 && font < java) problems.push('檢查中文字型排在 setup-java 之前')
  return problems
}

test('android-build 一定有中文字型檢查：在 setup-java 之後、建置（含冒煙）之前；補裝 fonts-noto-cjk、裝不起來就失敗（至少 6 條規則）', () => {
  assert.deepEqual(fontProblems(wf), [])
})

test('壞例子：拿掉字型檢查整步、不用 fc-list、不補裝、裝不起來不失敗、排到建置之後、排在 setup-java 之前都會紅', () => {
  const step = wf.slice(wf.indexOf('      # 冒煙測試的長名字省略號'), wf.indexOf('      - uses: ./.github/actions/asn-node-setup'))
  assert.ok(step.includes('name: 檢查中文字型'), '找不到字型檢查那一段')
  const flag = (src, re) => assert.ok(fontProblems(src).some(m => re.test(m)), String(re))
  flag(wf.replace(step, ''), /沒有「檢查中文字型」/)
  flag(wf.replaceAll('$(fc-list :lang=zh)', '$(fc-list)'), /fc-list :lang=zh/)
  flag(wf.replaceAll('/apt-install.sh" --no-install-recommends fonts-noto-cjk', '/true"'), /apt-install/)
  flag(wf.replace('裝完仍然沒有中文字型" >&2; exit 1;', '裝完仍然沒有中文字型" >&2;'), /沒有直接失敗/)
  flag(wf.replace(step, '').replace('      - name: 算 AAB 的 SHA256', `${step}      - name: 算 AAB 的 SHA256`), /建置（冒煙）之後/)
  flag(wf.replace(step, '').replace('      - uses: actions/setup-java@', `${step}      - uses: actions/setup-java@`), /setup-java 之前/)
})

test('#1892 run: 區塊不內插 ${{ }}、不用 || true／set +e／continue-on-error（白名單：guard 取其他 run 編號那行，至少命中 1 次；run 區塊至少 20 個）', () => {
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
  // 二審補：run 內文「空白＋#」之後藏的東西、|| 換行接 true、set +eu／set +o errexit 都要抓到
  assert.ok(has(sub(anchor, `${anchor}          echo "x #"; echo \${{ github.ref_name }}\n`), /\$\{\{/))
  assert.ok(has(sub(anchor, `${anchor}          echo "b #1"; npm test || true\n`), /\|\| true/))
  assert.ok(has(sub(anchor, `${anchor}          npm test ||\n            true\n`), /\|\| true/))
  assert.ok(has(sub(anchor, `${anchor}          set +eu\n`), /set \+e/))
  assert.ok(has(sub(anchor, `${anchor}          set +o errexit\n`), /set \+e/))
  // 不誤傷：註解裡提到不算
  assert.deepEqual(runProblems(loadWorkflow(`${wf}\n# echo "\${{ github.ref_name }}" || true; set +e; continue-on-error\n`, FILE).wf, { min: RUN_MIN, allow: RUN_ALLOW }), [])
})

test('#2246 接線：android-upload 的上傳步驟有 id: upload，job outputs 帶出 alpha_status／alpha_kind 給 notify', () => {
  const u = jobsOf(wf)['android-upload']
  assert.equal(u.outputs.alpha_status, '${{ steps.upload.outputs.alpha_status }}')
  assert.equal(u.outputs.alpha_kind, '${{ steps.upload.outputs.alpha_kind }}')
  const step = stepsOf(u).find(s => s.id === 'upload')
  assert.ok(step && step['working-directory'] === 'app')
})
