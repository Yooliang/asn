import { COMMIT_PATHS, FILES, SKIPPED_NOTE } from './release-tag.mjs'
import { compareVersions } from './auto_publish_core.mjs'
import { checkTag, DEFAULT_REPO, TAG_PREFIXES } from './tag_check.mjs'
import { STOP_LABEL } from './release_gate.mjs'
import { remoteTags } from './deploy_record.mjs'
import { lineTitleOf, LINE_FETCH_ARGS, RELEASE_LINE_ENABLED, tagOnAcceptedRef } from './release_line.mjs'
import { lineProblems, OPEN_PR_FULL, OPEN_PR_LIMIT, openListFull } from './line_check.mjs'
import { lineContentProblems } from './diff_check.mjs'
import { rewriteIssue } from './line_rewrite.mjs'

export const AUTO_RELEASE_EVERY_MS = 10 * 60 * 1000
export const STUCK_ROUNDS_TO_POST = 6
export const NEEDS_HUMAN_SECTIONS = ['發版前要處理', '併之前要處理']
const OK_CONCLUSIONS = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL'])
const BRANCH_RE = /^release\/(\d+\.\d+\.\d+)$/
const SHA_RE = /^[0-9a-f]{40}$/

export const versionOfBranch = name => BRANCH_RE.exec(String(name))?.[1] ?? null

