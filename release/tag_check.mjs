// 發版標籤守門（#1892 規格 2.1 job 0）：標籤格式、四處版本一致、標籤 commit 在 origin/main 上、CHANGELOG 最新一段合格。
// 注入式：檔案內容與 git 呼叫都由參數傳入，單元測試不真的跑 git；訊息只寫哪一項不符，不貼檔案內容。
// 這只是防呆，不是安全邊界（邊界是誰能建立 v* 標籤的 ruleset）。
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { isMainScript } from '../build/lib/root.mjs'
import { changelogSections, sectionItems } from './site_record_check.mjs'
import { acceptedRefsOfTag, tagOnAcceptedRef } from './release_line.mjs'
import { lineProblems } from './line_check.mjs'

export const TAG_RE = /^v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$/
export const TAG_PREFIXES = ['v', 'android-v', 'linux-v']
export const TAG_REGEX = { v: TAG_RE, 'android-v': /^android-v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$/, 'linux-v': /^linux-v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$/ }

export const MAIN_MUST_PASS = ['ASN Node 測試', 'ASN 後端測試']
export const MAIN_IF_RAN = ['ASN Linux 建置', 'site-deploy']
export const MAIN_LINE_MUST_PASS = [...MAIN_MUST_PASS, 'ASN Linux 建置']
export const MAIN_LINE_IF_RAN = ['site-deploy']
export const LOOKUP_FAILED = '查不到檢查結果，已擋下；重跑 guard 即可'
const SHA_RE = /^[0-9a-f]{40}$/
const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/
export const DEFAULT_REPO = 'Yooliang/asn'

// 同一支 workflow 在同一提交上有多筆 run（重跑會新增）時，只看最新一筆：createdAt 較晚者，相同再比 databaseId、再比 attempt
const stamp = r => { const t = Date.parse(r?.createdAt); return Number.isFinite(t) ? t : 0 }
const isNewer = (a, b) => {
  if (stamp(a) !== stamp(b)) return stamp(a) > stamp(b)
  if (Number(a.databaseId) !== Number(b.databaseId)) return Number(a.databaseId) > Number(b.databaseId)
  return Number(a.attempt ?? 0) > Number(b.attempt ?? 0)
}

export function mainLayerProblems({ runs, strict = false, label = '主線檢查', where = '在標籤提交的上一個提交上' }) {
  const latest = new Map()
  for (const r of Array.isArray(runs) ? runs : []) {
    if (!r || typeof r !== 'object' || typeof r.workflowName !== 'string') continue
    const cur = latest.get(r.workflowName)
    if (!cur || isNewer(r, cur)) latest.set(r.workflowName, r)
  }
  const problems = []
  const todo = '等它跑完變綠；失敗的話到 Actions 重跑那一支，再重跑 guard'
  for (const [name, mustRun] of [...(strict ? MAIN_LINE_MUST_PASS : MAIN_MUST_PASS).map(n => [n, true]), ...(strict ? MAIN_LINE_IF_RAN : MAIN_IF_RAN).map(n => [n, false])]) {
    const r = latest.get(name)
    if (!r) {
      if (mustRun) problems.push(`${label}「${name}」${where}沒有跑過，已擋下：${todo}`)
      continue
    }
    if (r.status !== 'completed') problems.push(`${label}「${name}」還在跑（或排隊中），已擋下：${todo}`)
    else if (r.conclusion !== 'success') problems.push(`${label}「${name}」失敗了，已擋下：${todo}`)
  }
  return problems
}

