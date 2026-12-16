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
  if (hasLabel(issue, LABEL_VERIFY) && !hasLabel(issue, LABEL_FIX)) return null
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

export function deviceRemainder(body) {
  const lines = String(body ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  if (!/^結果[：:]\s*部分$/.test(lines[0] ?? '')) return null
  const item = (lines[1] ?? '').match(/^剩[：:]\s*真機[：:]\s*(.+)$/)?.[1]?.trim()
  return item ? item : null
}

export const CHECKLIST_TITLE = '真機驗收清單'
export const isChecklist = issue => String(issue?.title ?? '').startsWith(CHECKLIST_TITLE)
export const checklistLine = (n, item) => `- [ ] #${n} ${item}`
export const checklistHas = (body, n) => new RegExp(`^[-*] \\[[ xX]\\] #${n}(?:\\s|（|\\(|$)`, 'm').test(String(body ?? ''))
export const checklistHasOpen = (body, n) => new RegExp(`^[-*] \\[ \\] #${n}(?:\\s|（|\\(|$)`, 'm').test(String(body ?? ''))
export const withChecklistLine = (body, n, item) =>
  checklistHasOpen(body, n) ? String(body ?? '') : `${String(body ?? '').replace(/\s*$/, '')}\n${checklistLine(n, item)}\n`
export const TRUSTED_ASSOCIATIONS = ['OWNER', 'MEMBER', 'COLLABORATOR']
export const isTrusted = association => TRUSTED_ASSOCIATIONS.includes(String(association ?? ''))
export const deviceComment = ({ checklist, item }) =>
  `【自動】程式面已驗過、只差真機的「${item}」已記到真機驗收清單 #${checklist}，這張單先關；真機驗完在清單上勾掉，沒過就開新單寫清楚哪裡不對。`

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
    checklist: () => {
      const q = encodeURIComponent(`repo:${repo} is:issue is:open in:title ${CHECKLIST_TITLE}`)
      const rows = JSON.parse(run(['api', `search/issues?q=${q}&sort=created&order=desc&per_page=20`])).items ?? []
      return rows.find(r => isChecklist(r) && !r.pull_request && isTrusted(r.author_association)) ?? null
    },
    setBody: (n, body) => run(['api', '-X', 'PATCH', `repos/${repo}/issues/${n}`, '--input', '-'], JSON.stringify({ body })),
    close: n => run(['api', '-X', 'PATCH', `repos/${repo}/issues/${n}`, '--input', '-'], JSON.stringify({ state: 'closed', state_reason: 'completed' })),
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

export function transferDevice(tool, n, item) {
  const issue = tool.issue(n)
  if (!issue || issue.pull_request || issue.state !== 'open' || isChecklist(issue)) return false
  if (!hasLabel(issue, LABEL_VERIFY) || hasLabel(issue, LABEL_FIX)) return false
  const list = tool.checklist()
  if (!list || list.number === n) {
    tool.comment(n, '【自動】驗收結果是「部分、只差真機」，但找不到開著的真機驗收清單，這張先不關；請領隊開一張標題以「真機驗收清單」開頭的單，再把上一則驗收留言重貼一次。')
    throw new Error(`找不到開著的${CHECKLIST_TITLE}，#${n} 先不關`)
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const fresh = tool.issue(list.number)
    if (!fresh || fresh.state !== 'open') throw new Error(`真機驗收清單 #${list.number} 已關或讀不到，#${n} 先不關`)
    if (checklistHasOpen(fresh.body, n)) break
    tool.setBody(list.number, withChecklistLine(fresh.body, n, item))
    const after = tool.issue(list.number)
    if (after && checklistHasOpen(after.body, n)) break
    if (attempt === 2) throw new Error(`真機驗收清單 #${list.number} 寫了三次都沒留住 #${n} 那條，#${n} 先不關`)
  }
  tool.comment(n, deviceComment({ checklist: list.number, item }))
  tool.close(n)
  tool.remove(n, [LABEL_VERIFY])
  return true
}

export function runEvent(env, tool, log = console.error) {
  const done = []
  const failed = []
  const attempt = (n, run) => { try { if (run()) done.push(n) } catch (e) { failed.push(n); log(`#${n} 沒處理成：${String(e?.stderr || e?.message || e).trim()}`) } }
  if (env.EVENT === 'pushed') {
    for (const pr of tool.pushedPrs(env.BEFORE, env.AFTER)) {
      const body = mergedComment({ pr: pr.number, sha: pr.merge_commit_sha, milestone: pr.milestone?.title })
      for (const n of issuesFromPr({ title: pr.title, body: pr.body }).filter(n => n !== pr.number)) attempt(n, () => applyPlan(tool, n, planMerged(tool.issue(n)), body))
    }
  } else if (env.EVENT === 'fix-labeled') {
    const n = Number(env.ISSUE_NUMBER)
    attempt(n, () => applyPlan(tool, n, planFixLabeled(tool.issue(n)), ''))
  } else if (env.EVENT === 'closed') {
    const n = Number(env.ISSUE_NUMBER)
    attempt(n, () => applyPlan(tool, n, planClosed(tool.issue(n)), ''))
  } else if (env.EVENT === 'commented') {
    const item = deviceRemainder(env.COMMENT_BODY)
    if (item && !env.COMMENT_AUTHOR_ASSOCIATION) throw new Error('workflow 沒帶 COMMENT_AUTHOR_ASSOCIATION，認不出留言者是不是可信，這則先不處理')
    if (item && isTrusted(env.COMMENT_AUTHOR_ASSOCIATION)) {
      const n = Number(env.ISSUE_NUMBER)
      attempt(n, () => transferDevice(tool, n, item))
    }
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
