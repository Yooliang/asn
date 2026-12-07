// ARM（aarch64）WezTerm 包的發佈判斷（#2863 2b）。對既有 release 一律「只加不換」：只上傳新名稱，不覆蓋、不移除任何東西。
// 子指令：
//   prepare <dist-aarch64>  檢查 ARM 產物剛好兩個，產生 SHA256SUMS.aarch64 與 SOURCE.aarch64.txt（新版發佈與追加共用，由 wezterm-release-prepare.sh 與 check 呼叫）
//   check   <dist-aarch64>  追加前：核對 release、原始碼零差異、沒有同名資產，存下目前資產清單，再做 prepare（之後 workflow 做 attest）
//   upload  <dist-aarch64>  attest 之後：逐一上傳（先兩個包、再兩個文字檔），最後核對舊資產一個都沒變、只多這四個
// 任何一步不符就丟錯、非零結束，不做任何補救。
// asn.4 及更早的 release 因腳本路徑不同（#2697 之前是 .github/scripts），步驟比對不會通過，不能再追加。
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parseWorkflowYaml } from '../../app/test/helpers/workflow-yaml.mjs'

export const ARM_LABELS = Object.freeze(['Debian12', 'Ubuntu22.04'])
export const SUMS_NAME = 'SHA256SUMS.aarch64'
export const SOURCE_NAME = 'SOURCE.aarch64.txt'
export const PINS_PATH = 'build/wezterm-pins.json'
export const WORKFLOW_PATH = '.github/workflows/wezterm-build.yml'
export const PATCH_DIR = 'patches/wezterm'
// 腳本曾從第一個資料夾搬到第二個（#2697），所以只用檔名對、比內容，不比路徑
export const SCRIPT_DIRS = Object.freeze(['.github/scripts', 'build/wezterm'])
// 影響產物的腳本：前三支決定原始碼與二進位內容、打包方式；後兩支在同一個建置容器裡、打包前執行，是產物放行前的實測
export const PRODUCT_SCRIPTS = Object.freeze([
  'wezterm-src-prepare.sh', 'wezterm-apply-patches.sh', 'wezterm-build-linux.sh', 'wezterm-mux-smoke.sh', 'wezterm-heartbeat-test.sh',
])
// build-linux 的 job 層只准這些鍵；env、container、defaults、services 這類會改變步驟執行環境的一律擋
export const BUILD_JOB_KEYS = Object.freeze(['name', 'runs-on', 'timeout-minutes', 'strategy', 'steps', 'needs', 'if'])

const fail = msg => { throw new Error(msg) }
const need = (env, k) => env[k] || fail(`缺少環境變數 ${k}`)
const sha256File = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')

export function tarballNames(env) {
  return ARM_LABELS.map(l => `wezterm-${need(env, 'UPSTREAM_TAG')}-${need(env, 'ASN_SUFFIX')}.${l}.aarch64.tar.xz`)
}
/** 要上傳的四個名稱，順序就是上傳順序：兩個包在前、兩個文字檔在後 */
export const uploadNames = env => [...tarballNames(env), SUMS_NAME, SOURCE_NAME]

/** 產生兩個文字檔。dir 裡只准剛好兩個這一版的 ARM 包 */
export function prepare(dir, env, { sourceNote = '', log = console.log } = {}) {
  const want = tarballNames(env)
  const got = fs.readdirSync(dir).sort()
  if (got.join('\n') !== [...want].sort().join('\n')) {
    fail(`ARM 產物必須剛好是這兩個：${want.join('、')}；實際是：${got.join('、') || '（空的）'}`)
  }
  const sums = want.map(n => `${sha256File(path.join(dir, n))}  ${n}\n`).join('')
  fs.writeFileSync(path.join(dir, SUMS_NAME), sums)
  fs.writeFileSync(path.join(dir, SOURCE_NAME), [
    `WezTerm ${need(env, 'UPSTREAM_TAG')}（ASN 自行建置 ${need(env, 'ASN_SUFFIX')} 的 ARM（aarch64）包，多套用上游 #7706 與 ASN 修補）`,
    `上游：https://github.com/wezterm/wezterm  tag ${env.UPSTREAM_TAG}  commit ${need(env, 'UPSTREAM_SHA')}`,
    `額外套用：上游 commit ${need(env, 'PATCH_SHA')}（#7706）；ASN 修補 patches/wezterm/（清單見 docs/design/WEZTERM-自建修改清單.md）`,
    `Rust：${need(env, 'RUST_VERSION')}；cargo build --locked --release`,
    `建置紀錄：${need(env, 'RUN_URL')}（commit ${need(env, 'COMMIT_SHA')}）`,
    ...(sourceNote ? [sourceNote] : []),
    `驗證：gh attestation verify <檔案> -R ${need(env, 'REPO')}`,
    '各壓縮檔裡也各有一份 SOURCE.txt，記錄該包自己的建置環境。',
    '',
  ].join('\n'))
  log(sums)
}

