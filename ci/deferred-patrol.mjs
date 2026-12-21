import { execFileSync } from 'node:child_process'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { LINE_FLOOR, lineMilestone } from '../release/version_line.mjs'
import { isNone, parseChecklist } from './pr-checklist.mjs'

export const REPO = 'Yooliang/asn'
export const STALE_DAYS = 3
export const SINCE = '2026-12-11T09:13:21Z'
export const mustClaim = (floor = LINE_FLOOR) => Object.freeze([lineMilestone(floor, floor), '不佔版本'])
const CLAIM_LABEL = '領取-'
const REF = /#(\d+)/g
const DAY = 86_400_000
const PAGE = 100

export function deferredRefs(prs) {
  const refs = new Map()
  for (const pr of prs) {
    const less = parseChecklist(pr.body ?? '').find(i => i.id === 'less')
    if (!less?.found || isNone(less.desc)) continue
    for (const line of less.entries) {
      for (const [, digits] of line.matchAll(REF)) {
        const number = Number(digits)
        if (number !== pr.number) refs.set(number, [...(refs.get(number) ?? []), { pr: pr.number, mergedAt: pr.mergedAt, mergeSha: pr.mergeSha, line }])
      }
    }
  }
  return refs
}

export function judge(refs, tickets, { now, mentionedAfter, floor = LINE_FLOOR }) {
  const out = { closedUnmentioned: [], unclaimed: [], stale: [], pullRefs: [] }
  const claimNeeded = mustClaim(floor)
  for (const [number, from] of refs) {
    const t = tickets.get(number)
    const row = { number, title: t.title, from }
    if (t.isPull) {
      out.pullRefs.push(row)
    } else if (t.state === 'closed') {
      const last = from.reduce((a, b) => (a.mergedAt > b.mergedAt ? a : b))
      if (!mentionedAfter(number, last.mergeSha)) out.closedUnmentioned.push({ ...row, reason: t.stateReason })
    } else {
      const idle = now - Date.parse(t.updatedAt)
      const claimed = t.assigned || t.labels.some(l => l.startsWith(CLAIM_LABEL))
      if (!claimed && claimNeeded.includes(t.milestone)) out.unclaimed.push({ ...row, milestone: t.milestone })
      if (idle > STALE_DAYS * DAY) out.stale.push({ ...row, days: Math.floor(idle / DAY) })
    }
  }
  return out
}

const entry = (row, note) => [`- #${row.number} ${row.title.slice(0, 60)}${note}`, ...row.from.map(f => `    來自 #${f.pr}：${f.line.slice(0, 90)}`)].join('\n')

export function render(result, { prCount, ticketCount, calls }) {
  const head = `懸空延後巡檢：掃了 ${prCount} 張併入的 PR，少做項目指到 ${ticketCount} 張單（GitHub 呼叫 ${calls} 次）`
  const sections = [
    ['單已關，但 PR 併入後主線沒有提交提到它', result.closedUnmentioned, r => (r.reason ? `（關閉原因：${r.reason}）` : '')],
    ['沒人領', result.unclaimed, r => `（里程碑 ${r.milestone}）`],
    [`超過 ${STALE_DAYS} 天沒動`, result.stale, r => `（${r.days} 天）`],
    ['指到的是 PR 不是單，沒有檢查', result.pullRefs, () => ''],
  ].filter(([, rows]) => rows.length)
  const body = sections.map(([title, rows, note]) => `\n${title}（${rows.length}）\n${rows.map(r => entry(r, note(r))).join('\n')}`)
  return [head, ...(body.length ? body : ['沒有要處理的。'])].join('\n')
}

export function fetchMergedPrs(api, since = SINCE) {
  const found = []
  for (let page = 1; ; page++) {
    const batch = api(`repos/${REPO}/pulls?state=closed&sort=updated&direction=desc&per_page=${PAGE}&page=${page}`)
    found.push(...batch.filter(p => p.base?.ref === 'main' && p.merged_at && p.merged_at >= since)
      .map(p => ({ number: p.number, body: p.body, mergedAt: p.merged_at, mergeSha: p.merge_commit_sha })))
    if (batch.length < PAGE || batch.at(-1).updated_at < since) return found
  }
}

export const toTicket = issue => ({
  title: issue.title,
  state: issue.state,
  stateReason: issue.state_reason,
  milestone: issue.milestone?.title ?? '',
  labels: (issue.labels ?? []).map(l => l.name),
  assigned: (issue.assignees ?? []).length > 0,
  updatedAt: issue.updated_at,
  isPull: Boolean(issue.pull_request),
})

export function patrol({ api, mentionedAfter, now, since = SINCE, floor = LINE_FLOOR }) {
  let calls = 0
  const counted = url => { calls++; return api(url) }
  const prs = fetchMergedPrs(counted, since)
  const refs = deferredRefs(prs)
  const tickets = new Map([...refs.keys()].map(n => [n, toTicket(counted(`repos/${REPO}/issues/${n}`))]))
  return render(judge(refs, tickets, { now, mentionedAfter, floor }), { prCount: prs.length, ticketCount: refs.size, calls })
}

export const gitMentionedAfter = (dir = repoRoot, ref = 'origin/main') => (number, sha) =>
  execFileSync('git', ['log', `${sha}..${ref}`, '--format=%h', '-E', `--grep=#${number}([^0-9]|$)`], { cwd: dir, encoding: 'utf8' }).trim() !== ''

const gh = url => JSON.parse(execFileSync('gh', ['api', url], { encoding: 'utf8', maxBuffer: 1 << 28 }))

if (isMainScript(import.meta.url)) {
  execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoRoot })
  console.log(patrol({ api: gh, mentionedAfter: gitMentionedAfter(), now: Date.now() }))
}
