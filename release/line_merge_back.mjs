import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addChangelogSection, parseChangelog } from '../app/ui/lib/update/changelog.mjs'
import { compareVersions } from './auto_publish_core.mjs'
import { remoteTags } from './deploy_record.mjs'
import { diffProblems } from './diff_check.mjs'
import { checkRollupProblems, isAnySkippedSection, isSkippedSection, SECTIONS_AT, tagPlan, tagSplitProblem, versionOfSection } from './release_auto.mjs'
import { STOP_LABEL } from './release_gate.mjs'
import { ABANDONED_PREFIX, taggedVersions } from './release_line.mjs'
import { COMMIT_PATHS, FILES, SKIPPED_NOTE, writeVersions } from './release-tag.mjs'
import { findLineStart, OPEN_PR_FULL, OPEN_PR_LIMIT, openListFull } from './line_check.mjs'
import { DEFAULT_REPO } from './tag_check.mjs'
import { RIDE_LABEL, rideNote } from '../site_console/collector/pack-rule.mjs'

export const syncBranchOf = version => `release/sync-${version}`
export const syncTitleOf = version => `release: ${version} 版號合回主線`

const fail = (step, r) => `${step}失敗：${String(r.stderr || r.stdout || '').trim().slice(0, 200)}`
export const REDO_NOTICE_EVERY = 3

function openPack(ask) {
  const open = JSON.parse(ask('查開著的合併包', ['pr', 'list', '--repo', DEFAULT_REPO, '--state', 'open', '--limit', String(OPEN_PR_LIMIT), '--json', 'number,headRefName,isCrossRepository']) || '[]')
  if (openListFull(open)) throw new Error(OPEN_PR_FULL)
  return open.find(p => p.isCrossRepository === false && p.headRefName?.startsWith('pack/'))
}

function behindMain(git, head) {
  const r = git(['merge-base', '--is-ancestor', 'origin/main', head])
  if (r.status === 0) return false
  if (r.status === 1) return true
  throw new Error(fail('git merge-base', r))
}

function redoneTimes(ask, number) {
  const out = ask(`數 #${number} 重做過幾次`, ['api', '--paginate', `repos/${DEFAULT_REPO}/issues/${number}/events?per_page=100`, '--jq', '[.[] | select(.event == "head_ref_force_pushed")] | length'])
  return out.split('\n').map(s => s.trim()).filter(Boolean).reduce((sum, s) => {
    if (!/^\d+$/.test(s)) throw new Error(`數 #${number} 重做過幾次失敗：讀到「${s.slice(0, 40)}」`)
    return sum + Number(s)
  }, 0)
}

export function pendingMergeBack(run) {
  const tags = remoteTags(run)
  const versions = taggedVersions(tags)
  const version = versions.sort(compareVersions).reverse().find(v => {
    const plan = tagPlan(v, new Set(tags.keys()))
    return plan.every(p => p.exists) && !tagSplitProblem(v, tags, tags.get(plan[0].tag))
  })
  if (!version) return null
  const main = JSON.parse(run(['show', `origin/main:${FILES.packageJson}`])).version
  if (compareVersions(version, main) <= 0) return null
  return { version, sha: tags.get(tagPlan(version, new Set())[0].tag), main }
}

function missingSections(run, { version, sha, main }) {
  const have = new Set(parseChangelog(run(['show', `origin/main:${FILES.changelog}`])).map(e => e.version))
  const missing = parseChangelog(run(['show', `${sha}:${FILES.changelog}`]))
    .filter(e => compareVersions(e.version, main) > 0 && compareVersions(e.version, version) <= 0 && !have.has(e.version))
    .sort((a, b) => compareVersions(a.version, b.version))
  if (!have.has(version) && !missing.find(e => e.version === version)?.lines.length) throw new Error(`版本提交的更新說明沒有 ${version} 這一段`)
  return missing
}

const sectionsOf = text => new Map(text.split(SECTIONS_AT).map(sec => [versionOfSection(sec), sec]).filter(([v]) => v))
const sameSection = (a, b) => a.trimEnd() === b.trimEnd()