export function parentCheckProblems({ tag, git, gh, repo = DEFAULT_REPO, strict = false }) {
  let sha = null
  try { sha = git.parentOfTag(tag) } catch { sha = null }
  if (typeof sha !== 'string' || !SHA_RE.test(sha)) return ['找不到標籤提交的父提交（它之前的主線提交），已擋下；確認標籤打在版號提交上，再重跑 guard']
  let runs
  try {
    if (!REPO_RE.test(String(repo))) throw new Error('repo')
    runs = JSON.parse(String(gh(['run', 'list', '--repo', repo, '--commit', sha, '--event', 'push', '--limit', '100', '--json', 'databaseId,workflowName,status,conclusion,createdAt,attempt'])))
  } catch { return [LOOKUP_FAILED] }
  if (!Array.isArray(runs)) return [LOOKUP_FAILED]
  return mainLayerProblems({ runs, strict })
}

export function cargoLockVersion(text) {
  const t = String(text ?? '').replace(/\r\n/g, '\n')
  const hits = [...t.matchAll(/\[\[package\]\]\nname = "asn"\nversion = "([^"\n]*)"/g)]
  return hits.length === 1 ? hits[0][1] : null
}

// Cargo.toml 的 [package] 區塊內的 version
export function cargoTomlVersion(text) {
  const t = String(text ?? '').replace(/\r\n/g, '\n')
  const m = /^\[package\]\n([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(t)
  if (!m) return null
  const v = /^version\s*=\s*"([^"\n]*)"/m.exec(m[1])
  return v ? v[1] : null
}

const jsonVersion = text => {
  try { const v = JSON.parse(String(text ?? '')).version; return typeof v === 'string' ? v : null } catch { return null }
}

export function tagCommitCheckProblems({ tag, git, gh, repo = DEFAULT_REPO }) {
  let sha = null
  try { sha = git.commitOfTag(tag) } catch { sha = null }
  if (typeof sha !== 'string' || !SHA_RE.test(sha)) return ['找不到標籤指到的提交，已擋下；確認標籤存在，再重跑 guard']
  let runs
  try {
    if (!REPO_RE.test(String(repo))) throw new Error('repo')
    runs = JSON.parse(String(gh(['run', 'list', '--repo', repo, '--commit', sha, '--limit', '100', '--json', 'databaseId,workflowName,status,conclusion,createdAt,attempt'])))
  } catch { return [LOOKUP_FAILED] }
  if (!Array.isArray(runs)) return [LOOKUP_FAILED]
  return mainLayerProblems({ runs, strict: true, label: '發版線提交的檢查', where: '在標籤指到的提交上' })
}

export function checkTag({ tag, files, git, prefix = 'v', gh, repo }) {
  const problems = []
  const re = TAG_REGEX[prefix]
  if (!re) return { ok: false, version: null, problems: [`不認得的標籤前綴：${String(prefix)}`] }
  if (typeof tag !== 'string' || !re.test(tag)) {
    return { ok: false, version: null, problems: [`標籤格式不對：只收 ${prefix} 加三段數字（例如 ${prefix}0.2.37），不收四段、-rc 或缺前綴`] }
  }
  const version = tag.slice(prefix.length)
  const found = {
    'app/package.json': jsonVersion(files.packageJson),
    'app/src-tauri/Cargo.lock（asn 套件）': cargoLockVersion(files.cargoLock),
    'app/src-tauri/Cargo.toml': cargoTomlVersion(files.cargoToml),
    'app/src-tauri/tauri.conf.json': jsonVersion(files.tauriConf),
    'plugins/claude-mod/.claude-plugin/plugin.json': jsonVersion(files.pluginJson),
  }
  for (const [name, v] of Object.entries(found)) {
    if (v === null) problems.push(`讀不到 ${name} 的版本`)
    else if (v !== version) problems.push(`${name} 的版本是 ${v}，標籤是 ${version}`)
  }

  const sec = changelogSections(files.changelog)[0]
  if (!sec) problems.push('CHANGELOG 沒有任何「## 版本（日期）」段落')
  else if (sec.version === null) problems.push('CHANGELOG 第一段標題不是「## 版本（日期）」格式')
  else if (sec.version !== version) problems.push(`CHANGELOG 第一段是 ${sec.version}，標籤是 ${version}`)
  else if (sectionItems(sec.lines).length === 0) problems.push('CHANGELOG 第一段沒有條列內容')

  let ancestor = false
  try { ancestor = git.isAncestorOfMain(tag) === true } catch { ancestor = false }
  const accepted = acceptedRefsOfTag(tag)
  if (!ancestor) problems.push(accepted.length === 1 ? '標籤的 commit 不在 origin/main 上（標籤只能打在 main）' : `標籤的 commit 不在 ${accepted.join(' 或 ')} 上（標籤只能打在 main 或同版號的發布線）`)

  const line = ancestor && typeof git.lineOf === 'function' ? git.lineOf(tag) : null
  if (line) problems.push(...line.problems)
  if (typeof gh === 'function') {
    const lineGit = line ? { ...git, parentOfTag: () => { if (!line.start) throw new Error('no line start'); return line.start } } : git
    problems.push(...parentCheckProblems({ tag, git: lineGit, gh, repo, strict: Boolean(line) }))
    if (line) problems.push(...tagCommitCheckProblems({ tag, git, gh, repo }))
  }

  return { ok: problems.length === 0, version, problems }
}

