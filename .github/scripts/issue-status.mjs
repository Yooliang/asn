import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export const LABEL_VERIFY = '狀態-等驗收'
export const LABEL_FIX = '狀態-待修'

const NUM = /#(\d+)/g
const numbersIn = text => [...String(text).matchAll(NUM)].map(m => Number(m[1]))

export function issuesFromPr({ title = '', body = '' }) {
  const head = String(body).split(/^## 必填檢查/m)[0]
  const fromTitle = numbersIn((String(title).match(/[（(]((?:\s*#\d+[、,，\s]*)+)[）)]\s*$/) ?? [])[1] ?? '')
  const claimed = [...head.matchAll(/對應(?:單號|的單|單)?[：:\s]*((?:#\d+[、,，\s和及與]*)+)/g)].flatMap(m => numbersIn(m[1]))
  const partial = [...head.matchAll(/(?:參考|Refs?)[：:\s]*((?:#\d+[、,，\s和及與]*)+)/g)].flatMap(m => numbersIn(m[1]))
  const skip = new Set(partial)
  return [...new Set([...fromTitle, ...claimed])].filter(n => !skip.has(n)).sort((a, b) => a - b)
}

const hasLabel = (issue, name) => (issue.labels ?? []).some(l => (typeof l === 'string' ? l : l.name) === name)

export function planMerged(issue) {
  if (!issue || issue.pull_request || issue.state !== 'open') return null
  return { add: [LABEL_VERIFY], remove: hasLabel(issue, LABEL_FIX) ? [LABEL_FIX] : [], comment: true }
}

export function planFixLabeled(issue) {
  if (!issue || issue.pull_request) return null
  return { add: [], remove: hasLabel(issue, LABEL_VERIFY) ? [LABEL_VERIFY] : [], comment: false }
}

export function planClosed(issue) {
  if (!issue || issue.pull_request) return null
  return { add: [], remove: [LABEL_VERIFY, LABEL_FIX].filter(n => hasLabel(issue, n)), comment: false }
}

export const mergedComment = ({ pr, sha, milestone }) =>
  `【自動】#${pr} 已合進主線（提交 ${String(sha).slice(0, 8)}${milestone ? `，里程碑 ${milestone}` : ''}），這張單改掛「${LABEL_VERIFY}」。請有空的人領來驗：通過就關單；沒過就改掛「${LABEL_FIX}」並寫哪裡沒過，再修的 PR 合進主線後會自動回到「${LABEL_VERIFY}」。`

export function ghTool(repo, run = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input })) {
  return {
    issue: n => { try { return JSON.parse(run(['api', `repos/${repo}/issues/${n}`])) } catch { return null } },
    add: (n, names) => { for (const name of names) run(['api', '-X', 'POST', `repos/${repo}/issues/${n}/labels`, '-f', `labels[]=${name}`]) },
    remove: (n, names) => { for (const name of names) { try { run(['api', '-X', 'DELETE', `repos/${repo}/issues/${n}/labels/${encodeURIComponent(name)}`]) } catch {} } },
    comment: (n, body) => run(['issue', 'comment', String(n), '--repo', repo, '--body', body]),
  }
}

export function applyPlan(tool, n, plan, body) {
  if (!plan) return false
  if (plan.add.length) tool.add(n, plan.add)
  if (plan.remove.length) tool.remove(n, plan.remove)
  if (plan.comment) tool.comment(n, body)
  return true
}

export function runEvent(env, tool) {
  const done = []
  if (env.EVENT === 'merged') {
    const numbers = issuesFromPr({ title: env.PR_TITLE, body: env.PR_BODY }).filter(n => n !== Number(env.PR_NUMBER))
    const body = mergedComment({ pr: env.PR_NUMBER, sha: env.PR_SHA, milestone: env.PR_MILESTONE })
    for (const n of numbers) if (applyPlan(tool, n, planMerged(tool.issue(n)), body)) done.push(n)
  } else if (env.EVENT === 'fix-labeled') {
    const n = Number(env.ISSUE_NUMBER)
    if (applyPlan(tool, n, planFixLabeled(tool.issue(n)), '')) done.push(n)
  } else if (env.EVENT === 'closed') {
    const n = Number(env.ISSUE_NUMBER)
    if (applyPlan(tool, n, planClosed(tool.issue(n)), '')) done.push(n)
  }
  return done
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const done = runEvent(process.env, ghTool(process.env.GITHUB_REPOSITORY))
  console.log(done.length ? `已處理：${done.map(n => `#${n}`).join('、')}` : '沒有要處理的單')
}
