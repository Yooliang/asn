import { execFileSync } from 'node:child_process'
import { isMainScript } from '../../build/lib/root.mjs'

export const LABEL_VERIFY = '狀態-等驗收'
export const LABEL_FIX = '狀態-待修'
export const CLAIM_PREFIX = '領取-'
export const VERIFIER_PREFIX = '驗收-'
export const REMIND_AFTER_MS = 4 * 60 * 60 * 1000
export const REASSIGN_AFTER_MS = 6 * 60 * 60 * 1000
const NOT_VERIFIERS = new Set(['小問', 'Gemini'])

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

const labelNames = issue => (issue?.labels ?? []).map(l => (typeof l === 'string' ? l : l.name))
const hasLabel = (issue, label) => labelNames(issue).includes(label)
const verifierLabels = issue => labelNames(issue).filter(n => n.startsWith(VERIFIER_PREFIX))

export function planMerged(issue) {
  if (!issue || issue.pull_request || issue.state !== 'open') return null
  if (hasLabel(issue, LABEL_VERIFY) && !hasLabel(issue, LABEL_FIX)) return null
  return { add: [LABEL_VERIFY], remove: hasLabel(issue, LABEL_FIX) ? [LABEL_FIX] : [], comment: true }
}

export function planFixLabeled(issue) {
  if (!issue || issue.pull_request) return null
  return { add: [], remove: [...(hasLabel(issue, LABEL_VERIFY) ? [LABEL_VERIFY] : []), ...verifierLabels(issue)], comment: false }
}

export function planClosed(issue) {
  if (!issue || issue.pull_request) return null
  return { add: [], remove: [...[LABEL_VERIFY, LABEL_FIX].filter(n => hasLabel(issue, n)), ...verifierLabels(issue)], comment: false }
}

export function rosterFromLabels(names) {
  return [...new Set(names.filter(n => n.startsWith(CLAIM_PREFIX)).map(n => n.slice(CLAIM_PREFIX.length)).filter(n => n && !NOT_VERIFIERS.has(n)))].sort()
}

export function workloadOf(openIssues) {
  const load = {}
  for (const issue of openIssues) {
    if (issue.pull_request) continue
    for (const name of labelNames(issue)) {
      if (name.startsWith(CLAIM_PREFIX) || name.startsWith(VERIFIER_PREFIX)) {
        const who = name.slice(name.indexOf('-') + 1)
        load[who] = (load[who] ?? 0) + 1
      }
    }
  }
  return load
}

export function pickVerifier({ roster, exclude = [], workload = {}, seed = 0 }) {
  const pool = roster.filter(who => !exclude.includes(who))
  if (!pool.length) return null
  const start = ((seed % roster.length) + roster.length) % roster.length
  const distance = who => (roster.indexOf(who) - start + roster.length) % roster.length
  return pool.sort((a, b) => (workload[a] ?? 0) - (workload[b] ?? 0) || distance(a) - distance(b))[0]
}

const ASSIGN_RE = /^【自動】指定驗收人：([^，\s]+)，/
const REMIND_RE = /^【自動】提醒驗收人：([^，\s]+)，/
const RESULT_RE = /^(?:結果：(?:過|沒過|部分)|驗收：(?:過|沒過|部分|程式面過|沒過（|過（))/
const DEVICE_ONLY_RE = /(?:剩：真機|剩真機|只差真機|真機[^\n]{0,12}(?:待|未驗|另計))/

