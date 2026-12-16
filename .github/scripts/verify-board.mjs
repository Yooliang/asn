import { execFileSync } from 'node:child_process'
import { isMainScript } from '../../build/lib/root.mjs'
import { LABEL_VERIFY } from './issue-status.mjs'

export const VERIFY_HOURS = 6
const ASSIGN_RE = /^【自動】指定驗收人：([^，\s]+)，/
const PAGE_SIZE = 100
const MAX_PAGES = 50
const labelNames = issue => (issue.labels ?? []).map(l => (typeof l === 'string' ? l : l.name))

export function assignedOf(issue) {
  const labelVerifiers = [...new Set(labelNames(issue).filter(n => n.startsWith('驗收-') && n.length > 3).map(n => n.slice(3)))]
  let latest = null
  for (const c of issue.comments ?? []) {
    const verifier = String(c.body ?? '').trimStart().match(ASSIGN_RE)?.[1]
    if (!verifier) continue
    const at = Date.parse(c.created_at ?? c.createdAt ?? '')
    if (!latest || (Number.isFinite(at) && at >= latest.at)) latest = { verifier, at: Number.isFinite(at) ? at : null }
  }
  if (labelVerifiers.length > 1) {
    if (latest && labelVerifiers.includes(latest.verifier)) return { verifier: latest.verifier, at: latest.at }
    return { verifier: `不明（多個驗收標籤：${labelVerifiers.join('、')}）`, at: null }
  }
  const verifier = labelVerifiers[0] ?? latest?.verifier ?? null
  if (!verifier) return null
  const at = latest && latest.verifier === verifier ? latest.at : null
  return { verifier, at }
}

export function remainingText(at, now) {
  if (at == null || !Number.isFinite(at)) return '指定時間不明'
  const mins = Math.round((at + VERIFY_HOURS * 3600_000 - now) / 60_000)
  if (mins === 0) return '已到期'
  const abs = Math.abs(mins)
  const span = abs >= 60 ? `${Math.floor(abs / 60)} 小時${abs % 60 ? ` ${abs % 60} 分` : ''}` : `${abs} 分`
  return mins >= 0 ? `剩 ${span}` : `已逾時 ${span}`
}

export function verifyRows(issues, now = Date.now()) {
  const byVerifier = new Map()
  for (const issue of issues ?? []) {
    if (!issue || issue.pull_request || String(issue.state ?? '').toLowerCase() !== 'open') continue
    if (!labelNames(issue).includes(LABEL_VERIFY)) continue
    const assigned = assignedOf(issue)
    if (!assigned) continue
    const row = byVerifier.get(assigned.verifier) ?? []
    row.push({ number: issue.number, remaining: remainingText(assigned.at, now) })
    byVerifier.set(assigned.verifier, row)
  }
  return [...byVerifier.entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'zh-Hant'))
    .map(([verifier, items]) => ({ verifier, items: items.sort((x, y) => x.number - y.number) }))
}

export function formatVerifyColumn(rows) {
  const lines = ['| 夥伴 | 正在驗 |', '| --- | --- |']
  if (!rows.length) lines.push('| （無） |  |')
  for (const row of rows) lines.push(`| ${row.verifier} | ${row.items.map(i => `#${i.number}（${i.remaining}）`).join('、')} |`)
  return lines.join('\n')
}

function fetchAllPages(run, pathForPage, what) {
  const rows = []
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = JSON.parse(run(['api', pathForPage(page)]))
    if (!Array.isArray(batch)) throw new Error(`${what}讀到的不是清單，正在驗欄不產出`)
    rows.push(...batch)
    if (batch.length < PAGE_SIZE) return rows
  }
  throw new Error(`${what}超過 ${MAX_PAGES * PAGE_SIZE} 筆還沒讀完，正在驗欄不產出，免得漏列`)
}

export function fetchIssues(run) {
  const listed = fetchAllPages(
    run,
    page => `repos/{owner}/{repo}/issues?state=open&labels=${encodeURIComponent(LABEL_VERIFY)}&per_page=${PAGE_SIZE}&page=${page}`,
    '等驗收單',
  )
  return listed
    .filter(issue => !issue.pull_request)
    .map(issue => ({
      ...issue,
      state: String(issue.state ?? '').toLowerCase(),
      comments: fetchAllPages(
        run,
        page => `repos/{owner}/{repo}/issues/${issue.number}/comments?per_page=${PAGE_SIZE}&page=${page}`,
        `#${issue.number} 的留言`,
      ),
    }))
}

if (isMainScript(import.meta.url)) {
  try {
    const run = args => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    console.log(formatVerifyColumn(verifyRows(fetchIssues(run))))
  } catch (e) {
    console.error(`正在驗欄讀不到：${String(e?.stderr || e?.message || e).trim()}`)
    process.exitCode = 1
  }
}