function abandonedHistory(run, lf) {
  const rows = run(['ls-remote', '--heads', 'origin', `${ABANDONED_PREFIX}*`]).split('\n').map(row => row.trim()).filter(Boolean)
  const tips = new Map(rows.map(row => row.split(/\s+/)).map(([sha, ref]) => [ref.slice(ABANDONED_PREFIX.length), sha]))
  const shipped = taggedVersions(remoteTags(run)).filter(v => !tips.has(v)).sort(compareVersions)
  const own = v => sectionsOf(lf(run(['show', `${tips.get(v)}:${FILES.changelog}`]))).get(v)
  return {
    left: (v, section) => tips.has(v) && (isAnySkippedSection(section) || sameSection(section, own(v) ?? '')),
    into: (v, fallback) => shipped.find(x => compareVersions(x, v) > 0) ?? fallback,
  }
}

export function syncedChangelog(run, todo, mainText) {
  const { version, sha } = todo
  const eol = /\r\n/.test(mainText) ? '\r\n' : '\n'
  const lf = text => text.replace(/\r\n/g, '\n')
  const stop = (v, why) => { throw new Error(`主線上 ${v} 的更新說明${why}，和標籤上的不一樣，沒有蓋掉，要人處理`) }
  let text = missingSections(run, todo).reduce((acc, e) => addChangelogSection(acc, { version: e.version, date: e.date, notes: e.lines.join('\n') }), lf(mainText))
  const tag = sectionsOf(lf(run(['show', `${sha}:${FILES.changelog}`])))
  const start = findLineStart(run, sha).start
  const origin = start ? sectionsOf(lf(run(['show', `${start}:${FILES.changelog}`]))) : new Map()
  let history = null
  const abandoned = () => (history ??= abandonedHistory(run, lf))
  for (const [v, mainSec] of sectionsOf(text)) {
    const tagSec = tag.get(v)
    if (!tagSec && compareVersions(v, version) > 0) continue
    if (tagSec && sameSection(mainSec, tagSec)) continue
    const left = abandoned().left(v, mainSec)
    if (!tagSec && !left) stop(v, '有標籤上沒有的段落')
    if (!tagSec && isAnySkippedSection(mainSec)) continue
    if (tagSec && !(isSkippedSection(tagSec, version) && (left || (origin.has(v) && sameSection(mainSec, origin.get(v)))))) stop(v, '在發版線開出之後被人改過')
    const body = tagSec ? tagSec.trimEnd() : `${mainSec.split('\n')[0]}\n- ${SKIPPED_NOTE(abandoned().into(v, version))}`
    const fresh = body + mainSec.slice(mainSec.trimEnd().length)
    text = text.split(SECTIONS_AT).map(sec => (versionOfSection(sec) === v ? fresh : sec)).join('')
  }
  const done = sectionsOf(text)
  for (const [v, tagSec] of tag) if (!done.has(v) || !sameSection(done.get(v), tagSec)) stop(v, '缺了這一段或內容對不上')
  return eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text
}