export function verifyState(comments) {
  let assigned = null
  let reminded = false
  let result = null
  let mergedAt = 0
  for (const c of comments) {
    const body = String(c.body ?? '').trimStart()
    const at = Date.parse(c.created_at ?? c.createdAt ?? '')
    const assign = body.match(ASSIGN_RE)
    if (assign) { assigned = { who: assign[1], at }; reminded = false; result = null; continue }
    if (assigned && REMIND_RE.test(body)) { reminded = true; continue }
    if (/^【自動】#\d+ 已合進主線/.test(body)) { mergedAt = at; assigned = null; reminded = false; result = null; continue }
    if (RESULT_RE.test(body)) result = { at, deviceOnly: DEVICE_ONLY_RE.test(body) }
  }
  return { assigned, reminded, result, mergedAt }
}

export function planVerify({ issue, comments = [], roster = [], workload = {}, now = Date.now() }) {
  if (!issue || issue.pull_request || issue.state !== 'open') return null
  if (!hasLabel(issue, LABEL_VERIFY) || hasLabel(issue, LABEL_FIX)) return null
  const { assigned, reminded, result } = verifyState(comments)
  if (result && (!assigned || result.at >= assigned.at)) return null
  if (result?.deviceOnly) return null
  const authors = labelNames(issue).filter(n => n.startsWith(CLAIM_PREFIX)).map(n => n.slice(CLAIM_PREFIX.length))
  if (!assigned) {
    const who = pickVerifier({ roster, exclude: authors, workload, seed: issue.number ?? 0 })
    return who ? { action: 'assign', who, previous: null } : null
  }
  const age = now - assigned.at
  if (age >= REASSIGN_AFTER_MS) {
    const who = pickVerifier({ roster, exclude: [...authors, assigned.who], workload, seed: (issue.number ?? 0) + 1 })
    return who ? { action: 'assign', who, previous: assigned.who } : null
  }
  if (age >= REMIND_AFTER_MS && !reminded) return { action: 'remind', who: assigned.who, previous: null }
  return null
}

export const assignComment = ({ who, previous }) => previous
  ? `【自動】指定驗收人：${who}，接替 ${previous}（6 小時內沒有驗收結果，換下一位）。請在 6 小時內回結果：通過就關單；沒過就改掛「${LABEL_FIX}」並寫哪裡沒過。只差真機的寫明剩下的真機項目，不受這個期限。`
  : `【自動】指定驗收人：${who}，請在 6 小時內回結果：通過就關單；沒過就改掛「${LABEL_FIX}」並寫哪裡沒過。只差真機的寫明剩下的真機項目，不受這個期限。`

export const remindComment = ({ who }) =>
  `【自動】提醒驗收人：${who}，這張單指定驗收已滿 4 小時，還沒有結果；滿 6 小時會自動換下一位。驗完請留言寫結果：通過就關單，沒過就改掛「${LABEL_FIX}」並寫哪裡沒過。`

export function applyVerify(tool, n, plan, issue) {
  if (!plan) return false
  if (plan.action === 'remind') { tool.comment(n, remindComment(plan)); return true }
  const old = verifierLabels(issue).filter(name => name !== VERIFIER_PREFIX + plan.who)
  if (old.length) tool.remove(n, old)
  if (!hasLabel(issue, VERIFIER_PREFIX + plan.who)) tool.add(n, [VERIFIER_PREFIX + plan.who])
  tool.comment(n, assignComment(plan))
  return true
}

export const mergedComment = ({ pr, sha, milestone }) =>
  `【自動】#${pr} 已合進主線（提交 ${String(sha).slice(0, 8)}${milestone ? `，里程碑 ${milestone}` : ''}），這張單改掛「${LABEL_VERIFY}」。機器會另外指定一位非作者的驗收人，6 小時內回結果：通過就關單；沒過就改掛「${LABEL_FIX}」並寫哪裡沒過，再修的 PR 合進主線後會自動回到「${LABEL_VERIFY}」。`

export const isPack = pr => /^合併包/.test(String(pr?.title ?? ''))
export const packMembers = pr => [...String(pr?.body ?? '').matchAll(/^- #(\d+)[（(]/gm)].map(m => Number(m[1]))

const missing = e => /HTTP 404|Not Found/i.test(`${e?.stderr ?? ''}${e?.message ?? ''}`)

const MERGED_PAGES = 30

export const runGh = (args, input, bin = 'gh') => execFileSync(bin, args, { encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024 })

export function ghTool(repo, run = runGh) {
  return {
    issue: n => { try { return JSON.parse(run(['api', `repos/${repo}/issues/${n}`])) } catch (e) { if (missing(e)) return null; throw e } },
    add: (n, names) => { for (const name of names) run(['api', '-X', 'POST', `repos/${repo}/issues/${n}/labels`, '-f', `labels[]=${name}`]) },
    remove: (n, names) => { for (const name of names) { try { run(['api', '-X', 'DELETE', `repos/${repo}/issues/${n}/labels/${encodeURIComponent(name)}`]) } catch (e) { if (!missing(e)) throw e } } },
    comment: (n, body) => run(['issue', 'comment', String(n), '--repo', repo, '--body', body]),
    comments: n => {
      const out = []
      for (let page = 1; page <= 10; page++) {
        const rows = JSON.parse(run(['api', `repos/${repo}/issues/${n}/comments?per_page=100&page=${page}`]))
        out.push(...rows)
        if (rows.length < 100) return out
      }
      throw new Error(`#${n} 的留言翻滿 10 頁還沒讀完，不能確定驗收指定到哪一步`)
    },
    labelNames: () => {
      const out = []
      for (let page = 1; page <= 10; page++) {
        const rows = JSON.parse(run(['api', `repos/${repo}/labels?per_page=100&page=${page}`]))
        out.push(...rows.map(r => r.name))
        if (rows.length < 100) return out
      }
      throw new Error('標籤翻滿 10 頁還沒讀完，不能確定驗收人名單')
    },
    openIssues: () => {
      const out = []
      for (let page = 1; page <= 20; page++) {
        const rows = JSON.parse(run(['api', `repos/${repo}/issues?state=open&per_page=100&page=${page}`]))
        out.push(...rows.filter(r => !r.pull_request))
        if (rows.length < 100) return out
      }
      throw new Error('開著的單翻滿 20 頁還沒讀完，不能確定每個人手上幾張')
    },
    pushedPrs: (before, after) => {
      const zero = /^0+$/.test(String(before ?? ''))
      const shas = []
      if (zero) shas.push(after)
      else {
        let total = 0
        for (let page = 1; page <= 10; page++) {
          const cmp = JSON.parse(run(['api', `repos/${repo}/compare/${before}...${after}?per_page=100&page=${page}`]))
          total = cmp.total_commits ?? 0
          shas.push(...(cmp.commits ?? []).map(c => c.sha))
          if (shas.length >= total || !(cmp.commits ?? []).length) break
        }
        if (shas.length < total) throw new Error(`這次推送有 ${total} 個提交，只讀到 ${shas.length} 個，不能確定漏沒漏單`)
      }
      const prs = new Map()
      for (const sha of shas) {
        for (const pr of JSON.parse(run(['api', `repos/${repo}/commits/${sha}/pulls?per_page=100`]))) {
          if (pr.merged_at && pr.base?.ref === 'main') prs.set(pr.number, pr)
        }
      }
      for (const pack of [...prs.values()].filter(p => isPack(p))) {
        prs.delete(pack.number)
        for (const n of packMembers(pack)) {
          let pr
          try { pr = JSON.parse(run(['api', `repos/${repo}/pulls/${n}`])) } catch (e) { if (missing(e)) continue; throw e }
          if (pr.merged_at && pr.base?.ref === 'main') prs.set(pr.number, pr)
        }
      }
      return [...prs.values()].sort((a, b) => a.number - b.number)
    },
    mergedPrs: since => {
      const out = []
      for (let page = 1; page <= MERGED_PAGES; page++) {
        const rows = JSON.parse(run(['api', `repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`]))
        out.push(...rows.filter(p => p.merged_at && p.merged_at >= since))
        if (rows.length < 100 || rows.every(p => p.updated_at < since)) return out
      }
      throw new Error(`翻滿 ${MERGED_PAGES} 頁（${MERGED_PAGES * 100} 張）還沒到起算日 ${since}，清單不完整；把起算日往後改再跑`)
    },
  }
}

export function applyPlan(tool, n, plan, body) {
  if (!plan) return false
  if (plan.add.length) tool.add(n, plan.add)
  if (plan.remove.length) tool.remove(n, plan.remove)
  if (plan.comment) tool.comment(n, body)
  return true
}

export function listUnmarked(tool, since) {
  const found = new Map()
  for (const pr of tool.mergedPrs(since)) {
    for (const n of issuesFromPr({ title: pr.title, body: pr.body }).filter(n => n !== pr.number)) found.set(n, [...(found.get(n) ?? []), pr.number])
  }
  const rows = []
  for (const [n, prs] of [...found].sort((a, b) => a[0] - b[0])) {
    const issue = tool.issue(n)
    if (!issue || issue.pull_request || issue.state !== 'open') continue
    if (hasLabel(issue, LABEL_VERIFY) || hasLabel(issue, LABEL_FIX)) continue
    rows.push({ issue: n, title: issue.title ?? '', prs })
  }
  return rows
}

export function runEvent(env, tool, log = console.error, now = Date.now()) {
  const done = []
  const failed = []
  const attempt = (n, run) => { try { if (run()) done.push(n) } catch (e) { failed.push(n); log(`#${n} 沒處理成：${String(e?.stderr || e?.message || e).trim()}`) } }
  let context = null
  const verifyContext = () => {
    if (!context) {
      const openIssues = tool.openIssues()
      context = { roster: rosterFromLabels(tool.labelNames()), workload: workloadOf(openIssues), openIssues }
    }
    return context
  }
  const verifyOne = (n, issue) => {
    const { roster, workload } = verifyContext()
    return applyVerify(tool, n, planVerify({ issue: { ...issue, number: n }, comments: tool.comments(n), roster, workload, now }), issue)
  }
  if (env.EVENT === 'pushed') {
    for (const pr of tool.pushedPrs(env.BEFORE, env.AFTER)) {
      const body = mergedComment({ pr: pr.number, sha: pr.merge_commit_sha, milestone: pr.milestone?.title })
      for (const n of issuesFromPr({ title: pr.title, body: pr.body }).filter(n => n !== pr.number)) attempt(n, () => {
        const issue = tool.issue(n)
        const merged = applyPlan(tool, n, planMerged(issue), body)
        if (!issue || issue.pull_request || issue.state !== 'open') return merged
        const labelled = merged ? { ...issue, labels: [...labelNames(issue).filter(name => name !== LABEL_FIX), LABEL_VERIFY] } : issue
        return verifyOne(n, labelled) || merged
      })
    }
  } else if (env.EVENT === 'verify-labeled') {
    const n = Number(env.ISSUE_NUMBER)
    attempt(n, () => verifyOne(n, tool.issue(n)))
  } else if (env.EVENT === 'verify-patrol') {
    const { openIssues } = verifyContext()
    for (const issue of openIssues.filter(i => hasLabel(i, LABEL_VERIFY) && !hasLabel(i, LABEL_FIX))) {
      attempt(issue.number, () => verifyOne(issue.number, issue))
    }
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
    if (process.env.EVENT === 'list') {
      const rows = listUnmarked(ghTool(process.env.GITHUB_REPOSITORY), process.env.LIST_SINCE || '2026-11-01')
      for (const r of rows) console.log(`#${r.issue}\t${r.title}\t${r.prs.map(p => `#${p}`).join('、')}`)
      console.log(`共 ${rows.length} 張合過 PR 但沒有狀態的開著的單（只列出，沒有改任何東西）`)
      process.exit(0)
    }
    const done = runEvent(process.env, ghTool(process.env.GITHUB_REPOSITORY))
    console.log(done.length ? `已處理：${done.map(n => `#${n}`).join('、')}` : '沒有要處理的單')
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
