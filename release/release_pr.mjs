import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { isFixTitle } from '../ci/pr-checklist.mjs'
import { addChangelogSection } from '../app/ui/lib/update/changelog.mjs'
import { compareVersions } from './auto_publish_core.mjs'
import { isTestCiOrDoc, remoteTags } from './deploy_record.mjs'
import { collectFacts, decideRelease, renderReport } from './release_gate.mjs'
import { COMMIT_PATHS, FILES, nextPatch, readVersions, taipeiDate, writeVersions } from './release-tag.mjs'
import { checkText, LIMITS } from './site_record_check.mjs'
import { capNotes, splitInternal } from './release_notes_tidy.mjs'
import { DEFAULT_REPO } from './tag_check.mjs'

export const OPENED_MARKER = 'ASN_RELEASE_PR_OPENED'
export const SECURITY_NOTE = '修正：安全性問題'
export const branchOf = version => `release/${version}`
export const titleOf = version => `release: ${version}`

const SHIPPED = /^(?:app|plugins|shared|site_official\/public)\//
const SECURITY = /安全|漏洞|security|CVE-\d/i
const PACK_HEAD = /^Merge pull request #\d+ from [^/\s]+\/pack\//
const BRANCH_MERGE = /^Merge pull request #(\d+) from [^/\s]+\/(\S+)/
const MEMBER_MERGE = /^Merge pull request #(\d+):\s*(.+)$/

export const shipsToUsers = files => files.some(f => SHIPPED.test(f) && !isTestCiOrDoc(f))