function writeMergeBack({ run, workDir, todo }) {
  const { version } = todo
  const tree = path.join(workDir, 'sync')
  const branch = syncBranchOf(version)
  run(['worktree', 'add', '--quiet', '--detach', tree, 'origin/main'])
  try {
    const at = rel => path.join(tree, rel)
    const texts = Object.fromEntries(Object.entries(FILES).map(([key, rel]) => [key, fs.readFileSync(at(rel), 'utf8')]))
    const next = writeVersions(texts, version)
    next.changelog = syncedChangelog(run, todo, texts.changelog)
    for (const [key, rel] of Object.entries(FILES)) fs.writeFileSync(at(rel), next[key])
    run(['-C', tree, 'add', '--', ...COMMIT_PATHS])
    run(['-C', tree, 'commit', '--quiet', '-m', syncTitleOf(version)])
    run(['-C', tree, 'push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${branch}`])
  } finally {
    run(['worktree', 'remove', '--force', tree])
  }
}

function syncPrProblems(pr, { version, authors, patch, sameLog }) {
  const problems = []
  if (pr.isDraft) problems.push('PR 是草稿')
  if (pr.isCrossRepository !== false) problems.push('PR 不是從這個倉庫自己的分支開的')
  if (!authors.includes(pr.author?.login)) problems.push('PR 不是由發版帳號開的')
  if (pr.title !== syncTitleOf(version)) problems.push(`標題不是「${syncTitleOf(version)}」`)
  if ((pr.labels ?? []).some(l => (l?.name ?? l) === STOP_LABEL)) problems.push(`掛了「${STOP_LABEL}」`)
  const stray = (pr.files ?? []).map(f => f?.path ?? f).filter(f => !COMMIT_PATHS.includes(f))
  if (stray.length) problems.push(`改到版本檔與更新說明以外的檔（${stray.slice(0, 3).join('、')}）`)
  problems.push(...diffProblems(patch, version))
  if (!sameLog) problems.push('更新說明和標籤上的不一致（版號段落或「沒有上架」的改寫對不上）')
  problems.push(...checkRollupProblems(pr.statusCheckRollup))
  if (pr.mergeable !== 'MERGEABLE') problems.push('GitHub 還不能合併')
  return problems
}

export function mergeBackOnce({ git, gh, log, authors, dryRun = false, tmpRoot = os.tmpdir() }) {
  const run = args => {
    const r = git(args)
    if (r.status !== 0) throw new Error(fail(`git ${args[0] === '-C' ? args[2] : args[0]}`, r))
    return r.stdout
  }
  const ask = (step, args) => {
    const r = gh(args)
    if (r.status !== 0) throw new Error(fail(step, r))
    return r.stdout
  }
  try {
    run(['fetch', '--quiet', 'origin', 'main'])
    run(['fetch', '--quiet', '--tags', 'origin'])
    const todo = pendingMergeBack(run)
    if (!todo) return { status: 'idle', text: '沒有要合回主線的版號' }
    const { version, sha } = todo
    const branch = syncBranchOf(version)
    const found = JSON.parse(ask('查版號合回的 PR', ['pr', 'list', '--repo', DEFAULT_REPO, '--state', 'all', '--head', branch, '--json', 'number,state,isCrossRepository']) || '[]').filter(p => p.isCrossRepository === false)
    const open = found.find(p => p.state === 'OPEN')
    if (!open) {
      if (found.length) return { status: 'blocked', version, text: `版號 ${version} 合回主線的 PR（${found.map(p => `#${p.number}`).join('、')}）已經關掉，主線版號還是 ${todo.main}，要人處理` }
      if (dryRun) return { status: 'would-open', version, text: `版號 ${version} 要合回主線（只報告，沒開 PR）` }
      const workDir = fs.mkdtempSync(path.join(tmpRoot, 'asn-merge-back-'))
      try {
        writeMergeBack({ run, workDir, todo })
        const body = path.join(workDir, 'body.md')
        fs.writeFileSync(body, `## 說明\n\n版本 ${version} 的三個標籤已經打在 ${sha}，把版號與更新說明合回主線（#4661）。只改版本檔與更新說明。\n`)
        const url = ask('開版號合回的 PR', ['pr', 'create', '--repo', DEFAULT_REPO, '--base', 'main', '--head', branch, '--title', syncTitleOf(version), '--body-file', body]).trim()
        return { status: 'opened', version, text: `版號 ${version} 合回主線的 PR 已開：${url}` }
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true })
      }
    }
    const number = String(open.number)
    const pr = JSON.parse(ask(`讀 #${number}`, ['pr', 'view', number, '--repo', DEFAULT_REPO, '--json', 'number,title,isDraft,isCrossRepository,author,mergeable,headRefOid,labels,files,statusCheckRollup,comments']))
    const behind = pr.mergeable !== 'CONFLICTING' && behindMain(git, pr.headRefOid)
    const labeled = (pr.labels ?? []).some(l => (l?.name ?? l) === RIDE_LABEL)
    const pack = pr.mergeable === 'CONFLICTING' ? undefined : openPack(ask)
    const sameLog = () => syncedChangelog(run, todo, run(['show', `origin/main:${FILES.changelog}`])) === run(['show', `${pr.headRefOid}:${FILES.changelog}`])
    const rides = pr.mergeable !== 'CONFLICTING' && Boolean(labeled || pack)
    if (pr.mergeable === 'CONFLICTING' || (behind && !(rides && sameLog()))) {
      const why = behind ? '落後主線' : '和主線衝突'
      if (!authors.includes(pr.author?.login)) return { status: 'blocked', version, number: open.number, text: `版號合回的 PR #${number} ${why}，而且不是發版帳號開的，要人處理` }
      const held = behind ? [pr.isDraft && 'PR 是草稿', (pr.labels ?? []).some(l => (l?.name ?? l) === STOP_LABEL) && `掛了「${STOP_LABEL}」`].filter(Boolean) : []
      if (held.length) return { status: 'waiting', version, number: open.number, text: `版號合回的 PR #${number} 落後主線，但${held.join('、')}，先不重做` }
      if (dryRun) return { status: 'would-redo', version, number: open.number, text: `版號合回的 PR #${number} ${why}（只報告）` }
      const before = behind ? redoneTimes(ask, number) : 0
      const workDir = fs.mkdtempSync(path.join(tmpRoot, 'asn-merge-back-'))
      try {
        writeMergeBack({ run, workDir, todo })
      } catch (e) {
        const text = `版號合回的 PR #${number} ${why}，照最新主線重做失敗：${e.message}`
        log(text)
        return { status: 'error', version, number: open.number, text }
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true })
      }
      if (!behind) return { status: 'redone', version, number: open.number, text: `版號合回的 PR #${number} 和主線衝突，已照最新主線重做` }
      const times = before + 1
      const notice = times % REDO_NOTICE_EVERY === 0 ? { notice: `版號合回的 PR #${number} 已照最新主線重做 ${times} 次，每次檢查還沒跑完主線又往前，還沒合進去，要人看一下（例如先停一下合併包，讓它合進去）` } : {}
      return { status: 'redone', version, number: open.number, text: `版號合回的 PR #${number} 落後主線，已照最新主線重做，等檢查全綠再合`, ...notice }
    }
    const problems = syncPrProblems(pr, { version, authors, sameLog: sameLog(), patch: ask(`讀 #${number} 的差異`, ['pr', 'diff', number, '--repo', DEFAULT_REPO]) })
    if (problems.length) return { status: 'waiting', version, number: open.number, text: `版號合回的 PR #${number} 還不能合併：${problems.join('；')}` }
    if (rides) {
      const wait = pack ? `合併包 #${pack.number} 開著` : '已經貼好標籤'
      const noted = (pr.comments ?? []).some(c => authors.includes(c.author?.login) && String(c.body ?? '').split('\n')[0].trim() === rideNote(pr.headRefOid))
      if (labeled && noted) return { status: 'riding', version, number: open.number, text: `版號合回的 PR #${number} 等著搭合併包進主線（${wait}）` }
      if (dryRun) return { status: 'would-ride', version, number: open.number, text: `版號合回的 PR #${number} 條件都齊了，${wait}，會寫下查過的版本、貼「${RIDE_LABEL}」等下一包（只報告）` }
      if (!noted) ask(`在 #${number} 寫下查過的版本`, ['api', '--method', 'POST', `repos/${DEFAULT_REPO}/issues/${number}/comments`, '-f', `body=${rideNote(pr.headRefOid)}`])
      if (!labeled) ask(`替 #${number} 貼「${RIDE_LABEL}」`, ['api', '--method', 'POST', `repos/${DEFAULT_REPO}/issues/${number}/labels`, '-f', `labels[]=${RIDE_LABEL}`])
      return { status: 'riding', version, number: open.number, text: `版號合回的 PR #${number} 條件都齊了，${wait}，不自己合，貼上「${RIDE_LABEL}」搭下一包進主線` }
    }
    if (dryRun) return { status: 'would-merge', version, number: open.number, text: `版號合回的 PR #${number} 條件都齊了（只報告）` }
    ask(`合併 #${number}`, ['pr', 'merge', number, '--repo', DEFAULT_REPO, '--merge', '--match-head-commit', pr.headRefOid])
    return { status: 'merged', version, number: open.number, text: `版號 ${version} 已合回主線（#${number}）` }
  } catch (e) {
    log(`版號合回主線出錯：${e.message}`)
    return { status: 'error', text: e.message }
  }
}