export const isLinePr = pr => {
  const version = versionOfBranch(pr?.headRefName)
  return version !== null && pr.title === lineTitleOf(version)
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
      commitOfTag: () => sha,
      lineOf: () => (ancestor('origin/main') ? null : lineProblems(args => { const r = git(args); if (r.status !== 0) throw new Error(String(r.stderr || r.stdout).trim().slice(0, 100)); return r.stdout }, sha, { version: tag.slice(prefix.length) })),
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

function tagStep({ version, sha, git, tagCheck, dryRun, log }) {
  const fetched = git(['fetch', 'origin', 'main', '--quiet'])
  if (fetched.status !== 0) { log(fail('更新主線', fetched)); return { tagged: [], waiting: ['更新主線失敗'] } }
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
  problems.push(...lineContentProblems(pr.patch, version))
  return problems
}

const BASE_TAG_RE = /最近上架的 (v\d+\.\d+\.\d+) 之後/
const SECTION_RE = /^## \d+\.\d+\.\d+（\d{4}-\d{2}-\d{2}）\n(?:- \S[^\n]*\n)+\n?$/

export const SECTIONS_AT = /^(?=## )/m
export const versionOfSection = s => /^## (\d+\.\d+\.\d+)（/.exec(s)?.[1] ?? null

export const isSkippedSection = (section, version) => new RegExp(`^## \\d+\\.\\d+\\.\\d+（\\d{4}-\\d{2}-\\d{2}）\\r?\\n- ${SKIPPED_NOTE(version)}\\r?\\n\\r?\\n?$`).test(section)

export function changelogProblems({ base, tip, version, published = null }) {
  const cut = base.search(/^## /m)
  if (cut < 0) return ['底稿的更新說明沒有任何版本段落']
  const head = base.slice(0, cut)
  const abandoned = v => Boolean(published && v && compareVersions(v, published) > 0 && compareVersions(v, version) < 0)
  const baseSections = base.slice(cut).split(SECTIONS_AT)
  const tipSections = tip.startsWith(head) ? tip.slice(head.length).split(SECTIONS_AT) : []
  const [added, ...below] = tipSections
  if (!tipSections.length || !baseSections.length) return ['更新說明不是「最上面加一段，其餘和底稿一字不差」']
  if (!SECTION_RE.test(added) || !added.startsWith(`## ${version}（`)) return [`更新說明新增的不是剛好一段「${version}」的標題加條列`]
  const keepBelow = below.filter(s => !(abandoned(versionOfSection(s)) && (isSkippedSection(s, version) || baseSections.includes(s))))
  const keepBase = baseSections.filter(s => !abandoned(versionOfSection(s)))
  if (keepBelow.length !== keepBase.length || keepBelow.some((s, i) => s !== keepBase[i])) return ['更新說明不是「最上面加一段，其餘和底稿一字不差」']
  return []
}

export function lineTagOnce({ git, gh, log, dryRun = false, lineEnabled = RELEASE_LINE_ENABLED, tagCheck = realTagCheck({ git, gh, lineEnabled }), authors = null }) {
  const allowed = authors ?? [ownLogin(gh)].filter(Boolean)
  for (const args of [['fetch', 'origin', 'main', '--quiet'], LINE_FETCH_ARGS]) {
    const fetched = git(args)
    if (fetched.status !== 0) return { status: 'error', text: fail('更新主線與發版線', fetched) }
  }
  const listed = gh(['pr', 'list', '--repo', DEFAULT_REPO, '--state', 'open', '--limit', String(OPEN_PR_LIMIT), '--json', 'number,headRefName,isCrossRepository,title'])
  if (listed.status !== 0) return { status: 'error', text: fail('查開著的發版線', listed) }
  const all = JSON.parse(listed.stdout || '[]')
  if (openListFull(all)) return { status: 'blocked', text: `${OPEN_PR_FULL}，不自動打標籤` }
  const open = all.filter(p => isLinePr(p) && p.isCrossRepository === false)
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
  const found = lineProblems(run, pr.headRefOid, { version })
  problems.push(...found.problems)
  const baseTag = BASE_TAG_RE.exec(String(pr.body))?.[1]
  if (!baseTag) problems.push('PR 內文沒有記「最近上架的 版本」，不知道更新說明的底稿是哪一版')
  else {
    try {
      run(['fetch', '--quiet', '--no-tags', 'origin', `refs/tags/${baseTag}`])
      const baseText = run(['show', `FETCH_HEAD^{commit}:${FILES.changelog}`])
      const tipText = run(['show', `${pr.headRefOid}:${FILES.changelog}`])
      problems.push(...changelogProblems({ base: baseText, tip: tipText, version, published: baseTag.slice(1) }))
    } catch (e) { problems.push(`讀不到底稿或發版線的更新說明（${String(e?.message ?? e).slice(0, 100)}）`) }
  }
  if (found.start && found.start !== lineStartOfBody(pr.body)) problems.push(`PR 內文記的起點和歷史找到的起點不同（${String(lineStartOfBody(pr.body)).slice(0, 8)}、${found.start.slice(0, 8)}）`)
  if (problems.length) return { status: 'blocked', number, version, text: `發版線 #${number} 還不能自動打標籤：${problems.join('；')}` }
  const r = tagStep({ version, sha: pr.headRefOid, git, tagCheck, dryRun, log })
  const have = remoteTags(args => { const x = git(args); if (x.status !== 0) throw new Error(fail('讀遠端標籤', x)); return x.stdout })
  const complete = tagPlan(version, new Set(have.keys())).every(p => p.exists) && !tagSplitProblem(version, have, pr.headRefOid)
  let closed = ''
  if (complete && !dryRun) {
    const done = gh(['pr', 'close', String(number), '--repo', DEFAULT_REPO, '--comment', `版本 ${version} 的三個標籤都打好了，這張發版線的 PR 不合併，由程式關掉；分支留給清理。`])
    closed = done.status === 0 ? `；已關掉 PR #${number}` : `；${fail(`關 PR #${number}`, done)}`
  }
  if (complete) closed += rewriteIssue({ gh, version, number, body: pr.body, dryRun })
  if (!r.tagged.length && !complete) return { status: 'waiting', number, version, tagged: [], waiting: r.waiting, text: `發版線 #${number}（${version}）標籤還沒打：${r.waiting.join('；')}` }
  return { status: r.tagged.length ? 'tagged' : 'closed', number, version, tagged: r.tagged, waiting: r.waiting, text: `發版線 ${version} ${r.tagged.length ? `已打標籤：${r.tagged.join('、')}` : '標籤已齊'}${closed}` }
}

export function ownLogin(gh) {
  const r = gh(['api', 'user', '--jq', '.login'])
  const login = r.status === 0 ? String(r.stdout).trim() : ''
  return /^[A-Za-z0-9-]{1,39}$/.test(login) ? login : ''
}

const rounds = new WeakMap()

const lostNotice = (what, r) => {
  const about = [r.number ? `PR #${r.number}` : '', r.version ? `版本 ${r.version}` : '', r.follow?.version ? `版本 ${r.follow.version}` : ''].filter(Boolean).join('、')
  return { noAlert: true, failNote: `自動發版的${what}通知沒貼到群組${about ? `（${about}）` : ''}，內容看 auto-publish.log` }
}

export function autoReleaseRound(opts, deps, post, { run }) {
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
  for (const notice of new Set([r.notice, r.follow?.notice].filter(Boolean))) post(`自動發版卡住了：${notice}`, lostNotice('「卡住了」', r))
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
