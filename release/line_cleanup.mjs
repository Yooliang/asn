import { remoteTags } from './deploy_record.mjs'
import { DEFAULT_REPO, TAG_PREFIXES } from './tag_check.mjs'
import { LINE_PREFIX, TAG_VERSION_RE } from './release_line.mjs'
import { compareVersions } from './auto_publish_core.mjs'
import { OPEN_PR_FULL, OPEN_PR_LIMIT, openListFull } from './line_check.mjs'

export const KEEP_LINES = 5

const LINE_BRANCH_RE = new RegExp(`^refs/heads/${LINE_PREFIX.replace('/', '\\/')}(\\d+\\.\\d+\\.\\d+)$`)
const SHA_RE = /^[0-9a-f]{40}$/

const fail = (step, r) => `${step}失敗：${String(r.stderr || r.stdout || '').trim().slice(0, 200)}`

export function linesOnRemote(lsRemoteText) {
  const lines = []
  for (const row of String(lsRemoteText ?? '').split('\n')) {
    const [sha, ref = ''] = row.trim().split('\t')
    const m = LINE_BRANCH_RE.exec(ref)
    if (m && SHA_RE.test(sha)) lines.push({ version: m[1], sha })
  }
  return lines.sort((a, b) => compareVersions(b.version, a.version))
}

export function cleanupPlan({ lines, tags, openVersions, keep = KEEP_LINES }) {
  const have = new Set(tags)
  const tagVersions = [...have].map(t => TAG_VERSION_RE.exec(t)?.[1]).filter(Boolean)
  const newest = tagVersions.length ? tagVersions.reduce((a, b) => (compareVersions(a, b) >= 0 ? a : b)) : null
  const open = new Set(openVersions)
  const remove = []
  const skipped = []
  for (const line of lines.slice(keep)) {
    const why = open.has(line.version) ? '有開著的 PR'
      : TAG_PREFIXES.some(p => !have.has(`${p}${line.version}`)) ? '三個標籤沒打齊（可能還在發版中）'
        : line.version === newest ? '最新標籤所在的線' : ''
    if (why) skipped.push({ ...line, why })
    else remove.push(line)
  }
  return { remove, skipped, kept: lines.slice(0, keep) }
}

export function cleanupLines({ git, gh, log = () => {}, dryRun = false, keep = KEEP_LINES }) {
  const listed = git(['ls-remote', '--heads', 'origin', `refs/heads/${LINE_PREFIX}*`])
  if (listed.status !== 0) return { status: 'error', deleted: [], text: fail('讀遠端發版線', listed) }
  let tags
  try {
    tags = [...remoteTags(args => { const r = git(args); if (r.status !== 0) throw new Error(fail('讀遠端標籤', r)); return r.stdout }).keys()]
  } catch (e) { return { status: 'error', deleted: [], text: String(e.message) } }
  const prs = gh(['pr', 'list', '--repo', DEFAULT_REPO, '--state', 'open', '--limit', String(OPEN_PR_LIMIT), '--json', 'headRefName,isCrossRepository'])
  if (prs.status !== 0) return { status: 'error', deleted: [], text: fail('查開著的 PR', prs) }
  let openVersions
  try {
    const listedPrs = JSON.parse(prs.stdout || '[]')
    if (openListFull(listedPrs)) {
      log(`清理發版線：${OPEN_PR_FULL}`)
      return { status: 'error', deleted: [], text: `${OPEN_PR_FULL}，不清任何線` }
    }
    openVersions = listedPrs.filter(p => p.isCrossRepository === false).map(p => LINE_BRANCH_RE.exec(`refs/heads/${p.headRefName}`)?.[1]).filter(Boolean)
  } catch { return { status: 'error', deleted: [], text: '開著的 PR 清單讀不懂，不清理' } }
  const plan = cleanupPlan({ lines: linesOnRemote(listed.stdout), tags, openVersions, keep })
  if (!plan.remove.length) return { status: 'idle', deleted: [], skipped: plan.skipped, text: `沒有要清的發版線（留 ${plan.kept.length} 條${plan.skipped.length ? `，跳過 ${plan.skipped.map(s => `${s.version}（${s.why}）`).join('、')}` : ''}）` }
  const deleted = []
  const failed = []
  for (const line of plan.remove) {
    const ref = `refs/heads/${LINE_PREFIX}${line.version}`
    if (dryRun) { deleted.push(`${line.version}（只報告，沒刪）`); continue }
    const r = git(['push', 'origin', `--force-with-lease=${ref}:${line.sha}`, '--delete', ref])
    if (r.status === 0) deleted.push(line.version)
    else failed.push(`${line.version}：${fail('刪分支', r)}`)
  }
  for (const f of failed) log(`清理發版線：${f}`)
  return { status: failed.length ? 'error' : 'cleaned', deleted, skipped: plan.skipped, text: `清掉發版線 ${deleted.join('、') || '（無）'}${failed.length ? `；沒刪成：${failed.join('；')}` : ''}` }
}
