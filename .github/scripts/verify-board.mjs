import { execFileSync } from 'node:child_process'
import { isMainScript } from '../../build/lib/root.mjs'
import { LABEL_FIX, LABEL_VERIFY, LABEL_WAIT_DEVICE, REASSIGN_AFTER_MS, VERIFIER_PREFIX, verifyState } from './issue-status.mjs'

const PAGE_SIZE = 100
const MAX_PAGES = 50
const labelNames = issue => (issue.labels ?? []).map(l => (typeof l === 'string' ? l : l.name))

export function assignedOf(issue) {
  const labelVerifiers = [...new Set(labelNames(issue).filter(n => n.startsWith(VERIFIER_PREFIX) && n.length > VERIFIER_PREFIX.length).map(n => n.slice(VERIFIER_PREFIX.length)))]
  const { assigned, result } = verifyState(issue.comments ?? [], issue.labelEvents)
  if (assigned && result && result.at >= assigned.at) return null
  const latest = assigned ? { verifier: assigned.who, at: Number.isFinite(assigned.at) ? assigned.at : null } : null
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
  const mins = Math.round((at + REASSIGN_AFTER_MS - now) / 60_000)
  if (mins === 0) return '已到期'
  const abs = Math.abs(mins)
  const span = abs >= 60 ? `${Math.floor(abs / 60)} 小時${abs % 60 ? ` ${abs % 60} 分` : ''}` : `${abs} 分`
  return mins >= 0 ? `剩 ${span}` : `已逾時 ${span}`
}

export function verifyRows(issues, now = Date.now()) {
  const byVerifier = new Map()
  for (const issue of issues ?? []) {
    if (!issue || issue.pull_request || String(issue.state ?? '').toLowerCase() !== 'open') continue
    const labels = labelNames(issue)
    if (!labels.includes(LABEL_VERIFY) || labels.includes(LABEL_FIX) || labels.includes(LABEL_WAIT_DEVICE)) continue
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

const cell = text => String(text).replace(/[\\|]/g, '\\$&')

export function formatVerifyColumn(rows) {
  const lines = ['| 夥伴 | 正在驗 |', '| --- | --- |']
  if (!rows.length) lines.push('| （無） |  |')
  for (const row of rows) lines.push(`| ${cell(row.verifier)} | ${row.items.map(i => `#${i.number}（${i.remaining}）`).join('、')} |`)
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
  const unique = new Map()
  for (const issue of listed) if (!issue.pull_request) unique.set(issue.number, issue)
  return [...unique.values()]
    .map(issue => ({
      ...issue,
      state: String(issue.state ?? '').toLowerCase(),
      comments: fetchAllPages(
        run,
        page => `repos/{owner}/{repo}/issues/${issue.number}/comments?per_page=${PAGE_SIZE}&page=${page}`,
        `#${issue.number} 的留言`,
      ),
      labelEvents: fetchAllPages(
        run,
        page => `repos/{owner}/{repo}/issues/${issue.number}/events?per_page=${PAGE_SIZE}&page=${page}`,
        `#${issue.number} 的標籤紀錄`,
      ).filter(e => e?.event === 'labeled' || e?.event === 'unlabeled'),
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
