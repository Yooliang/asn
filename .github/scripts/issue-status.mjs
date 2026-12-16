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
  `【自動】#${pr} 已合進主線（提交 ${String(sha).slice(0, 8)}${milestone ? `，里程碑 ${milestone}` : ''}），這張單改掛「${LABEL_VERIFY}」。請有空的人領來驗：通過就關單；沒過就改掛「${LABEL_FIX}」並寫哪裡沒過，再修的 PR 合進主線後會自動回到「${LABEL_VERIFY}」。驗收留言固定兩行開頭：第一行「結果：過／沒過／部分」，第二行「剩：無」或「剩：真機：〈項目〉」，後面寫「看了什麼：…」「跑了什麼：…」「對照單上哪一條：…」；格式缺了機器會留言提醒補。`

const cleanLine = line => String(line).trim().replace(/^[#>\-\s]+/, '').replace(/\*\*/g, '').trim()
const isPlaceholder = text => !text || /^[.…·\s]+$/.test(text) || /^〈[^〉]*〉$/.test(text) || /^<[^>]*>$/.test(text)

const BASIS = [
  ['看了什麼', /^看了什麼\s*[:：]\s*(.*)$/],
  ['跑了什麼', /^跑了什麼\s*[:：]\s*(.*)$/],
  ['對照單上哪一條', /^(?:對照單上哪一條|對照哪一條|對照單號|對照)\s*[:：]\s*(.*)$/],
]

export function verifyCommentCheck(body) {
  const lines = String(body ?? '').split(/\r?\n/).map(cleanLine).filter(Boolean)
  const first = lines[0] ?? ''
  const looksVerify = /^(結果|驗收結果|驗收|驗過|通過|沒過|不通過|部分通過|部分)/.test(first)
    || lines.some(line => /^結果\s*[:：]/.test(line))
    || lines.some(line => BASIS.some(([, re]) => re.test(line)))
  if (!looksVerify || first.startsWith('【自動】') || first.startsWith('【領取】')) return { isVerify: false, missing: [] }
  const missing = []
  const result = (first.match(/^結果\s*[:：]\s*(過|沒過|部分)\s*$/) ?? [])[1]
  if (!result) missing.push('第一行「結果：過／沒過／部分」')
  const rest = (lines[1] ?? '').match(/^剩\s*[:：]\s*(無|真機\s*[:：]\s*(.+))$/)
  const restKind = rest ? (rest[1] === '無' ? '無' : '真機') : null
  if (!rest || (restKind === '真機' && isPlaceholder(rest[2].trim()))) missing.push('第二行「剩：無」或「剩：真機：〈項目〉」')
  else if (result === '過' && restKind !== '無') missing.push('「結果：過」時第二行要「剩：無」')
  else if (result === '部分' && restKind !== '真機') missing.push('「結果：部分」時第二行要「剩：真機：〈項目〉」')
  for (const [name, re] of BASIS) {
    const at = lines.findIndex(line => re.test(line))
    const inline = at >= 0 ? (lines[at].match(re) ?? [])[1]?.trim() : ''
    const next = at >= 0 ? (lines[at + 1] ?? '') : ''
    const filled = at >= 0 && (!isPlaceholder(inline) || (next && !BASIS.some(([, other]) => other.test(next)) && !isPlaceholder(next)))
    if (!filled) missing.push(`依據「${name}：…」`)
  }
  return { isVerify: true, result: result ?? null, missing }
}

export const verifyReminder = missingParts =>
  `【自動】這則驗收留言格式還缺：${missingParts.join('、')}。請補一則完整的（舊的不用改）：\n結果：過／沒過／部分\n剩：無（只剩真機時寫「剩：真機：〈項目〉」）\n看了什麼：…\n跑了什麼：…\n對照單上哪一條：…`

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
  } else if (env.EVENT === 'comment') {
    const n = Number(env.ISSUE_NUMBER)
    attempt(n, () => {
      if (env.ISSUE_IS_PR === 'true' || env.COMMENT_AUTHOR_TYPE === 'Bot') return false
      const labels = JSON.parse(env.ISSUE_LABELS || '[]')
      if (!labels.includes(LABEL_VERIFY)) return false
      const check = verifyCommentCheck(env.COMMENT_BODY)
      if (!check.isVerify || !check.missing.length) return false
      tool.comment(n, verifyReminder(check.missing))
      return true
    })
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