// ---- 原始碼、建置步驟與建置設定零差異核對 ----
const gitOut = (repo, args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })

/** commit 裡某幾個資料夾下的檔：[{ path, blob }]（blob 是 git 依內容算的雜湊） */
function lsTree(repo, commit, dirs) {
  return gitOut(repo, ['-c', 'core.quotepath=false', 'ls-tree', '-r', '-z', commit, '--', ...dirs]).split('\0').filter(Boolean).map(line => {
    const [meta, file] = line.split('\t')
    return { path: file, blob: meta.split(' ')[2] }
  })
}

/** 應比的檔：名稱 → 內容雜湊。修補檔用資料夾內的相對名稱，腳本用檔名 */
function productFiles(repo, commit) {
  const out = new Map()
  const patches = lsTree(repo, commit, [PATCH_DIR])
  if (!patches.some(f => f.path.endsWith('.patch'))) fail(`${commit} 的 ${PATCH_DIR} 找不到任何修補檔，沒辦法核對`)
  for (const f of patches) out.set(`${PATCH_DIR}/${f.path.slice(PATCH_DIR.length + 1)}`, f.blob)
  const scripts = lsTree(repo, commit, SCRIPT_DIRS)
  for (const script of PRODUCT_SCRIPTS) {
    const blobs = [...new Set(scripts.filter(f => path.posix.basename(f.path) === script).map(f => f.blob))]
    if (blobs.length !== 1) fail(`${commit} 裡的建置腳本 ${script} ${blobs.length ? '有兩份不同內容' : '找不到'}，沒辦法核對`)
    out.set(`腳本 ${script}`, blobs[0])
  }
  return out
}

/**
 * build-linux 從第一步到第一個上傳步驟之前的原文行。整行註解與空行不比，但接在行尾「\」後面的要留著（它會把指令切斷）。
 * 第一個上傳步驟之後只准是上傳步驟。擷取不到或和解析結果對不起來就失敗。
 */
