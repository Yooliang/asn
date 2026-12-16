import { COMMIT_PATHS, FILES } from './release-tag.mjs'
import { checkTag, DEFAULT_REPO, TAG_PREFIXES } from './tag_check.mjs'
import { STOP_LABEL } from './release_gate.mjs'
import { remoteTags } from './deploy_record.mjs'
import { lineTitleOf, LINE_FETCH_ARGS, RELEASE_LINE_ENABLED, tagOnAcceptedRef } from './release_line.mjs'
import { lineProblems } from './line_check.mjs'

export const AUTO_RELEASE_EVERY_MS = 10 * 60 * 1000
export const STUCK_ROUNDS_TO_POST = 6
export const NEEDS_HUMAN_SECTIONS = ['併之前要處理']
export const REWRITE_SECTIONS = ['標題帶內部用語、沒進更新說明的單號', '合併包有列、但找不到合併紀錄的單號']

export function rewriteRows(body) {
  const lines = String(body ?? '').split(/\r?\n/).map(l => l.trimEnd())
  const rows = []
  for (const h of REWRITE_SECTIONS) {
    const at = lines.indexOf(`### ${h}`)
    if (at < 0) continue
    for (const l of lines.slice(at + 1)) {
      if (/^#{1,6} /.test(l)) break
      if (l.trim()) rows.push(l.trim())
    }
  }
  return rows
}

export const rewriteTitle = version => `重寫 ${version} 更新說明`

function rewriteIssue({ gh, version, number, rows, dryRun }) {
  if (!rows.length) return ''
  const title = rewriteTitle(version)
  if (dryRun) return `（只報告）會開單「${title}」`
  const found = gh(['issue', 'list', '--repo', DEFAULT_REPO, '--state', 'all', '--search', `"${title}" in:title`, '--json', 'number,title'])
  let titles = null
  if (found.status === 0) { try { titles = JSON.parse(found.stdout || '[]').map(x => x.title) } catch { titles = null } }
  if (titles === null) return `；查「${title}」有沒有單失敗，沒開單`
  if (titles.includes(title)) return `；「${title}」已有單，沒重開`
  const body = ['版本 PR #' + number + ' 自動發版時沒擋，但這些條目要有人重寫成使用者看得懂的話（接 #4521、#3790）：', '', ...rows, '', '改好的條目貼在這張單上，由有官網寫入金鑰的人寫進官網版本紀錄。'].join('\n')
  const made = gh(['issue', 'create', '--repo', DEFAULT_REPO, '--milestone', '0.3', '--title', title, '--body', body])
  return made.status === 0 ? `；已開單「${title}」` : `；${fail('開重寫更新說明的單', made)}`
}
const OK_CONCLUSIONS = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL'])
const BRANCH_RE = /^release\/(\d+\.\d+\.\d+)$/
const SHA_RE = /^[0-9a-f]{40}$/

export const versionOfBranch = name => BRANCH_RE.exec(String(name))?.[1] ?? null

const revOf = (git, ref) => {
  const r = git(['rev-parse', '--verify', '--quiet', ref])
  const sha = r.status === 0 ? String(r.stdout).trim() : ''
  return SHA_RE.test(sha) ? sha : ''
}

const mergeBaseOf = (git, a, b) => {
  const r = git(['merge-base', a, b])
  const sha = r.status === 0 ? String(r.stdout).trim() : ''
  return SHA_RE.test(sha) ? sha : ''
}

const lagCount = (git, base, tip) => {
  const r = git(['rev-list', '--count', `${base}..${tip}`])
  const n = r.status === 0 ? Number.parseInt(String(r.stdout).trim(), 10) : NaN
  return Number.isFinite(n) ? `${n} 個` : '好幾個'
}

const mergedInCount = (git, head, main) => {
  const r = git(['rev-list', '--merges', '--count', head, `^${main}`])
  const n = r.status === 0 ? Number.parseInt(String(r.stdout).trim(), 10) : NaN
  return Number.isFinite(n) ? n : null
}

const cutoffOf = (git, body) => {
  const text = String(body ?? '')
  const tokens = [
    ...text.matchAll(/範圍是[^\n]*到主線\s*`?([0-9a-f]{8,40})(?![0-9a-f])/g),
    ...text.matchAll(/起點：\s*`?([0-9a-f]{40})(?![0-9a-f])/g),
  ].map(m => m[1])
  const resolved = [...new Set(tokens.map(t => (t.length === 40 ? t : revOf(git, `${t}^{commit}`))))]
  return resolved.length === 1 && SHA_RE.test(resolved[0]) ? resolved[0] : ''
}

export function lagProblems({ git, version, headOid, body }) {
  const fetched = git(['fetch', 'origin', `refs/heads/release/${version}`, '--quiet'])
  if (fetched.status !== 0) return [fail('讀版本 PR 的分支', fetched)]
  const main = revOf(git, 'origin/main')
  const base = main ? mergeBaseOf(git, headOid, main) : ''
  if (!base || !main) return ['查不到版本 PR 的起點或主線的最新提交，先不合併']
  const mergedIn = mergedInCount(git, headOid, main)
  if (mergedIn === null) return ['查不到版本 PR 分支有沒有併入主線，先不合併']
  if (mergedIn > 0) return [`版本 PR 分支併入過主線（${mergedIn} 個合併提交），更新說明可能沒列到併進來的包；關掉這張 PR 讓它重開（#4604）`]
  const cutoff = cutoffOf(git, body)
  if (!cutoff) return ['讀不到版本 PR 內文的範圍截止點（完整提交編號），先不合併；關掉這張 PR 讓它重開（#4604）']
  if (base !== cutoff) return ['版本 PR 分支的起點和內文的範圍截止點不一樣（可能用更新分支／rebase 接到較新的主線），更新說明可能沒列到後來進主線的包；關掉這張 PR 讓它重開（#4604）']
  if (base === main) return []
  return [`主線在版本 PR 開出之後又合進 ${lagCount(git, base, main)}提交，更新說明沒列到它們；關掉這張 PR 讓它重開（#4604）`]
}

export function mergedLagProblem({ git, merged, body }) {
  const main = revOf(git, `${merged}^1`)
  const release = revOf(git, `${merged}^2`)
  const base = main && release ? mergeBaseOf(git, main, release) : ''
  if (!main || !base) return '查不到版本 PR 合併提交的父提交，不打標籤'
  const mergedIn = mergedInCount(git, release, main)
  if (mergedIn === null) return '查不到版本分支有沒有併入主線，不打標籤'
  if (mergedIn > 0) return `版本分支併入過主線（${mergedIn} 個合併提交），更新說明可能沒列到併進來的包，不打標籤；處理方式見 #4604`
  const cutoff = cutoffOf(git, body)
  if (!cutoff) return '讀不到版本 PR 內文的範圍截止點（完整提交編號），不打標籤；處理方式見 #4604'
  if (base !== cutoff) return '版本分支的起點和內文的範圍截止點不一樣（可能更新分支／rebase 過），更新說明可能沒列到後來進主線的包，不打標籤；處理方式見 #4604'
  if (main === base) return ''
  return `合併提交帶進了版本 PR 開出之後才合進主線的 ${lagCount(git, base, main)}提交，更新說明沒列到它們，不打標籤；處理方式見 #4604`
}

export function checkRollupProblems(rollup) {
  const list = Array.isArray(rollup) ? rollup : []
  if (!list.length) return ['這張 PR 還沒有任何檢查結果']
  const problems = []
  for (const c of list) {
    const name = c?.name ?? c?.context ?? '（沒有名字的檢查）'
    if (c?.__typename === 'StatusContext') {
      if (c.state !== 'SUCCESS') problems.push(`檢查「${name}」還沒成功（${c.state ?? '未知'}）`)
      continue
    }
    if (c?.status !== 'COMPLETED') problems.push(`檢查「${name}」還在跑`)
    else if (!OK_CONCLUSIONS.has(c.conclusion)) problems.push(`檢查「${name}」沒過（${c.conclusion ?? '未知'}）`)
  }
  return problems
}

const VERSION_LINE = /^\s*"?version"?\s*[:=]\s*"\d+\.\d+\.\d+"\s*,?\s*$/
const STRUCTURE_CHANGE = /^(?:rename (?:from|to)|copy (?:from|to)|new file mode|deleted file mode|old mode|new mode|similarity index|Binary files|GIT binary patch)/m

export function diffProblems(patch, version = '') {
  const text = String(patch ?? '').replace(/\r/g, '')
  if (!text.trim()) return ['讀不到 PR 的差異內容']
  if (STRUCTURE_CHANGE.test(text)) return ['差異裡有改名、新增、刪除、改權限或二進位檔']
  const problems = []
  const sections = text.split(/^diff --git /m).filter(Boolean)
  const seen = new Set()
  for (const sec of sections) {
    const name = /^a\/(\S+) b\/(\S+)/.exec(sec)
    if (!name || name[1] !== name[2]) { problems.push('差異裡有對不上的檔名'); continue }
    const file = name[2]
    seen.add(file)
    const lines = sec.split('\n')
    const firstHunk = lines.findIndex(l => l.startsWith('@@'))
    const body = (firstHunk < 0 ? [] : lines.slice(firstHunk)).filter(l => /^[+-]/.test(l))
    const added = body.filter(l => l[0] === '+').map(l => l.slice(1))
    const removed = body.filter(l => l[0] === '-').map(l => l.slice(1))
    if (file === FILES.changelog) {
      if (removed.length) problems.push(`${file} 有被刪掉的行`)
      const heading = added.filter(l => /^## /.test(l))
      if (heading.length !== 1 || !heading[0].startsWith(`## ${version}（`)) problems.push(`${file} 新增的標題不是這一版（${version}）`)
      const odd = added.filter(l => l.trim() && !/^## \d+\.\d+\.\d+（\d{4}-\d{2}-\d{2}）\s*$/.test(l) && !/^- \S/.test(l))
      if (odd.length) problems.push(`${file} 新增了不是標題或條列的行`)
      continue
    }
    if (removed.length !== 1 || added.length !== 1 || !VERSION_LINE.test(removed[0]) || !VERSION_LINE.test(added[0])) problems.push(`${file} 改的不只是版本那一行`)
    else if (!added[0].includes(`"${version}"`)) problems.push(`${file} 新的版本不是這一版（${version}）`)
  }
  for (const f of COMMIT_PATHS) if (!seen.has(f) && f !== FILES.pluginJson) problems.push(`差異裡沒有 ${f}`)
  return problems
}

export function mergeBlockers(pr, { authors = [] } = {}) {
  const version = versionOfBranch(pr?.headRefName)
  if (!version) return ['不是版本 PR（分支名不是 release/版號）']
  const problems = []
  if (pr.state !== 'OPEN') problems.push('PR 不是開著的')
  if (pr.isDraft === true) problems.push('PR 還是草稿')
  if (pr.isCrossRepository !== false) problems.push('PR 不是從這個倉庫自己的分支開的')
  if (!authors.length || !authors.includes(pr.author?.login)) problems.push('PR 不是由發版帳號開的')
  if (pr.title !== `release: ${version}`) problems.push(`標題不是「release: ${version}」`)
  if (pr.mergeable !== 'MERGEABLE') problems.push(`PR 目前不能合併（${pr.mergeable ?? '未知'}）`)
  if (!SHA_RE.test(String(pr.headRefOid))) problems.push('讀不到 PR 的最新提交')
  if ((pr.labels ?? []).some(l => (l?.name ?? l) === STOP_LABEL)) problems.push(`掛了「${STOP_LABEL}」`)
  const body = String(pr.body ?? '')
  for (const h of NEEDS_HUMAN_SECTIONS) if (body.includes(`### ${h}`)) problems.push(`內文還有要人處理的段落「${h}」`)
  const files = (pr.files ?? []).map(f => f?.path ?? f)
  if (!files.length) problems.push('讀不到 PR 改了哪些檔')
  const stray = files.filter(f => !COMMIT_PATHS.includes(f))
  if (stray.length) problems.push(`改到版本檔與更新說明以外的檔（${stray.slice(0, 3).join('、')}${stray.length > 3 ? ' 等' : ''}）`)
  problems.push(...checkRollupProblems(pr.statusCheckRollup))
  problems.push(...diffProblems(pr.patch, version))
  return problems
}

export const tagPlan = (version, existing) => TAG_PREFIXES.map(prefix => ({ prefix, tag: `${prefix}${version}`, exists: existing.has(`${prefix}${version}`) }))

const fail = (step, r) => `${step}失敗：${String(r.stderr || r.stdout || '').trim().slice(0, 200)}`

export function realTagCheck({ git, gh, repo = DEFAULT_REPO, lineEnabled = RELEASE_LINE_ENABLED }) {
  return (tag, prefix, sha) => {
    const show = rel => { const r = git(['show', `${sha}:${rel}`]); return r.status === 0 ? r.stdout : '' }
    const files = { packageJson: show(FILES.packageJson), cargoLock: show(FILES.cargoLock), cargoToml: show(FILES.cargoToml), tauriConf: show(FILES.tauriConf), changelog: show(FILES.changelog) }
    const ancestor = ref => git(['merge-base', '--is-ancestor', sha, ref]).status === 0
    const probe = {
      isAncestorOfMain: () => tagOnAcceptedRef(tag, ancestor, lineEnabled),
      parentOfTag: () => { const r = git(['rev-parse', `${sha}^`]); if (r.status !== 0) throw new Error('no parent'); return r.stdout.trim() },
      lineOf: () => (ancestor('origin/main') ? null : lineProblems(args => { const r = git(args); if (r.status !== 0) throw new Error(String(r.stderr || r.stdout).trim().slice(0, 100)); return r.stdout }, sha)),
    }
    const ghOut = args => { const r = gh(args); if (r.status !== 0) throw new Error('gh failed'); return r.stdout }
    return checkTag({ tag, files, git: probe, prefix, gh: ghOut, repo })
  }
}

export function tagSplitProblem(version, onRemote, sha) {
  const plan = tagPlan(version, new Set(onRemote.keys()))
  const stray = plan.filter(p => p.exists && onRemote.get(p.tag) !== sha)
  if (!stray.length) return ''
  return `版本 ${version} 已經有的標籤（${stray.map(p => `${p.tag} 在 ${String(onRemote.get(p.tag)).slice(0, 8)}`).join('、')}）和這次要打的提交 ${String(sha).slice(0, 8)} 不是同一個，補打會讓三個標籤指到不同內容，先停下來讓人處理`
}

function tagStep({ version, sha, body, git, tagCheck, dryRun, log, lagCheck = true }) {
  const fetched = git(['fetch', 'origin', 'main', '--quiet'])
  if (fetched.status !== 0) { log(fail('更新主線', fetched)); return { tagged: [], waiting: ['更新主線失敗'] } }
  const lag = lagCheck ? mergedLagProblem({ git, merged: sha, body }) : ''
  if (lag) { log(`自動打標籤等一下再試：${lag}`); return { tagged: [], waiting: [lag] } }
  const onRemote = remoteTags(args => { const r = git(args); if (r.status !== 0) throw new Error(fail('讀遠端標籤', r)); return r.stdout })
  const existing = new Set(onRemote.keys())
  const split = tagSplitProblem(version, onRemote, sha)
  if (split) { log(`自動打標籤停下來：${split}`); return { tagged: [], waiting: [split] } }
  const tagged = []
  const waiting = []
  for (const p of tagPlan(version, existing)) {
    if (p.exists) continue
    const checked = tagCheck(p.tag, p.prefix, sha)
    if (!checked.ok) { waiting.push(`${p.tag}：${checked.problems.join('；')}`); continue }
    if (dryRun) { tagged.push(`${p.tag}（只報告，沒推）`); continue }
    const pushed = git(['push', 'origin', `${sha}:refs/tags/${p.tag}`])
    if (pushed.status !== 0) { waiting.push(`${p.tag}：${fail('推標籤', pushed)}`); continue }
    tagged.push(p.tag)
  }
  for (const w of waiting) log(`自動打標籤等一下再試：${w}`)
  return { tagged, waiting }
}

const START_RE = /起點：([0-9a-f]{40})/
export const lineStartOfBody = body => START_RE.exec(String(body ?? ''))?.[1] ?? null

export function lineBlockers(pr, { authors = [] } = {}) {
  const version = versionOfBranch(pr?.headRefName)
  if (!version) return ['不是發版線（分支名不是 release/版號）']
  const problems = []
  if (pr.state !== 'OPEN') problems.push('PR 不是開著的')
  if (pr.isDraft !== true) problems.push('發版線的 PR 應該是草稿')
  if (pr.isCrossRepository !== false) problems.push('PR 不是從這個倉庫自己的分支開的')
  if (!authors.length || !authors.includes(pr.author?.login)) problems.push('PR 不是由發版帳號開的')
  if (pr.title !== lineTitleOf(version)) problems.push(`標題不是「${lineTitleOf(version)}」`)
  if (!SHA_RE.test(String(pr.headRefOid))) problems.push('讀不到 PR 的最新提交')
  if ((pr.labels ?? []).some(l => (l?.name ?? l) === STOP_LABEL)) problems.push(`掛了「${STOP_LABEL}」`)
  const body = String(pr.body ?? '')
  for (const h of NEEDS_HUMAN_SECTIONS) if (body.includes(`### ${h}`)) problems.push(`內文還有要人處理的段落「${h}」`)
  if (!lineStartOfBody(body)) problems.push('PR 內文沒有記「起點：提交」')
  const files = (pr.files ?? []).map(f => f?.path ?? f)
  if (!files.length) problems.push('讀不到 PR 改了哪些檔')
  const stray = files.filter(f => !COMMIT_PATHS.includes(f))
  if (stray.length) problems.push(`改到版本檔與更新說明以外的檔（${stray.slice(0, 3).join('、')}${stray.length > 3 ? ' 等' : ''}）`)
  problems.push(...diffProblems(pr.patch, version).filter(p => !p.startsWith(FILES.changelog)))
  return problems
}

const BASE_TAG_RE = /最近上架的 (v\d+\.\d+\.\d+) 之後/
const SECTION_RE = /^## \d+\.\d+\.\d+（\d{4}-\d{2}-\d{2}）\n(?:- \S[^\n]*\n)+\n?$/

export function changelogProblems({ base, tip, version }) {
  const cut = base.search(/^## /m)
  if (cut < 0) return ['底稿的更新說明沒有任何版本段落']
  const head = base.slice(0, cut)
  const rest = base.slice(cut)
  if (!tip.startsWith(head) || !tip.endsWith(rest) || tip.length < head.length + rest.length) return ['更新說明不是「最上面加一段，其餘和底稿一字不差」']
  const added = tip.slice(head.length, tip.length - rest.length)
  if (!SECTION_RE.test(added) || !added.startsWith(`## ${version}（`)) return [`更新說明新增的不是剛好一段「${version}」的標題加條列`]
  return []
}


export function lineTagOnce({ git, gh, log, dryRun = false, lineEnabled = RELEASE_LINE_ENABLED, tagCheck = realTagCheck({ git, gh, lineEnabled }), authors = null }) {
  const allowed = authors ?? [ownLogin(gh)].filter(Boolean)
  for (const args of [['fetch', 'origin', 'main', '--quiet'], LINE_FETCH_ARGS]) {
    const fetched = git(args)
    if (fetched.status !== 0) return { status: 'error', text: fail('更新主線與發版線', fetched) }
  }
  const listed = gh(['pr', 'list', '--repo', DEFAULT_REPO, '--state', 'open', '--limit', '100', '--json', 'number,headRefName,isCrossRepository'])
  if (listed.status !== 0) return { status: 'error', text: fail('查開著的發版線', listed) }
  const open = JSON.parse(listed.stdout || '[]').filter(p => versionOfBranch(p.headRefName) && p.isCrossRepository === false)
  if (!open.length) return { status: 'idle', text: '沒有開著的發版線' }
  if (open.length > 1) return { status: 'blocked', text: `開著的發版線不只一條（${open.map(p => `#${p.number}`).join('、')}），不自動打標籤` }
  const number = open[0].number
  const view = gh(['pr', 'view', String(number), '--repo', DEFAULT_REPO, '--json', 'number,state,title,isDraft,isCrossRepository,author,headRefName,headRefOid,labels,body,files'])
  if (view.status !== 0) return { status: 'error', text: fail(`讀 #${number}`, view) }
  const pr = JSON.parse(view.stdout)
  const diff = gh(['pr', 'diff', String(number), '--repo', DEFAULT_REPO])
  pr.patch = diff.status === 0 ? diff.stdout : ''
  const version = versionOfBranch(pr.headRefName)
  const problems = lineBlockers(pr, { authors: allowed })
  const tip = git(['rev-parse', `origin/release/${version}`])
  if (tip.status !== 0 || tip.stdout.trim() !== pr.headRefOid) problems.push('遠端發版線的最新提交和 PR 不一致（有人剛推過），等下一輪')
  const run = args => { const r = git(args); if (r.status !== 0) throw new Error(String(r.stderr || r.stdout).trim().slice(0, 100)); return r.stdout }
  const found = lineProblems(run, pr.headRefOid)
  problems.push(...found.problems)
  const baseTag = BASE_TAG_RE.exec(String(pr.body))?.[1]
  if (!baseTag) problems.push('PR 內文沒有記「最近上架的 版本」，不知道更新說明的底稿是哪一版')
  else {
    try {
      run(['fetch', '--quiet', '--no-tags', 'origin', `refs/tags/${baseTag}`])
      const baseText = run(['show', `FETCH_HEAD^{commit}:${FILES.changelog}`])
      const tipText = run(['show', `${pr.headRefOid}:${FILES.changelog}`])
      problems.push(...changelogProblems({ base: baseText, tip: tipText, version }))
    } catch (e) { problems.push(`讀不到底稿或發版線的更新說明（${String(e?.message ?? e).slice(0, 100)}）`) }
  }
  if (found.start && found.start !== lineStartOfBody(pr.body)) problems.push(`PR 內文記的起點和歷史找到的起點不同（${String(lineStartOfBody(pr.body)).slice(0, 8)}、${found.start.slice(0, 8)}）`)
  if (problems.length) return { status: 'blocked', number, version, text: `發版線 #${number} 還不能自動打標籤：${problems.join('；')}` }
  const r = tagStep({ version, sha: pr.headRefOid, git, tagCheck, dryRun, log, lagCheck: false })
  const have = remoteTags(args => { const x = git(args); if (x.status !== 0) throw new Error(fail('讀遠端標籤', x)); return x.stdout })
  const complete = tagPlan(version, new Set(have.keys())).every(p => p.exists) && !tagSplitProblem(version, have, pr.headRefOid)
  let closed = ''
  if (complete && !dryRun) {
    const done = gh(['pr', 'close', String(number), '--repo', DEFAULT_REPO, '--comment', `版本 ${version} 的三個標籤都打好了，這張發版線的 PR 不合併，由程式關掉；分支留給清理。`])
    closed = done.status === 0 ? `；已關掉 PR #${number}` : `；${fail(`關 PR #${number}`, done)}`
  }
  if (!r.tagged.length && !complete) return { status: 'waiting', number, version, tagged: [], waiting: r.waiting, text: `發版線 #${number}（${version}）標籤還沒打：${r.waiting.join('；')}` }
  return { status: r.tagged.length ? 'tagged' : 'closed', number, version, tagged: r.tagged, waiting: r.waiting, text: `發版線 ${version} ${r.tagged.length ? `已打標籤：${r.tagged.join('、')}` : '標籤已齊'}${closed}` }
}

function mergedPrOf({ gh, version, authors }) {
  const r = gh(['pr', 'list', '--repo', DEFAULT_REPO, '--state', 'merged', '--head', `release/${version}`, '--limit', '5', '--json', 'number,headRefName,mergeCommit,isCrossRepository,author,body'])
  if (r.status !== 0) return { error: fail('查已合併的版本 PR', r) }
  const hit = JSON.parse(r.stdout || '[]').find(p => p.headRefName === `release/${version}` && p.isCrossRepository === false && authors.includes(p.author?.login) && SHA_RE.test(String(p.mergeCommit?.oid)))
  return hit ? { number: hit.number, sha: hit.mergeCommit.oid, body: hit.body } : { error: null }
}

export function ownLogin(gh) {
  const r = gh(['api', 'user', '--jq', '.login'])
  const login = r.status === 0 ? String(r.stdout).trim() : ''
  return /^[A-Za-z0-9-]{1,39}$/.test(login) ? login : ''
}

export function autoReleaseOnce({ git, gh, log, dryRun = false, tagCheck = realTagCheck({ git, gh }), authors = null }) {
  const allowed = authors ?? [ownLogin(gh)].filter(Boolean)
  const fetched = git(['fetch', 'origin', 'main', '--quiet'])
  if (fetched.status !== 0) return { status: 'error', text: fail('更新主線', fetched) }
  const pkg = git(['show', `origin/main:${FILES.packageJson}`])
  if (pkg.status !== 0) return { status: 'error', text: fail('讀主線版號', pkg) }
  const mainVersion = JSON.parse(pkg.stdout).version
  const tagsNow = new Set(remoteTags(args => { const r = git(args); if (r.status !== 0) throw new Error(fail('讀遠端標籤', r)); return r.stdout }).keys())
  if (tagPlan(mainVersion, tagsNow).some(p => !p.exists)) {
    const merged = mergedPrOf({ gh, version: mainVersion, authors: allowed })
    if (merged.error) return { status: 'error', text: merged.error }
    if (!merged.sha) return { status: 'idle', text: `主線版號 ${mainVersion} 還有標籤沒打，但找不到對應已合併的版本 PR，不自動打標籤` }
    const r = tagStep({ version: mainVersion, sha: merged.sha, body: merged.body, git, tagCheck, dryRun, log })
    return { status: r.tagged.length ? 'tagged' : 'waiting', version: mainVersion, tagged: r.tagged, waiting: r.waiting, text: r.tagged.length ? `版本 ${mainVersion} 已打標籤：${r.tagged.join('、')}` : `版本 ${mainVersion} 的標籤還在等：${r.waiting.join('；')}` }
  }
  const listed = gh(['pr', 'list', '--repo', DEFAULT_REPO, '--state', 'open', '--limit', '100', '--json', 'number,headRefName'])
  if (listed.status !== 0) return { status: 'error', text: fail('查開著的版本 PR', listed) }
  const open = JSON.parse(listed.stdout || '[]').filter(p => versionOfBranch(p.headRefName))
  if (!open.length) return { status: 'idle', text: '沒有開著的版本 PR' }
  if (open.length > 1) return { status: 'blocked', text: `開著的版本 PR 不只一張（${open.map(p => `#${p.number}`).join('、')}），不自動合併` }
  const number = open[0].number
  const view = gh(['pr', 'view', String(number), '--repo', DEFAULT_REPO, '--json', 'number,state,title,isDraft,isCrossRepository,author,mergeable,headRefName,headRefOid,labels,body,files,statusCheckRollup'])
  if (view.status !== 0) return { status: 'error', text: fail(`讀 #${number}`, view) }
  const pr = JSON.parse(view.stdout)
  const diff = gh(['pr', 'diff', String(number), '--repo', DEFAULT_REPO])
  pr.patch = diff.status === 0 ? diff.stdout : ''
  const problems = mergeBlockers(pr, { authors: allowed })
  const rows = rewriteRows(pr.body)
  if (!problems.length) problems.push(...lagProblems({ git, version: versionOfBranch(pr.headRefName), headOid: pr.headRefOid, body: pr.body }))
  if (problems.length) return { status: 'blocked', number, text: `版本 PR #${number} 還不能自動合併：${problems.join('；')}` }
  if (dryRun) return { status: 'would-merge', number, text: `版本 PR #${number} 條件都齊了（只報告，沒合併）${rewriteIssue({ gh, version: versionOfBranch(pr.headRefName), number, rows, dryRun })}` }
  const merged = gh(['pr', 'merge', String(number), '--repo', DEFAULT_REPO, '--merge', '--match-head-commit', pr.headRefOid])
  if (merged.status !== 0) return { status: 'error', number, text: fail(`合併 #${number}`, merged) }
  const issued = rewriteIssue({ gh, version: versionOfBranch(pr.headRefName), number, rows, dryRun })
  return { status: 'merged', number, text: `版本 PR #${number} 已自動合併；標籤下一輪打${issued}` }
}

const rounds = new WeakMap()

const lostNotice = (what, r) => {
  const about = [r.number ? `版本 PR #${r.number}` : '', r.version ? `版本 ${r.version}` : '', r.follow?.version ? `版本 ${r.follow.version}` : ''].filter(Boolean).join('、')
  return { noAlert: true, failNote: `自動發版的${what}通知沒貼到群組${about ? `（${about}）` : ''}，內容看 auto-publish.log` }
}

export function autoReleaseRound(opts, deps, post, { run = autoReleaseOnce } = {}) {
  const state = rounds.get(deps) ?? { at: -Infinity, last: '', stuckText: '', stuck: 0, stuckPosted: false }
  rounds.set(deps, state)
  const now = deps.now()
  if (now - state.at < AUTO_RELEASE_EVERY_MS) return null
  state.at = now
  let r
  try {
    r = run({ git: deps.git, gh: deps.gh, log: deps.log, dryRun: opts.dryRunOnly === true })
    if (r.status === 'merged') {
      const follow = run({ git: deps.git, gh: deps.gh, log: deps.log, dryRun: false })
      r = { ...r, text: `${r.text}；接著：${follow.text}`, follow }
    }
  } catch (e) {
    r = { status: 'error', text: `例外：${e.message}` }
  }
  deps.log(`自動發版 ${r.status}：${r.text}`)
  const speak = r.status === 'merged' || r.status === 'tagged' || r.follow?.status === 'tagged'
  if (speak) post(`自動發版：${r.text}`, lostNotice('結果', r))
  else if (r.status === 'error' && state.last !== r.text) post(`自動發版出錯，之後會再試：${r.text}`, lostNotice('出錯', r))
  state.last = r.status === 'error' ? r.text : ''
  if (r.status === 'blocked' || r.status === 'waiting') {
    if (state.stuckText === r.text) state.stuck += 1
    else Object.assign(state, { stuckText: r.text, stuck: 1, stuckPosted: false })
    if (state.stuck >= STUCK_ROUNDS_TO_POST && !state.stuckPosted) {
      state.stuckPosted = true
      post(`自動發版卡住了（連續 ${state.stuck} 輪同一原因）：${r.text}`, lostNotice('「卡住了」', r))
    }
  } else Object.assign(state, { stuckText: '', stuck: 0, stuckPosted: false })
  return r
}
