import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addChangelogSection, parseChangelog } from '../app/ui/lib/update/changelog.mjs'
import { compareVersions } from './auto_publish_core.mjs'
import { remoteTags } from './deploy_record.mjs'
import { diffProblems } from './diff_check.mjs'
import { checkRollupProblems, tagPlan, tagSplitProblem } from './release_auto.mjs'
import { STOP_LABEL } from './release_gate.mjs'
import { TAG_VERSION_RE } from './release_line.mjs'
import { COMMIT_PATHS, FILES, writeVersions } from './release-tag.mjs'
import { DEFAULT_REPO } from './tag_check.mjs'

export const syncBranchOf = version => `release/sync-${version}`
export const syncTitleOf = version => `release: ${version} 版號合回主線`

const fail = (step, r) => `${step}失敗：${String(r.stderr || r.stdout || '').trim().slice(0, 200)}`

export function pendingMergeBack(run) {
  const tags = remoteTags(run)
  const versions = [...new Set([...tags.keys()].map(t => TAG_VERSION_RE.exec(t)?.[1]).filter(Boolean))]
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

function writeMergeBack({ run, workDir, todo }) {
  const { version } = todo
  const missing = missingSections(run, todo)
  const tree = path.join(workDir, 'sync')
  const branch = syncBranchOf(version)
  run(['worktree', 'add', '--quiet', '--detach', tree, 'origin/main'])
  try {
    const at = rel => path.join(tree, rel)
    const texts = Object.fromEntries(Object.entries(FILES).map(([key, rel]) => [key, fs.readFileSync(at(rel), 'utf8')]))
    const next = writeVersions(texts, version)
    next.changelog = missing.reduce((text, e) => addChangelogSection(text, { version: e.version, date: e.date, notes: e.lines.join('\n') }), texts.changelog)
    for (const [key, rel] of Object.entries(FILES)) fs.writeFileSync(at(rel), next[key])
    run(['-C', tree, 'add', '--', ...COMMIT_PATHS])
    run(['-C', tree, 'commit', '--quiet', '-m', syncTitleOf(version)])
    run(['-C', tree, 'push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${branch}`])
  } finally {
    run(['worktree', 'remove', '--force', tree])
  }
}

function syncPrProblems(pr, { version, versions, authors, patch }) {
  const problems = []
  if (pr.isDraft) problems.push('PR 是草稿')
  if (pr.isCrossRepository !== false) problems.push('PR 不是從這個倉庫自己的分支開的')
  if (!authors.includes(pr.author?.login)) problems.push('PR 不是由發版帳號開的')
  if (pr.title !== syncTitleOf(version)) problems.push(`標題不是「${syncTitleOf(version)}」`)
  if ((pr.labels ?? []).some(l => (l?.name ?? l) === STOP_LABEL)) problems.push(`掛了「${STOP_LABEL}」`)
  const stray = (pr.files ?? []).map(f => f?.path ?? f).filter(f => !COMMIT_PATHS.includes(f))
  if (stray.length) problems.push(`改到版本檔與更新說明以外的檔（${stray.slice(0, 3).join('、')}）`)
  problems.push(...diffProblems(patch, version, versions))
  problems.push(...checkRollupProblems(pr.statusCheckRollup))
  if (pr.mergeable !== 'MERGEABLE') problems.push('GitHub 還不能合併')
  return problems
}

export function mergeBackOnce({ git, gh, log, authors, dryRun = false, tmpRoot = os.tmpdir() }) {
  const run = args => {
    const r = git(args)
    if (r.status !== 0) throw new Error(fail(`git ${args[0]}`, r))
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
    const pr = JSON.parse(ask(`讀 #${number}`, ['pr', 'view', number, '--repo', DEFAULT_REPO, '--json', 'number,title,isDraft,isCrossRepository,author,mergeable,headRefOid,labels,files,statusCheckRollup']))
    if (pr.mergeable === 'CONFLICTING') {
      if (!authors.includes(pr.author?.login)) return { status: 'blocked', version, number: open.number, text: `版號合回的 PR #${number} 和主線衝突，而且不是發版帳號開的，要人處理` }
      if (dryRun) return { status: 'would-redo', version, number: open.number, text: `版號合回的 PR #${number} 和主線衝突（只報告）` }
      const workDir = fs.mkdtempSync(path.join(tmpRoot, 'asn-merge-back-'))
      try {
        writeMergeBack({ run, workDir, todo })
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true })
      }
      return { status: 'redone', version, number: open.number, text: `版號合回的 PR #${number} 和主線衝突，已照最新主線重做` }
    }
    const versions = missingSections(run, todo).map(e => e.version)
    const problems = syncPrProblems(pr, { version, versions, authors, patch: ask(`讀 #${number} 的差異`, ['pr', 'diff', number, '--repo', DEFAULT_REPO]) })
    if (problems.length) return { status: 'waiting', version, number: open.number, text: `版號合回的 PR #${number} 還不能合併：${problems.join('；')}` }
    if (dryRun) return { status: 'would-merge', version, number: open.number, text: `版號合回的 PR #${number} 條件都齊了（只報告）` }
    ask(`合併 #${number}`, ['pr', 'merge', number, '--repo', DEFAULT_REPO, '--merge', '--match-head-commit', pr.headRefOid])
    return { status: 'merged', version, number: open.number, text: `版號 ${version} 已合回主線（#${number}）` }
  } catch (e) {
    log(`版號合回主線出錯：${e.message}`)
    return { status: 'error', text: e.message }
  }
}