function buildSteps(text, job, where) {
  const lines = text.split('\n')
  const jobAt = lines.indexOf('  build-linux:', lines.indexOf('jobs:') + 1)
  const stepsAt = jobAt < 0 ? -1 : lines.indexOf('    steps:', jobAt + 1)
  const parsed = Array.isArray(job.steps) ? job.steps : []
  const chunks = []
  for (let i = stepsAt + 1; stepsAt >= 0 && i < lines.length; i++) {
    const line = lines[i]
    const skip = /^\s*(#.*)?$/.test(line)
    if (!skip && /^ {0,4}\S/.test(line)) break
    if (line.startsWith('      - ')) chunks.push([])
    if (!skip || lines[i - 1].endsWith('\\')) chunks.at(-1)?.push(line.replaceAll('${{ matrix.suffix }}', ''))
  }
  if (!chunks.length || chunks.length !== parsed.length) fail(`${where} 的 workflow 擷取不到 build-linux 的步驟，沒辦法核對`)
  const isUpload = s => String(s?.uses ?? '').startsWith('actions/upload-artifact@') && s.run === undefined
  const first = parsed.findIndex(isUpload)
  if (first < 1) fail(`${where} 的 build-linux 找不到上傳步驟，或上傳之前沒有任何建置步驟，沒辦法核對`)
  const extra = parsed.slice(first).filter(s => !isUpload(s))
  if (extra.length) fail(`${where} 的 build-linux 在上傳產物之後還有別的步驟：${extra.map(s => s?.name ?? s?.uses ?? '（沒有名稱）').join('、')}`)
  return chunks.slice(0, first).flat()
}

function workflowValues(text, where) {
  const { doc } = parseWorkflowYaml(text, `${where} 的 ${WORKFLOW_PATH}`)
  const job = doc?.jobs?.['build-linux'] ?? fail(`${where} 的 workflow 找不到 build-linux`)
  if (doc.defaults !== undefined) fail(`${where} 的 workflow 有頂層 defaults，沒辦法核對`)
  const keys = Object.keys(job).filter(k => !BUILD_JOB_KEYS.includes(k))
  if (keys.length) fail(`${where} 的 build-linux 有不允許的設定：${keys.join('、')}`)
  const env = doc.env ?? fail(`${where} 的 workflow 讀不到頂層 env`)
  const rows = [...text.matchAll(/^\s*- \{ (image: .*) \}\s*$/gm)].map(m => Object.fromEntries([...m[1].matchAll(/(\w+): '([^']*)'/g)].map(x => [x[1], x[2]])))
  return { env, rows, steps: buildSteps(text, job, where) }
}

/** release 當時的 commit 與這次建置的 commit，影響產物的檔案內容與設定要完全相同；回傳比過的清單 */
export function sourceDiff(repo, releaseCommit, buildCommit) {
  try { gitOut(repo, ['cat-file', '-e', `${releaseCommit}^{commit}`]) } catch { fail(`本機抓不到 release 的 commit ${releaseCommit}（checkout 要抓完整歷史）`) }
  const then = productFiles(repo, releaseCommit)
  const now = productFiles(repo, buildCommit)
  const problems = []
  for (const [name, blob] of then) {
    if (!now.has(name)) problems.push(`少了檔案：${name}`)
    else if (now.get(name) !== blob) problems.push(`內容不同：${name}`)
  }
  for (const name of now.keys()) if (!then.has(name)) problems.push(`多了檔案：${name}`)

  const a = workflowValues(gitOut(repo, ['show', `${releaseCommit}:${WORKFLOW_PATH}`]).replace(/\r\n/g, '\n'), 'release 當時')
  const b = workflowValues(gitOut(repo, ['show', `${buildCommit}:${WORKFLOW_PATH}`]).replace(/\r\n/g, '\n'), '這次建置')
  for (const k of new Set([...Object.keys(a.env), ...Object.keys(b.env)])) {
    if (a.env[k] !== b.env[k]) problems.push(`workflow 的 ${k} 不同：當時 ${a.env[k] ?? '（沒有）'}，現在 ${b.env[k] ?? '（沒有）'}`)
  }
  const at = Array.from({ length: Math.max(a.steps.length, b.steps.length) }, (_, i) => i).find(i => a.steps[i] !== b.steps[i])
  if (at !== undefined) problems.push(`build-linux 的建置步驟不同（第 ${at + 1} 行起）：當時「${a.steps[at]?.trim() ?? '（沒有）'}」，現在「${b.steps[at]?.trim() ?? '（沒有）'}」`)
  const arm = b.rows.filter(r => r.family === 'aarch64')
  if (arm.map(r => r.label).sort().join() !== [...ARM_LABELS].sort().join()) problems.push(`workflow 的 ARM 矩陣必須剛好是 ${ARM_LABELS.join('、')}`)
  for (const r of arm) {
    const old = a.rows.filter(o => o.label === r.label && (o.family ?? 'linux') === 'linux')
    if (old.length !== 1 || !old[0].image) { problems.push(`release 當時的 workflow 找不到 ${r.label} 的映像`); continue }
    if (r.image !== old[0].image) problems.push(`${r.label} 的映像不同：當時 ${old[0].image}，現在 ${r.image}`)
    if (r.archive !== old[0].archive) problems.push(`${r.label} 的 archive 設定不同`)
  }
  if (problems.length) fail(`和 release 當時的建置來源不一致，不能追加：\n- ${problems.join('\n- ')}`)
  return [...now.keys()]
}

// ---- release 資產 ----
function fetchRelease(gh, env) {
  const r = JSON.parse(gh(['api', `repos/${need(env, 'REPO')}/releases/tags/${need(env, 'RELEASE_TAG')}`]))
  const gotTag = r.tag_name
  if (gotTag !== env.RELEASE_TAG) fail(`取到的 release 是 ${gotTag}，不是 ${env.RELEASE_TAG}`)
  return r
}
// file 是資產的檔名
const assetList = release => release.assets.map(a => ({ file: a.name, size: a.size, digest: a.digest ?? null })).sort((a, b) => (a.file < b.file ? -1 : 1))
const table = (title, assets) => [`### ${title}`, '', '| 名稱 | 大小 | 雜湊 |', '|---|---|---|', ...assets.map(a => `| ${a.file} | ${a.size} | ${a.digest} |`), ''].join('\n')
const summary = (env, text, log) => { log(text); if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`) }
const noCollision = (assets, env) => {
  const hit = uploadNames(env).filter(n => assets.some(a => a.file === n))
  if (hit.length) fail(`release 上已經有同名資產：${hit.join('、')}。不覆蓋、不移除，請回報領隊`)
}

export function check(dir, env, { gh, repo, snapshot, log = console.log }) {
  const tag = need(env, 'RELEASE_TAG')
  if (tag !== `wezterm-${need(env, 'UPSTREAM_TAG')}-${need(env, 'ASN_SUFFIX')}`) fail(`RELEASE_TAG（${tag}）和上游版本、後綴對不上`)
  const pinned = JSON.parse(fs.readFileSync(path.join(repo, PINS_PATH), 'utf8')).linux_tag
  if (pinned !== tag) fail(`固定版本檔的 linux_tag（${pinned}）和要追加的 ${tag} 不同`)
  const release = fetchRelease(gh, env)
  if (release.immutable) fail(`release ${tag} 是不可變的，不能追加`)
  const commit = release.target_commitish
  if (!/^[0-9a-f]{40}$/.test(commit)) fail(`release 的目標不是完整 commit：${commit}`)
  const ref = JSON.parse(gh(['api', `repos/${env.REPO}/git/ref/tags/${tag}`])).object
  if (ref.sha !== commit) fail(`tag ${tag} 指到 ${ref.sha}，和 release 記的 ${commit} 不同`)
  const compared = sourceDiff(repo, commit, need(env, 'COMMIT_SHA'))
  log(`零差異核對通過（對照 ${commit}）：\n- ${compared.join('\n- ')}`)
  const before = assetList(release)
  const blind = before.filter(a => !a.digest)
  if (!before.length || blind.length) fail(`release 的資產清單是空的或有資產沒有雜湊，追加後沒辦法核對：${blind.map(a => a.file).join('、')}`)
  noCollision(before, env)
  fs.writeFileSync(snapshot, JSON.stringify(before, null, 2))
  summary(env, table('追加前的資產', before), log)
  prepare(dir, env, { sourceNote: `追加到既有 release ${tag}；修補、建置腳本與建置步驟和該版當時（commit ${commit}）相同`, log })
}

export function upload(dir, env, { gh, snapshot, log = console.log }) {
  const before = JSON.parse(fs.readFileSync(snapshot, 'utf8'))
  const names = uploadNames(env)
  const files = names.map(n => path.join(dir, n))
  for (const f of files) if (!fs.existsSync(f)) fail(`找不到要上傳的檔：${f}`)
  const now = assetList(fetchRelease(gh, env))
  noCollision(now, env)
  if (JSON.stringify(now) !== JSON.stringify(before)) fail('上傳前 release 的資產和剛才存的清單不同（有人動過），不上傳，請回報領隊')

  const done = []
  try {
    for (const [i, f] of files.entries()) {
      gh(['release', 'upload', env.RELEASE_TAG, f, '-R', env.REPO])
      done.push(names[i])
      log(`已上傳 ${names[i]}`)
    }
    const after = assetList(fetchRelease(gh, env))
    summary(env, table('追加後的資產', after), log)
    const problems = []
    for (const old of before) {
      const a = after.find(x => x.file === old.file)
      if (!a) problems.push(`舊資產不見了：${old.file}`)
      else if (a.size !== old.size || a.digest !== old.digest) problems.push(`舊資產變了：${old.file}`)
    }
    const added = after.filter(a => !before.some(o => o.file === a.file))
    if (added.map(a => a.file).sort().join() !== [...names].sort().join()) problems.push(`多出來的資產不是剛好這四個：${added.map(a => a.file).join('、') || '（沒有）'}`)
    for (const a of added.filter(x => names.includes(x.file))) {
      const f = path.join(dir, a.file)
      if (a.size !== fs.statSync(f).size || a.digest !== `sha256:${sha256File(f)}`) problems.push(`上傳上去的內容和本機不同：${a.file}`)
    }
    if (problems.length) fail(`追加後核對不過：\n- ${problems.join('\n- ')}`)
  } catch (e) {
    summary(env, `### 追加失敗，請回報領隊\n\n目前已上傳：${done.join('、') || '（沒有任何一個）'}。\n沒有自動移除任何東西，也不要直接重跑覆蓋；失敗的那一個可能在 release 上留下不完整的檔，請一起查看。`, log)
    throw e
  }
}

function main(argv, env) {
  const [cmd, dir] = argv
  if (!dir || !['prepare', 'check', 'upload'].includes(cmd)) fail('用法：wezterm-aarch64-release.mjs prepare|check|upload <ARM 產物資料夾>')
  if (cmd === 'prepare') return prepare(dir, env)
  const gh = args => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  const snapshot = path.join(need(env, 'RUNNER_TEMP'), 'asn-aarch64-assets-before.json')
  if (cmd === 'check') return check(dir, env, { gh, repo: need(env, 'GITHUB_WORKSPACE'), snapshot })
  return upload(dir, env, { gh, snapshot })
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try { main(process.argv.slice(2), process.env) } catch (e) { console.error(`::error::${String(e.message).replaceAll('%', '%25').replaceAll('\n', '%0A')}`); process.exit(1) }
}