export function noteOf(title) {
  if (SECURITY.test(title)) return SECURITY_NOTE
  const text = String(title)
    .replace(/[（(][^（()）]*[#＃]\d+[^（()）]*[）)]/g, '')
    .replace(/^(?:fix|feat)(?:\([^)]*\))?[:：]\s*/i, '')
    .trim()
  const added = /^(?:新功能|新增|加入|加上|支援)/.test(text) || /^feat/i.test(title)
  const kind = added ? '新增' : /^改善/.test(text) ? '改善' : isFixTitle(title) ? '修正' : '改善'
  const body = text.replace(/^(?:(?:新功能|新增|改善|修正|修好|修復)[:：]?|修(?![改訂])[:：]?)\s*/, '')
  return `${kind}：${body || text}`
}

export function composeNotes(members) {
  const byLine = new Map()
  const skipped = []
  for (const m of members) {
    if (!shipsToUsers(m.files)) { skipped.push(m.number); continue }
    const line = noteOf(m.title)
    byLine.set(line, [...(byLine.get(line) ?? []), m.number])
  }
  const order = ['新增', '改善', '修正']
  const sorted = [...byLine].map(([line, numbers]) => ({ line, numbers }))
    .sort((a, b) => order.indexOf(a.line.slice(0, 2)) - order.indexOf(b.line.slice(0, 2)))
  const { keep, internal } = splitInternal(sorted)
  return { notes: capNotes(keep), skipped, internal }
}

export function membersSince(git, from, to) {
  const log = git(['log', '--reverse', '--merges', '--format=%H%x00%s%x00%b%x01', `${from}..${to}`])
  const found = new Map()
  const listed = new Set()
  for (const record of log.split('\x01')) {
    const [commit = '', subject = '', body = ''] = record.replace(/^\s+/, '').split('\0')
    const firstLine = body.split('\n').map(l => l.trim()).find(Boolean) ?? ''
    if (PACK_HEAD.test(subject)) {
      for (const [, n] of firstLine.matchAll(/#(\d+)/g)) listed.add(Number(n))
      continue
    }
    const member = MEMBER_MERGE.exec(subject)
    const branch = member ? null : BRANCH_MERGE.exec(subject)
    if (!member && (!branch || branch[2].startsWith('release/'))) continue
    const number = Number((member ?? branch)[1])
    const title = member ? member[2] : firstLine || branch[2]
    const files = git(['diff', '--name-only', '--no-renames', '-z', `${commit}^1`, commit]).split('\0').filter(Boolean)
    found.set(number, { number, title, files: [...new Set([...(found.get(number)?.files ?? []), ...files])] })
  }
  return { members: [...found.values()], missing: [...listed].filter(n => !found.has(n)) }
}

const refs = numbers => numbers.map(n => `#${n}`).join('、')
const code = text => `\`${String(text).replace(/`/g, '')}\``

export function noteWarnings(notes) {
  const out = []
  if (notes.length > LIMITS.itemsMax) out.push(`更新說明共 ${notes.length} 條，超過官網上限 ${LIMITS.itemsMax} 條，併之前要合併到上限以內`)
  for (const n of notes) {
    if (checkText(n.line, LIMITS.itemLen) !== 'ok') out.push(`官網不收這一條，併之前要改寫（${refs(n.numbers)}）`)
  }
  return out
}

export function prBody({ version, previous, lastTag, sha, notes, skipped, missing, internal = [] }) {
  const warnings = noteWarnings(notes)
  const section = (heading, rows) => rows.length ? ['', `### ${heading}`, ...rows] : []
  return [
    '## 說明',
    `機器產生的版本 PR（參考 #3790）：版號 ${previous} → ${version}，範圍是 ${lastTag} 之後到主線 ${sha.slice(0, 8)}。`,
    '更新說明是照各 PR 標題整理的，**要人看過、改過再併**。產生這張 PR 的程式不合併、不打標籤、不發版。',
    ...section('更新說明每一條對到的 PR', notes.map(n => `- ${code(n.line)} ← ${refs(n.numbers)}`)),
    ...section('沒進更新說明的單號', skipped.length ? [`${refs(skipped)}（沒有動到會裝到使用者那邊的正式檔）`] : []),
    ...section('標題帶內部用語、沒進更新說明的單號', internal.map(n => `- ${code(n.line)} ← ${refs(n.numbers)}（要寫就請改成使用者看得懂的話）`)),
    ...section('合併包有列、但找不到合併紀錄的單號', missing.length ? [`${refs(missing)}（請人工確認要不要寫進更新說明）`] : []),
    ...section('併之前要處理', warnings.map(w => `- ${w}`)),
    '',
    '## 必填檢查',
    '- [x] **手機和電腦一起改了嗎？** 說明：只改版號與更新說明，沒有改任何畫面',
    '- [x] **測試用的是真資料或真路徑嗎？** 說明：版號與更新說明取自主線上實際的合併紀錄',
    '- [x] **有「舊程式會紅」的回歸測試嗎？** 測試名稱：這張沒有程式改動，版號一致由既有的版號測試檢查',
    '- [x] **有新增的共用東西嗎？** 說明：無',
    '- [x] **這張少做了什麼？** 說明：無',
    '',
    '## 預期畫面差異',
    '無',
    '',
    '## 回退方式',
    '關掉這張 PR；已經併了就 git revert。',
    '',
  ].join('\n')
}

function blockedBy({ git, gh, sha, lastTag }) {
  const current = JSON.parse(git(['show', `${sha}:${FILES.packageJson}`])).version
  const released = lastTag.slice(1)
  if (compareVersions(current, released) !== 0) return { current, why: `主線版號 ${current} 和最新發版標籤 ${lastTag} 不一致（版本 PR 併了還沒打標籤）` }
  const next = nextPatch(current)
  const open = JSON.parse(gh(['pr', 'list', '--repo', DEFAULT_REPO, '--state', 'open', '--limit', '200', '--json', 'number,headRefName']))
  const waiting = open.filter(p => p.headRefName.startsWith('release/'))
  if (waiting.length) return { current, why: `已經有開著的版本 PR（${refs(waiting.map(p => p.number))}）` }
  if (git(['ls-remote', '--heads', 'origin', `refs/heads/${branchOf(next)}`]).trim()) return { current, why: `遠端已經有分支 ${branchOf(next)}` }
  return { current, next, why: null }
}

export function writeRelease(tree, { version, date, lines }) {
  execFileSync(process.execPath, [path.join(tree, 'release', 'bump.mjs'), 'patch'], { cwd: tree, stdio: ['ignore', 'pipe', 'pipe'] })
  const at = rel => path.join(tree, rel)
  const read = () => Object.fromEntries(Object.entries(FILES).map(([key, rel]) => [key, fs.readFileSync(at(rel), 'utf8')]))
  const texts = read()
  fs.writeFileSync(at(FILES.cargoLock), writeVersions(texts, version).cargoLock)
  fs.writeFileSync(at(FILES.changelog), addChangelogSection(texts.changelog, { version, date, notes: lines.join('\n') }))
  const wrong = Object.entries(readVersions(read())).filter(([, v]) => v !== version)
  if (wrong.length) throw new Error(`改完版號不一致：${wrong.map(([key, v]) => `${FILES[key]}＝${v}`).join('、')}`)
}

function afterCreateFailed({ git, gh, branch, log, error }) {
  const keep = why => {
    log(`${why}，遠端分支 ${branch} 留著；沒有對應的版本 PR 就要人工刪掉，否則之後不會再開`)
    throw error
  }
  let found
  try {
    found = JSON.parse(gh(['pr', 'list', '--repo', DEFAULT_REPO, '--state', 'open', '--head', branch, '--json', 'url']))
  } catch {
    keep('開 PR 失敗，又查不到 PR 有沒有開成')
  }
  if (found.length) return found[0].url
  log(`開 PR 失敗，刪掉剛推上去的分支 ${branch}，下一次重來`)
  try {
    git(['push', '--quiet', 'origin', `:refs/heads/${branch}`])
  } catch {
    keep('分支刪不掉')
  }
  throw error
}

function openPr({ git, gh, workDir, sha, version, date, lines, body, log }) {
  const tree = path.join(workDir, 'edit')
  const branch = branchOf(version)
  git(['worktree', 'add', '--quiet', '--detach', tree, sha])
  try {
    writeRelease(tree, { version, date, lines })
    git(['-C', tree, 'add', '--', ...COMMIT_PATHS])
    git(['-C', tree, 'commit', '--quiet', '-m', titleOf(version)])
    git(['-C', tree, 'push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`])
    const bodyFile = path.join(workDir, 'body.md')
    fs.writeFileSync(bodyFile, body)
    try {
      return gh(['pr', 'create', '--repo', DEFAULT_REPO, '--base', 'main', '--head', branch, '--title', titleOf(version), '--body-file', bodyFile]).trim()
    } catch (e) {
      return afterCreateFailed({ git, gh, branch, log, error: e })
    }
  } finally {
    git(['worktree', 'remove', '--force', tree])
  }
}

export function createReleasePr({ git, gh, log, warn, dryRun = false, workDir = null, now = new Date() }) {
  const facts = collectFacts({ git, gh, warn })
  const decision = decideRelease(facts)
  if (!decision.release) {
    log(renderReport(facts, decision))
    return null
  }
  const { sha, lastTag } = facts
  const blocked = blockedBy({ git, gh, sha, lastTag })
  if (blocked.why) {
    log(`不開版本 PR：${blocked.why}`)
    return null
  }
  const version = blocked.next
  const { members, missing } = membersSince(git, remoteTags(git).get(lastTag), sha)
  const { notes, skipped, internal } = composeNotes(members)
  if (!notes.length) {
    log(`不開版本 PR：${lastTag} 之後沒有可以寫進更新說明的改動`)
    return null
  }
  const date = taipeiDate(now)
  const lines = notes.map(n => n.line)
  const body = prBody({ version, previous: blocked.current, lastTag, sha, notes, skipped, missing, internal })
  if (dryRun) {
    log(`版號：${blocked.current} → ${version}`)
    log(`\n更新說明：\n## ${version}（${date}）\n${lines.map(l => `- ${l}`).join('\n')}`)
    log(`\nPR 標題：${titleOf(version)}\nPR 內文：\n${body}`)
    return null
  }
  const dir = workDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'asn-release-pr-'))
  try {
    const url = openPr({ git, gh, workDir: dir, sha, version, date, lines, body, log })
    const number = /\/pull\/(\d+)/.exec(url)?.[1] ?? ''
    log(`版本 PR 已開：${url}`)
    log(`${OPENED_MARKER} ${version} ${number}`)
    return { version, number, url }
  } finally {
    if (!workDir) fs.rmSync(dir, { recursive: true, force: true })
  }
}

const run = (cmd, args) => execFileSync(cmd, args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] })

export function main(argv = process.argv.slice(2), {
  git = args => run('git', ['-c', 'core.quotepath=off', ...args]),
  gh = args => run('gh', args),
  log = console.log,
  warn = console.error,
  now = new Date(),
} = {}) {
  const dryRun = argv.includes('--dry-run')
  const at = argv.indexOf('--work-dir')
  const workDir = at >= 0 ? argv[at + 1] : null
  const unknown = argv.filter((a, i) => a !== '--dry-run' && a !== '--work-dir' && !(at >= 0 && i === at + 1))
  if (unknown.length || (at >= 0 && !workDir)) {
    warn(`不認得的參數：${argv.join(' ')}`)
    return 2
  }
  try {
    createReleasePr({ git, gh, log, warn, dryRun, workDir, now })
    return 0
  } catch (e) {
    log('版本 PR 沒開成')
    warn(String(e?.stderr || e?.message || e).trim())
    return 1
  }
}

if (isMainScript(import.meta.url)) process.exitCode = main()
