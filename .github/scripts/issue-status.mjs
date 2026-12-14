import { execFileSync } from 'node:child_process'
import { isMainScript } from '../../build/lib/root.mjs'

export const LABEL_VERIFY = '狀態-等驗收'
export const LABEL_FIX = '狀態-待修'

const NUM = /#(\d+)/g
const numbersIn = text => [...String(text).matchAll(NUM)].map(m => Number(m[1]))

export function issuesFromPr({ title = '', body = '' }) {
  const head = String(body).split(/^(?:## (?:必填檢查|復發單號|預期畫面差異|回退方式)|- \[[ xX]\])/m)[0]
  const fromTitle = numbersIn((String(title).match(/[（(]((?:\s*#\d+[、,，\s]*)+)[）)]\s*$/) ?? [])[1] ?? '')
  const claimed = [...head.matchAll(/對應(?:單號|的單|單)?[：:\s]*((?:#\d+[、,，\s和及與]*)+)/g)].flatMap(m => numbersIn(m[1]))
  const partial = [...`${title}\n${head}`.matchAll(/(?:參考|Refs?)[：:\s]*((?:#\d+[、,，\s和及與]*)+)/g)].flatMap(m => numbersIn(m[1]))
  const skip = new Set(partial)
  return [...new Set([...fromTitle, ...claimed])].filter(n => !skip.has(n)).sort((a, b) => a - b)
}

const hasLabel = (issue, label) => (issue.labels ?? []).map(l => (typeof l === 'string' ? l : l.name)).includes(label)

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

const missing = e => /HTTP 404|Not Found/i.test(`${e?.stderr ?? ''}${e?.message ?? ''}`)

export function ghTool(repo, run = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input })) {
  return {
    issue: n => { try { return JSON.parse(run(['api', `repos/${repo}/issues/${n}`])) } catch (e) { if (missing(e)) return null; throw e } },
    add: (n, names) => { for (const name of names) run(['api', '-X', 'POST', `repos/${repo}/issues/${n}/labels`, '-f', `labels[]=${name}`]) },
    remove: (n, names) => { for (const name of names) { try { run(['api', '-X', 'DELETE', `repos/${repo}/issues/${n}/labels/${encodeURIComponent(name)}`]) } catch (e) { if (!missing(e)) throw e } } },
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

export function runEvent(env, tool, log = console.error) {
  const done = []
  const failed = []
  const attempt = (n, run) => { try { if (run()) done.push(n) } catch (e) { failed.push(n); log(`#${n} 沒處理成：${String(e?.stderr || e?.message || e).trim()}`) } }
  if (env.EVENT === 'merged') {
    const numbers = issuesFromPr({ title: env.PR_TITLE, body: env.PR_BODY }).filter(n => n !== Number(env.PR_NUMBER))
    const body = mergedComment({ pr: env.PR_NUMBER, sha: env.PR_SHA, milestone: env.PR_MILESTONE })
    for (const n of numbers) attempt(n, () => applyPlan(tool, n, planMerged(tool.issue(n)), body))
  } else if (env.EVENT === 'fix-labeled') {
    const n = Number(env.ISSUE_NUMBER)
    attempt(n, () => applyPlan(tool, n, planFixLabeled(tool.issue(n)), ''))
  } else if (env.EVENT === 'closed') {
    const n = Number(env.ISSUE_NUMBER)
    attempt(n, () => applyPlan(tool, n, planClosed(tool.issue(n)), ''))
  }
  if (failed.length) throw new Error(`這些單的狀態沒換成：${failed.map(n => `#${n}`).join('、')}`)
  return done
}

if (isMainScript(import.meta.url)) {
  try {
    const done = runEvent(process.env, ghTool(process.env.GITHUB_REPOSITORY))
    console.log(done.length ? `已處理：${done.map(n => `#${n}`).join('、')}` : '沒有要處理的單')
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