// ---- 薄 CLI：在 repo 根目錄 node release/tag_check.mjs v<版本>；成功時若有 GITHUB_OUTPUT 就寫 version=
export function main(argv = process.argv.slice(2), env = process.env, {
  readFile = p => fs.readFileSync(p, 'utf8'),
  appendFile = (p, t) => fs.appendFileSync(p, t),
  run = a => execFileSync('git', a, { stdio: 'ignore' }),
  log = console.log,
  gh = a => execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000 }),
  parentOf = t => execFileSync('git', ['rev-parse', `${t}^{commit}^`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(),
} = {}) {
  const pi = argv.indexOf('--prefix')
  const prefix = pi >= 0 ? argv[pi + 1] : 'v'
  const tag = (argv[0] && !argv[0].startsWith('--') ? argv[0] : undefined) ?? env.GITHUB_REF_NAME
  const base = 'app'
  const rd = rel => { try { return readFile(path.join(base, rel)) } catch { return '' } }
  const rdRoot = rel => { try { return readFile(rel) } catch { return '' } }
  const files = {
    packageJson: rd('package.json'), cargoLock: rd('src-tauri/Cargo.lock'), cargoToml: rd('src-tauri/Cargo.toml'),
    tauriConf: rd('src-tauri/tauri.conf.json'), pluginJson: rdRoot('plugins/claude-mod/.claude-plugin/plugin.json'), changelog: rd('CHANGELOG.md'),
  }
  const onRef = (t, ref) => { try { run(['merge-base', '--is-ancestor', `${t}^{commit}`, ref]); return true } catch { return false } }
  const mainHits = new Map()
  const onMain = t => { if (!mainHits.has(t)) mainHits.set(t, onRef(t, 'origin/main')); return mainHits.get(t) }
  const lineOf = t => (onMain(t) ? null : lineProblems(a => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }), t, { version: t.slice(prefix.length) }))
  const commitOf = t => execFileSync('git', ['rev-parse', `${t}^{commit}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const git = { isAncestorOfMain: t => tagOnAcceptedRef(t, ref => (ref === 'origin/main' ? onMain(t) : onRef(t, ref))), parentOfTag: parentOf, commitOfTag: commitOf, lineOf }
  const r = checkTag({ tag, files, git, prefix, gh, repo: env.GITHUB_REPOSITORY || DEFAULT_REPO })
  if (!r.ok) {
    log(`標籤檢查沒過（${r.problems.length} 項）：`)
    for (const p of r.problems) log(`- ${p}`)
    return 1
  }
  if (env.GITHUB_OUTPUT) appendFile(env.GITHUB_OUTPUT, `version=${r.version}\n`)
  log(`標籤檢查通過：${tag}`)
  return 0
}
if (isMainScript(import.meta.url)) process.exit(main())
