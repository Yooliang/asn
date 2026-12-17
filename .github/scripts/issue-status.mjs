import { execFileSync } from 'node:child_process'
import { isMainScript } from '../../build/lib/root.mjs'

export const LABEL_VERIFY = '狀態-等驗收'
export const LABEL_FIX = '狀態-待修'
export const LABEL_WAIT_DEVICE = '等遇到再驗'
export const CLAIM_PREFIX = '領取-'
export const VERIFIER_PREFIX = '驗收-'
export const REMIND_AFTER_MS = 4 * 60 * 60 * 1000
export const REASSIGN_AFTER_MS = 6 * 60 * 60 * 1000
export const QUIET_AFTER_MS = 6 * 60 * 60 * 1000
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

const SIGN_TOKEN = '([^\\s，,：:（(）)【】。]+)'
const SIGN_RES = [
  new RegExp(`^【領取】\\s*${SIGN_TOKEN}`),
  new RegExp(`^【${SIGN_TOKEN}】`),
  new RegExp(`^【[^】]+】\\s*${SIGN_TOKEN}`),
  new RegExp(`^[^（(\\n：:]{0,8}[（(]\\s*${SIGN_TOKEN}`),
  new RegExp(`^接審\\s*[（(][^）)]*[）)]\\s*[：:]\\s*${SIGN_TOKEN}`),
  new RegExp(`^${SIGN_TOKEN}\\s*(?:[（(][^）)\\n]*[）)])?\\s*[：:]`),
  new RegExp(`[。\\s]${SIGN_TOKEN}\\s*[（(]第[一二三四五六七八九十]+路[）)]\\s*$`),
]
const REVIEWER_RE = new RegExp(`(?:^|\\n)[\\s*\\-]*審查者\\s*[：:]\\s*${SIGN_TOKEN}`, 'g')

const signName = (raw, known) => {
  const bare = String(raw ?? '').replace(/^\*+|\*+$/g, '').replace(/第[一二三四五六七八九十]+路$/, '')
  return [bare, bare.replace(/^asn/i, '')].find(name => known.has(name)) ?? null
}

const signHead = body => String(body ?? '').trimStart().replace(/^[#*\-\s]+/, '').replace(/\*\*/g, '').split('\n')[0]

export function claimerOf(body, roster) {
  const known = new Set(roster)
  const raw = signHead(body).match(SIGN_RES[0])?.[1]
  if (!raw) return null
  const bare = raw.replace(/^asn/i, '')
  return signName(raw, known) ?? [...known].filter(name => bare.startsWith(name)).sort((a, b) => b.length - a.length)[0] ?? null
}

export function signersOf(body, roster) {
  const known = new Set(roster)
  const text = String(body ?? '').trimStart()
  if (text.startsWith('【自動】')) return []
  const head = signHead(text)
  const found = new Set()
  const first = SIGN_RES.map(re => signName(head.match(re)?.[1], known)).find(Boolean)
  if (first) found.add(first)
  for (const m of text.replace(/\*\*/g, '').matchAll(REVIEWER_RE)) {
    const who = signName(m[1], known)
    if (who) found.add(who)
  }
  return [...found]
}

const workflowBot = user => user?.login === 'github-actions[bot]'

export function activeNames({ comments = [], labelEvents = [], roster = [], now = Date.now() }) {
  const since = now - QUIET_AFTER_MS
  const recent = when => Date.parse(when ?? '') >= since
  const active = new Set()
  for (const c of comments) {
    if (workflowBot(c?.user) || !recent(c?.created_at)) continue
    for (const who of signersOf(c.body, roster)) active.add(who)
  }
  for (const e of labelEvents) {
    if (e?.event !== 'labeled' || workflowBot(e?.actor) || !recent(e.created_at)) continue
    const name = e.label?.name ?? ''
    if (name.startsWith(CLAIM_PREFIX) && roster.includes(name.slice(CLAIM_PREFIX.length))) active.add(name.slice(CLAIM_PREFIX.length))
  }
  return active
}

export function pendingVerifyOf(openIssues, stateOf = () => null) {
  const pending = new Map()
  for (const issue of openIssues) {
    if (issue.pull_request || issue.state === 'closed') continue
    if (!hasLabel(issue, LABEL_VERIFY) || hasLabel(issue, LABEL_FIX) || hasLabel(issue, LABEL_WAIT_DEVICE)) continue
    const labels = verifierLabels(issue)
    if (!labels.length) continue
    const { assigned, result } = stateOf(issue) ?? {}
    for (const label of labels) {
      const who = label.slice(VERIFIER_PREFIX.length)
      if (assigned?.who === who && result && result.at >= assigned.at) continue
      pending.set(who, new Set([...(pending.get(who) ?? []), issue.number]))
    }
  }
  return pending
}

export const busyFor = (pending, n) => [...pending].filter(([, numbers]) => [...numbers].some(m => m !== n)).map(([who]) => who)

export const parseUnavailable = text => [...new Set(String(text ?? '').split(',').map(name => name.trim()).filter(Boolean))]

export function pickVerifier({ roster, exclude = [], unavailable = [], workload = {}, seed = 0 }) {
  const pool = roster.filter(who => !exclude.includes(who) && !unavailable.includes(who))
  if (!pool.length) return null
  const start = ((seed % roster.length) + roster.length) % roster.length
  const distance = who => (roster.indexOf(who) - start + roster.length) % roster.length
  return pool.sort((a, b) => (workload[a] ?? 0) - (workload[b] ?? 0) || distance(a) - distance(b))[0]
}

const ASSIGN_RE = /^【自動】指定驗收人：([^，\s]+)，/
const REMIND_RE = /^【自動】提醒驗收人：([^，\s]+)，/
const AUTHOR_UNKNOWN_RE = /^【自動】還沒指定驗收人：認不出作者/
const DEVICE_ONLY_RE = /(?:剩：真機|剩真機|只差真機|真機[^\n]{0,12}(?:待|未驗|另計))/
const AUTHOR_LINE_RE = /(?:^|\n)\s*(?:[-*]\s*)?(?:作者|實作者|領取人)[：:]\s*([^\s，,。；;）)]+)/g
const RESULT_WORD_RE = /^(?:通過|部分通過|沒過|未過|不通過|部分|過)(?:$|[\s，,。；;：:（(])/

const escapeRe = text => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function authorsOf(issue, comments = [], roster = [], extra = []) {
  const known = new Set(roster)
  const found = new Set(extra.filter(who => known.has(who)))
  for (const name of labelNames(issue)) if (name.startsWith(CLAIM_PREFIX)) found.add(name.slice(CLAIM_PREFIX.length))
  for (const c of comments) {
    const body = String(c.body ?? '').trimStart()
    const who = claimerOf(body, roster)
    if (who) found.add(who)
    if (ASSIGN_RE.test(body)) {
      const listed = body.match(/作者名單：([^\s。；;]+)/)?.[1]
      if (listed) for (const author of listed.split('、')) if (author) found.add(author)
    }
  }
  for (const m of String(issue?.body ?? '').matchAll(AUTHOR_LINE_RE)) if (known.has(m[1])) found.add(m[1])
  if (known.has(issue?.user?.login)) found.add(issue.user.login)
  return [...found]
}

export function prAuthorsOf(pr, roster = []) {
  const known = new Set(roster)
  const found = new Set()
  for (const m of String(pr?.body ?? '').matchAll(AUTHOR_LINE_RE)) if (known.has(m[1])) found.add(m[1])
  if (known.has(pr?.user?.login)) found.add(pr.user.login)
  return [...found]
}

export function resultIn(body, who) {
  if (!who) return null
  const name = escapeRe(who)
  const identity = new RegExp(`(?:^|\\n)[\\s>#*\\-]*(?:【${name}】|${name}\\s*[：:]|驗收(?:者|人)[：:]\\s*${name}(?:\\s|$|，|。))`)
  if (!identity.test(String(body))) return null
  for (const raw of String(body).split('\n')) {
    let line = raw.trim().replace(/^[>#\-*\s]+/, '').replace(/\*\*/g, '')
    line = line.replace(new RegExp(`^(?:【${name}】|${name}\\s*[：:])\\s*`), '')
    const labelled = line.match(/(?:驗收結果|結果|驗收)\s*[：:]\s*(.+)$/) ?? line.match(/【(?:驗收|結果)】\s*(.+)$/)
    if (labelled && RESULT_WORD_RE.test(labelled[1].trim())) return { deviceOnly: DEVICE_ONLY_RE.test(String(body)) }
  }
  return null
}

const MACHINE_LABELER = 'github-actions[bot]'

export function relabelTimes(labelEvents) {
  const rows = (labelEvents ?? [])
    .filter(e => (e?.event === 'labeled' || e?.event === 'unlabeled') && [LABEL_FIX, LABEL_VERIFY].includes(e?.label?.name))
    .map((e, i) => ({ at: Date.parse(e.created_at ?? ''), i, on: e.event === 'labeled', label: e.label.name, machine: e.actor?.login === MACHINE_LABELER }))
    .sort((a, b) => a.at - b.at || a.i - b.i)
  const times = []
  const has = new Set()
  let sawFix = false
  for (const row of rows) {
    if (row.on) has.add(row.label)
    else has.delete(row.label)
    if (row.label === LABEL_FIX && row.on) sawFix = true
    if (sawFix && has.has(LABEL_VERIFY) && !has.has(LABEL_FIX)) {
      if (!row.machine) times.push(row.at)
      sawFix = false
    }
  }
  return times
}

export function verifyState(comments, labelEvents = []) {
  let assigned = null
  let assignees = []
  let reminded = false
  let result = null
  let mergedAt = 0
  let authorUnknown = false
  let relabeled = null
  const resets = relabelTimes(labelEvents)
  let nextReset = 0
  const applyResets = at => {
    while (nextReset < resets.length && !(resets[nextReset] > at)) {
      relabeled = { at: resets[nextReset], previous: assigned?.who ?? relabeled?.previous ?? null }
      assigned = null; assignees = []; reminded = false; result = null; authorUnknown = false
      nextReset++
    }
  }
  for (const c of comments) {
    const body = String(c.body ?? '').trimStart()
    const at = Date.parse(c.created_at ?? c.createdAt ?? '')
    applyResets(at)
    const assign = body.match(ASSIGN_RE)
    if (assign) { assigned = { who: assign[1], at }; assignees.push(assign[1]); reminded = false; result = null; authorUnknown = false; continue }
    if (assigned && REMIND_RE.test(body)) { reminded = true; continue }
    if (/^【自動】#\d+ 已合進主線/.test(body)) { mergedAt = at; assigned = null; assignees = []; reminded = false; result = null; authorUnknown = false; relabeled = null; continue }
    if (AUTHOR_UNKNOWN_RE.test(body)) { authorUnknown = true; continue }
    const found = assigned ? resultIn(body, assigned.who) : null
    if (found) result = { at, deviceOnly: found.deviceOnly }
  }
  applyResets(Infinity)
  return { assigned, assignees, reminded, result, mergedAt, authorUnknown, relabeled }
}

const RELABEL_NOTICE = `這張由「${LABEL_FIX}」改回「${LABEL_VERIFY}」，視同重新進等驗收，先前的驗收結果不算`

export function planVerify({ issue, comments = [], labelEvents = [], roster = [], workload = {}, now = Date.now(), extraAuthors = [], unavailable = [], quiet = [], busy = [], onNoPick = () => {} }) {
  const once = v => { let got = null; return () => (got ??= typeof v === 'function' ? v() : v) }
  const quietOf = once(quiet)
  const busyOf = once(busy)
  const skip = () => [...new Set([...unavailable, ...quietOf(), ...busyOf()])]
  const noPick = () => { onNoPick({ quiet: quietOf(), busy: busyOf() }); return null }
  if (!issue || issue.pull_request || issue.state !== 'open') return null
  if (!hasLabel(issue, LABEL_VERIFY) || hasLabel(issue, LABEL_FIX)) return null
  if (hasLabel(issue, LABEL_WAIT_DEVICE)) {
    const stale = verifierLabels(issue)
    return stale.length ? { action: 'repair-label', who: null, previous: null, removeLabels: stale, notice: `這張掛了「${LABEL_WAIT_DEVICE}」，只差真機、由真機驗收清單另計，不指定驗收人、不受期限，已拿掉${stale.map(label => `「${label}」`).join('、')}。` } : null
  }
  const { assigned, assignees, reminded, result, authorUnknown, relabeled } = verifyState(comments, labelEvents)
  if (result && assigned && result.at >= assigned.at) return null
  const authors = authorsOf(issue, comments, roster, extraAuthors)
  const labelled = verifierLabels(issue).map(label => label.slice(VERIFIER_PREFIX.length))
  const unknownPlan = () => authorUnknown ? null : { action: 'author-unknown', who: null, previous: assigned?.who ?? null, removeLabels: [] }
  const rejectReason = who => authors.includes(who) ? '是作者，不能驗自己的單'
    : who === '小問' ? '小問只收問題開單，不當驗收人'
    : who === 'Gemini' ? 'Gemini 是跨模型審查，不在本機驗收'
    : !roster.includes(who) ? '不在驗收人名單（沒有領取標籤）' : null
  const rejectNotice = list => `擋下人工驗收標籤：${list.map(who => `「${VERIFIER_PREFIX}${who}」${rejectReason(who)}`).join('、')}，已拿掉。`
  const assignPlan = (who, previous, removeLabels, notice) => ({ action: 'assign', who, previous, removeLabels, authors, ...(notice ? { notice } : {}) })
  const adoptPlan = (who, previous, removeLabels, notice) => ({ action: 'adopt-label', who, previous, removeLabels, authors, ...(notice ? { notice } : {}) })
  const reassign = (notice, keepNotice = notice) => {
    if (!authors.length) return unknownPlan()
    const seed = (issue.number ?? 0) + assignees.length
    const who = pickVerifier({ roster, exclude: [...authors, ...assignees], unavailable: skip(), workload, seed })
      ?? pickVerifier({ roster, exclude: [...authors, assigned.who], unavailable: skip(), workload, seed })
    if (!who && !keepNotice) return noPick()
    if (!who) return keepNotice ? { action: 'repair-label', who: assigned.who, previous: null, removeLabels: labelled.filter(candidate => candidate !== assigned.who).map(candidate => VERIFIER_PREFIX + candidate), ...(labelled.includes(assigned.who) ? { addLabel: false } : {}), notice: keepNotice } : null
    return assignPlan(who, assigned.who, labelled.filter(candidate => candidate !== who).map(candidate => VERIFIER_PREFIX + candidate), notice)
  }
  if (!assigned) {
    if (labelled.length) {
      if (!authors.length) return unknownPlan()
      const eligible = labelled.filter(who => !rejectReason(who))
      const rejected = labelled.filter(who => rejectReason(who))
      if (eligible.length === 1) {
        const notice = labelled.length > 1 ? `${rejected.length ? rejectNotice(rejected) : ''}照人工標籤保留「${VERIFIER_PREFIX}${eligible[0]}」。` : undefined
        return adoptPlan(eligible[0], null, rejected.map(who => VERIFIER_PREFIX + who), notice)
      }
      if (eligible.length > 1) {
        const who = pickVerifier({ roster: eligible, exclude: [], unavailable: skip(), workload, seed: issue.number ?? 0 })
          ?? pickVerifier({ roster: eligible, exclude: [], workload, seed: issue.number ?? 0 })
        const others = labelled.filter(candidate => candidate !== who)
        const notice = `這張同時掛了 ${labelled.map(candidate => `「${VERIFIER_PREFIX}${candidate}」`).join('、')}，照手上單數與輪流保留「${VERIFIER_PREFIX}${who}」，拿掉其餘驗收標籤${rejected.length ? `（${rejected.map(candidate => `「${VERIFIER_PREFIX}${candidate}」${rejectReason(candidate)}`).join('、')}）` : ''}。`
        return adoptPlan(who, null, others.map(candidate => VERIFIER_PREFIX + candidate), notice)
      }
      const who = pickVerifier({ roster, exclude: authors, unavailable: skip(), workload, seed: issue.number ?? 0 })
      if (who) return assignPlan(who, null, labelled.map(candidate => VERIFIER_PREFIX + candidate), rejectNotice(labelled))
      return { action: 'reject-label', who: null, previous: null, removeLabels: labelled.map(candidate => VERIFIER_PREFIX + candidate), notice: `${rejectNotice(labelled)}${roster.some(candidate => !authors.includes(candidate)) ? '名單裡其他非作者目前都不可用，先不指定，下一輪巡檢再試。' : '名單裡也沒有其他非作者可指定。'}` }
    }
    if (!authors.length) return unknownPlan()
    if (relabeled) {
      const original = relabeled.previous
      const blocked = original ? (rejectReason(original) ?? (unavailable.includes(original) ? '目前不在驗收人可用名單' : quietOf().includes(original) ? `${QUIET_AFTER_MS / 3600000} 小時內沒有動靜` : busyOf().includes(original) ? '手上已有一張還沒回結果的驗收單' : null)) : null
      if (original && !blocked) return assignPlan(original, null, [], `${RELABEL_NOTICE}，原驗收人優先。`)
      const who = pickVerifier({ roster, exclude: authors, unavailable: skip(), workload, seed: issue.number ?? 0 })
      return who ? assignPlan(who, null, [], original ? `${RELABEL_NOTICE}；原驗收人 ${original} ${blocked}，照常改挑。` : `${RELABEL_NOTICE}。`) : noPick()
    }
    const who = pickVerifier({ roster, exclude: authors, unavailable: skip(), workload, seed: issue.number ?? 0 })
    return who ? assignPlan(who, null, []) : noPick()
  }
  const age = now - assigned.at
  const extras = labelled.filter(who => who !== assigned.who)
  if (!labelled.includes(assigned.who) && labelled.length === 1) {
    const manual = labelled[0]
    const reason = rejectReason(manual)
    if (reason) {
      const notice = rejectNotice([manual])
      const keepNotice = `${notice}照原指定保留 ${assigned.who}。`
      if (age >= REASSIGN_AFTER_MS && authors.length) return reassign(notice, keepNotice)
      return { action: 'repair-label', who: assigned.who, previous: null, removeLabels: [VERIFIER_PREFIX + manual], notice: keepNotice }
    }
    if (!authors.length) return unknownPlan()
    return adoptPlan(manual, assigned.who, [])
  }
  const gone = unavailable.includes(assigned.who)
  if (age >= REASSIGN_AFTER_MS || gone) {
    const plan = reassign()
    return gone && age < REASSIGN_AFTER_MS && plan?.action === 'assign' ? { ...plan, early: true } : plan
  }
  if (extras.length) {
    const manualExtra = extras.some(who => !assignees.includes(who))
    return { action: 'repair-label', who: assigned.who, previous: null, removeLabels: extras.map(who => VERIFIER_PREFIX + who), ...(labelled.includes(assigned.who) ? { addLabel: false } : {}), ...(manualExtra ? { notice: `這張同時掛了 ${labelled.map(who => `「${VERIFIER_PREFIX}${who}」`).join('、')}，照指定留言保留「${VERIFIER_PREFIX}${assigned.who}」，拿掉其餘驗收標籤；要改派請拿掉「${VERIFIER_PREFIX}${assigned.who}」，只留新驗收人的標籤。` } : {}) }
  }
  if (!labelled.includes(assigned.who)) {
    return { action: 'repair-label', who: assigned.who, previous: null, removeLabels: [] }
  }
  if (age >= REMIND_AFTER_MS && !reminded) return { action: 'remind', who: assigned.who, previous: null, removeLabels: [] }
  return null
}

const authorListText = authors => authors?.length ? `作者名單：${authors.join('、')}。` : ''
const noticeText = notice => notice ? ` ${notice}` : ''

const verifyFormatText = who =>
  `驗收留言固定兩行開頭：第一行「${who}：結果：過／沒過／部分」，第二行「剩：無」或「剩：真機：〈項目〉」，後面寫「看了什麼：…」「跑了什麼：…」「對照單上哪一條：…」；格式缺了機器會留言提醒補`

export const assignComment = ({ who, previous, authors, notice, early }) => (previous
  ? `【自動】指定驗收人：${who}，接替 ${previous}（${early ? `${previous} 目前不在驗收人可用名單，不等滿 6 小時` : '6 小時內沒有驗收結果'}，換下一位）。請在 6 小時內回結果：通過就關單；沒過就改掛「${LABEL_FIX}」並寫哪裡沒過。${verifyFormatText(who)}。只差真機的第二行寫「剩：真機：〈項目〉」，不受這個期限。`
  : `【自動】指定驗收人：${who}，請在 6 小時內回結果：通過就關單；沒過就改掛「${LABEL_FIX}」並寫哪裡沒過。${verifyFormatText(who)}。只差真機的第二行寫「剩：真機：〈項目〉」，不受這個期限。`) + authorListText(authors) + noticeText(notice)

export const adoptComment = ({ who, authors, notice }) =>
  `【自動】指定驗收人：${who}，照單上人工掛的「${VERIFIER_PREFIX}${who}」標籤接手驗收，不推翻人工標籤。請在 6 小時內回結果：通過就關單；沒過就改掛「${LABEL_FIX}」並寫哪裡沒過。${verifyFormatText(who)}。只差真機的第二行寫「剩：真機：〈項目〉」，不受這個期限。` + authorListText(authors) + noticeText(notice)

export const authorUnknownComment = () =>
  `【自動】還沒指定驗收人：認不出作者（沒有「${CLAIM_PREFIX}名字」標籤、【領取】留言，單或關聯 PR 也沒寫作者），怕指定到作者自己，先不指定。請補「${CLAIM_PREFIX}名字」標籤或留言「【領取】名字 開始」，下一輪巡檢就會指定非作者驗收人。`

export const remindComment = ({ who }) =>
  `【自動】提醒驗收人：${who}，這張單指定驗收已滿 4 小時，還沒有結果；滿 6 小時會自動換下一位。驗完請照固定格式留言：通過就關單，沒過就改掛「${LABEL_FIX}」並寫哪裡沒過。${verifyFormatText(who)}。`

export const labelRepairComment = notice => `【自動】驗收標籤修復：${notice}`

export function applyVerify(tool, n, plan, issue) {
  if (!plan) return false
  if (plan.action === 'remind') { tool.comment(n, remindComment(plan)); return true }
  if (plan.action === 'author-unknown') { tool.comment(n, authorUnknownComment()); return true }
  const remove = plan.removeLabels ?? verifierLabels(issue).filter(label => label !== VERIFIER_PREFIX + plan.who)
  if (remove.length) tool.remove(n, remove)
  if (plan.who && plan.addLabel !== false && !hasLabel(issue, VERIFIER_PREFIX + plan.who)) {
    tool.ensureLabel?.(VERIFIER_PREFIX + plan.who)
    tool.add(n, [VERIFIER_PREFIX + plan.who])
  }
  if (plan.action === 'repair-label' || plan.action === 'reject-label') {
    if (plan.notice) tool.comment(n, labelRepairComment(plan.notice))
    return true
  }
  tool.comment(n, plan.action === 'adopt-label' ? adoptComment(plan) : assignComment(plan))
  return true
}

export const mergedComment = ({ pr, sha, milestone }) =>
  `【自動】#${pr} 已合進主線（提交 ${String(sha).slice(0, 8)}${milestone ? `，里程碑 ${milestone}` : ''}），這張單改掛「${LABEL_VERIFY}」。機器會另外指定一位非作者的驗收人，6 小時內回結果：通過就關單；沒過就改掛「${LABEL_FIX}」並寫哪裡沒過，再修的 PR 合進主線後會自動回到「${LABEL_VERIFY}」。驗收留言固定兩行開頭：第一行「結果：過／沒過／部分」（指定驗收人照指定留言署名寫「名字：結果：…」也算），第二行「剩：無」或「剩：真機：〈項目〉」，後面寫「看了什麼：…」「跑了什麼：…」「對照單上哪一條：…」；格式缺了機器會留言提醒補。`

const cleanLine = line => String(line).trim().replace(/^[#>\-\s]+/, '').replace(/\*\*/g, '').trim()
const cleanLines = body => String(body ?? '').split(/\r?\n/).map(cleanLine).filter(Boolean)
const isPlaceholder = text => !text || /^[.…·\s]+$/.test(text) || /^〈[^〉]*〉$/.test(text) || /^<[^>]*>$/.test(text)
const NOT_SIGNATURE = new Set(['自動', '領取', '注意', '提醒', '備註', '說明', '補充', '結論', '驗收', '結果', '更新', '進度', '狀態', '問題', '原因', '方法', '步驟', '驗收人', '驗收者', '作者', '指定驗收人'])
const isSignatureName = name => Boolean(name) && !NOT_SIGNATURE.has(name) && !/^[\d\p{P}]+$/u.test(name)
const stripSignature = line => {
  const bracket = line.match(/^【([^】\s]{1,12})】\s*(?=結果\s*[：:])/)
  if (bracket && isSignatureName(bracket[1])) return line.slice(bracket[0].length)
  const named = line.match(/^([^\s：:【】]{1,12}?)\s*[：:]\s*(?=結果\s*[：:])/)
  if (named && isSignatureName(named[1])) return line.slice(named[0].length)
  return line
}

export function deviceRemainder(body) {
  const lines = cleanLines(body)
  if (!lines.length || lines[0].startsWith('【自動】') || lines[0].startsWith('【領取】')) return null
  if (!/^結果\s*[：:]\s*部分$/.test(stripSignature(lines[0]))) return null
  const item = (lines[1] ?? '').match(/^剩\s*[：:]\s*真機\s*[：:]\s*(.+)$/)?.[1]?.trim()
  return item && !isPlaceholder(item) ? item : null
}

export const CHECKLIST_TITLE = '真機驗收清單'
export const isChecklist = issue => String(issue?.title ?? '').startsWith(CHECKLIST_TITLE)
export const checklistLine = (n, item) => `- [ ] #${n} ${item}`
const checklistEntries = body => String(body ?? '').split(/\r?\n/).flatMap(line => {
  const found = line.match(/^[-*]\s+\[([ xX])\]\s+#(\d+)(?:\s+(.*\S)\s*|\s*[（(](.*)[）)]\s*|\s*)$/)
  return found ? [{ checked: found[1] !== ' ', number: Number(found[2]), item: (found[3] ?? found[4] ?? '').trim() }] : []
})
const sameChecklistItem = (entry, n, item) => entry.number === n
  && (entry.item === item || (entry.item.startsWith(item) && /[\s（(，、：:]/.test(entry.item[item.length] ?? '')))
export const checklistHas = (body, n) => checklistEntries(body).some(entry => entry.number === n)
export const checklistHasOpen = (body, n, item) => checklistEntries(body)
  .some(entry => !entry.checked && (item === undefined ? entry.number === n : sameChecklistItem(entry, n, item)))
export const checklistRecorded = (body, n, item, noticed = false) => checklistEntries(body)
  .some(entry => sameChecklistItem(entry, n, item) && (!entry.checked || noticed))
export const withChecklistLine = (body, n, item) =>
  checklistHasOpen(body, n, item) ? String(body ?? '') : `${String(body ?? '').replace(/\s*$/, '')}\n${checklistLine(n, item)}\n`
export const deviceComment = ({ checklist, item }) =>
  `【自動】程式面已驗過、只差真機的「${item}」已記到真機驗收清單 #${checklist}，這張單先關；真機驗完在清單上勾掉，沒過就開新單寫清楚哪裡不對。`
export const deviceMissingComment = () =>
  '【自動】驗收結果是「部分、只差真機」，但找不到開著的真機驗收清單，這張先不關；請領隊開一張標題以「真機驗收清單」開頭的單，開好後每小時巡檢會自動補轉關單，不用重貼驗收留言。'

const DEVICE_NOTICED_RE = /^【自動】程式面已驗過、只差真機的「(.*)」已記到真機驗收清單 #\d+/
const DEVICE_MISSING_RE = /^【自動】驗收結果是「部分、只差真機」，但找不到開著的真機驗收清單/
const PENDING_AUTO_ALLOW = [
  ASSIGN_RE,
  REMIND_RE,
  AUTHOR_UNKNOWN_RE,
  /^【自動】驗收標籤修復：/,
  /^【自動】這則驗收留言格式還缺：/,
  DEVICE_NOTICED_RE,
  DEVICE_MISSING_RE,
]

export function pendingDeviceRemainder(comments, labelEvents = []) {
  let noticedItem = null
  let missingNoticed = false
  const lastRelabel = Math.max(-Infinity, ...relabelTimes(labelEvents))
  for (let i = comments.length - 1; i >= 0; i--) {
    const body = String(comments[i].body ?? '').trimStart()
    if (!body) continue
    if (lastRelabel > -Infinity && !(Date.parse(comments[i].created_at ?? comments[i].createdAt ?? '') >= lastRelabel)) return null
    if (/^【自動】#\d+ 已合進主線/.test(body)) return null
    const item = deviceRemainder(body)
    if (item) return { item, noticed: noticedItem === item, missingNoticed }
    if (!PENDING_AUTO_ALLOW.some(re => re.test(body))) return null
    if (noticedItem === null) noticedItem = body.match(DEVICE_NOTICED_RE)?.[1] ?? null
    if (DEVICE_MISSING_RE.test(body)) missingNoticed = true
  }
  return null
}

const BASIS = [
  ['看了什麼', /^看了什麼\s*[:：]\s*(.*)$/],
  ['跑了什麼', /^跑了什麼\s*[:：]\s*(.*)$/],
  ['對照單上哪一條', /^(?:對照單上哪一條|對照哪一條|對照單號|對照)\s*[:：]\s*(.*)$/],
]

const VERIFY_START_RE = /^(?:結果\s*(?:[：:]|是\s*(?:過|沒過|部分|通過))|驗收結果\s*[：:]|驗收\s*[：:]|驗過了?(?=$|[\s，,。；;：:（(！!])|(?:通過|部分通過|沒過|未過|不通過|部分|過)了?(?=$|[\s，,。；;：:（(！!]))/

export function verifyCommentCheck(body) {
  const lines = cleanLines(body)
  const first = lines[0] ?? ''
  const firstResult = stripSignature(first)
  const looksVerify = VERIFY_START_RE.test(firstResult)
    || lines.some(line => /^結果\s*[:：]/.test(stripSignature(line)))
    || /^[^：:\s]{1,12}[：:]\s*結果\s*[：:]\s*(?:過|沒過|部分)\s*$/.test(first)
    || lines.some(line => BASIS.some(([, re]) => re.test(line)))
  if (!looksVerify || first.startsWith('【自動】') || first.startsWith('【領取】')) return { isVerify: false, missing: [] }
  const missing = []
  const result = (firstResult.match(/^結果\s*[:：]\s*(過|沒過|部分)\s*$/) ?? [])[1]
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
  `【自動】這則驗收留言格式還缺：${missingParts.join('、')}。請補一則完整的（舊的不用改）：\n結果：過／沒過／部分（指定驗收人可在前面署名，寫「名字：結果：…」）\n剩：無（只剩真機時寫「剩：真機：〈項目〉」）\n看了什麼：…\n跑了什麼：…\n對照單上哪一條：…`

export const isPack = pr => /^合併包/.test(String(pr?.title ?? ''))
export const packMembers = pr => [...String(pr?.body ?? '').matchAll(/^- #(\d+)[（(]/gm)].map(m => Number(m[1]))

const missing = e => /HTTP 404|Not Found/i.test(`${e?.stderr ?? ''}${e?.message ?? ''}`)

const MERGED_PAGES = 30

export const runGh = (args, input, bin = 'gh') => execFileSync(bin, args, { encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024 })

export const TRUSTED_BOTS = ['github-actions[bot]', 'asn-console-yooliang[bot]']
const WRITE_PERMISSIONS = new Set(['admin', 'maintain', 'write'])

export function commentAuthors(repo, run) {
  const known = new Map()
  const canWrite = login => {
    if (!known.has(login)) {
      let permission = 'none'
      try { permission = JSON.parse(run(['api', `repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`])).permission } catch (e) { if (!missing(e)) throw e }
      known.set(login, WRITE_PERMISSIONS.has(permission))
    }
    return known.get(login)
  }
  return user => {
    if (user?.type === 'Bot') return TRUSTED_BOTS.includes(user.login)
    return Boolean(user?.login) && canWrite(user.login)
  }
}

export function ghTool(repo, run = runGh) {
  const ensured = new Set()
  const trustedAuthor = commentAuthors(repo, run)
  return {
    ensureLabel: name => {
      if (ensured.has(name)) return
      try { run(['api', `repos/${repo}/labels/${encodeURIComponent(name)}`]) } catch (e) {
        if (!missing(e)) throw e
        const who = name.startsWith(VERIFIER_PREFIX) ? name.slice(VERIFIER_PREFIX.length) : name
        try { run(['api', '-X', 'POST', `repos/${repo}/labels`, '-f', `name=${name}`, '-f', 'color=1D76DB', '-f', `description=${who} 被指定驗收中`]) } catch (createError) {
          if (!/HTTP 422|already exists/i.test(`${createError?.stderr ?? ''}${createError?.message ?? ''}`)) throw createError
        }
      }
      ensured.add(name)
    },
    issue: n => { try { return JSON.parse(run(['api', `repos/${repo}/issues/${n}`])) } catch (e) { if (missing(e)) return null; throw e } },
    add: (n, names) => { for (const name of names) run(['api', '-X', 'POST', `repos/${repo}/issues/${n}/labels`, '-f', `labels[]=${name}`]) },
    remove: (n, names) => { for (const name of names) { try { run(['api', '-X', 'DELETE', `repos/${repo}/issues/${n}/labels/${encodeURIComponent(name)}`]) } catch (e) { if (!missing(e)) throw e } } },
    comment: (n, body) => run(['issue', 'comment', String(n), '--repo', repo, '--body', body]),
    checklist: () => {
      const q = encodeURIComponent(`repo:${repo} is:issue is:open in:title ${CHECKLIST_TITLE}`)
      const rows = JSON.parse(run(['api', `search/issues?q=${q}&sort=created&order=desc&per_page=20`])).items ?? []
      return rows.find(r => isChecklist(r) && !r.pull_request && trustedAuthor(r.user)) ?? null
    },
    trusted: trustedAuthor,
    setBody: (n, body) => run(['api', '-X', 'PATCH', `repos/${repo}/issues/${n}`, '--input', '-'], JSON.stringify({ body })),
    close: n => run(['api', '-X', 'PATCH', `repos/${repo}/issues/${n}`, '--input', '-'], JSON.stringify({ state: 'closed', state_reason: 'completed' })),
    comments: n => {
      const out = []
      for (let page = 1; page <= 10; page++) {
        const rows = JSON.parse(run(['api', `repos/${repo}/issues/${n}/comments?per_page=100&page=${page}`]))
        out.push(...rows)
        if (rows.length < 100) return out.filter(c => trustedAuthor(c.user))
      }
      throw new Error(`#${n} 的留言翻滿 10 頁還沒讀完，不能確定驗收指定到哪一步`)
    },
    labelEvents: n => {
      const out = []
      for (let page = 1; page <= 10; page++) {
        const rows = JSON.parse(run(['api', `repos/${repo}/issues/${n}/events?per_page=100&page=${page}`]))
        out.push(...rows.filter(e => e.event === 'labeled' || e.event === 'unlabeled'))
        if (rows.length < 100) return out
      }
      throw new Error(`#${n} 的標籤紀錄翻滿 10 頁還沒讀完，不能確定是不是從待修改回等驗收`)
    },
    recentComments: since => {
      const out = []
      for (let page = 1; page <= 20; page++) {
        const rows = JSON.parse(run(['api', `repos/${repo}/issues/comments?since=${since}&per_page=100&page=${page}`]))
        out.push(...rows)
        if (rows.length < 100) return out.filter(c => trustedAuthor(c.user))
      }
      throw new Error(`${since} 之後的留言翻滿 20 頁還沒讀完，不能確定誰最近有動靜`)
    },
    recentLabelEvents: since => {
      const out = []
      for (let page = 1; page <= 20; page++) {
        const rows = JSON.parse(run(['api', `repos/${repo}/issues/events?per_page=100&page=${page}`]))
        const from = Date.parse(since)
        out.push(...rows.filter(e => e.event === 'labeled' && Date.parse(e.created_at) >= from))
        if (rows.length < 100 || rows.some(e => Date.parse(e.created_at) < from)) return out
      }
      throw new Error(`${since} 之後的標籤紀錄翻滿 20 頁還沒讀完，不能確定誰最近有動靜`)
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

export function transferDevice(tool, n, item, { noticed = false, missingNoticed = false, recheckPending = false } = {}) {
  const issue = tool.issue(n)
  if (!issue || issue.pull_request || issue.state !== 'open' || isChecklist(issue)) return false
  if (!hasLabel(issue, LABEL_VERIFY) || hasLabel(issue, LABEL_FIX)) return false
  const list = tool.checklist()
  const stillPending = () => {
    if (!recheckPending) return true
    const fresh = tool.issue(n)
    if (!fresh || fresh.pull_request || fresh.state !== 'open' || isChecklist(fresh)) return false
    if (!hasLabel(fresh, LABEL_VERIFY) || hasLabel(fresh, LABEL_FIX) || hasLabel(fresh, LABEL_WAIT_DEVICE)) return false
    const pending = pendingDeviceRemainder(tool.comments(n), tool.labelEvents(n))
    if (!pending || pending.item !== item) return false
    noticed = pending.noticed
    missingNoticed = pending.missingNoticed
    return true
  }
  if (!stillPending()) return false
  if (!list || list.number === n) {
    if (!missingNoticed) tool.comment(n, deviceMissingComment())
    throw new Error(`找不到開著的${CHECKLIST_TITLE}，#${n} 先不關`)
  }
  const recorded = body => checklistRecorded(body, n, item, noticed)
  for (let attempt = 0; attempt < 3; attempt++) {
    const fresh = tool.issue(list.number)
    if (!fresh || fresh.state !== 'open') throw new Error(`真機驗收清單 #${list.number} 已關或讀不到，#${n} 先不關`)
    if (recorded(fresh.body)) break
    tool.setBody(list.number, withChecklistLine(fresh.body, n, item))
    const after = tool.issue(list.number)
    if (after && recorded(after.body)) break
    if (attempt === 2) throw new Error(`真機驗收清單 #${list.number} 寫了三次都沒留住 #${n} 那條，#${n} 先不關`)
  }
  if (!stillPending()) return false
  if (!noticed) tool.comment(n, deviceComment({ checklist: list.number, item }))
  tool.close(n)
  tool.remove(n, [LABEL_VERIFY])
  return true
}

export function runEvent(env, tool, log = console.error, now = Date.now()) {
  const done = []
  const failed = []
  const attempt = (n, run) => { try { if (run()) done.push(n) } catch (e) { failed.push(n); log(`#${n} 沒處理成：${String(e?.stderr || e?.message || e).trim()}`) } }
  const unavailable = parseUnavailable(env.ASN_VERIFY_UNAVAILABLE)
  let context = null
  const verifyContext = () => {
    if (!context) {
      const openIssues = tool.openIssues()
      context = { roster: rosterFromLabels(tool.labelNames()), workload: workloadOf(openIssues), openIssues }
    }
    return context
  }
  let quietList = null
  const quietNow = roster => {
    if (!quietList) {
      const since = new Date(now - QUIET_AFTER_MS).toISOString()
      const active = activeNames({ comments: tool.recentComments(since), labelEvents: tool.recentLabelEvents(since), roster, now })
      quietList = roster.filter(who => !active.has(who))
    }
    return quietList
  }
  let pending = null
  const moves = []
  const pendingNow = () => {
    if (!pending) {
      pending = pendingVerifyOf(verifyContext().openIssues, issue => verifyState(tool.comments(issue.number), tool.labelEvents(issue.number)))
      for (const move of moves) move(pending)
    }
    return pending
  }
  const movePending = move => pending ? move(pending) : moves.push(move)
  const verifyOne = (n, issue, pr = null, comments = null, labelEvents = null) => {
    const { roster, workload } = verifyContext()
    const onNoPick = ({ quiet, busy }) => log(`#${n} 這輪沒指定驗收人：名單上可挑的人${quiet.length ? `，${quiet.join('、')} ${QUIET_AFTER_MS / 3600000} 小時內沒有動靜` : ''}${busy.length ? `，${busy.join('、')} 手上已有還沒回結果的驗收單` : ''}${unavailable.length ? `，${unavailable.join('、')} 不在可用名單` : ''}，下一輪巡檢再試`)
    const plan = planVerify({ issue: { ...issue, number: n }, comments: comments ?? tool.comments(n), labelEvents: labelEvents ?? tool.labelEvents(n), roster, workload, now, extraAuthors: pr ? prAuthorsOf(pr, roster) : [], unavailable, quiet: () => quietNow(roster), busy: () => busyFor(pendingNow(), n), onNoPick })
    const before = verifierLabels(issue)
    const done = applyVerify(tool, n, plan, issue)
    if (done && plan?.who && plan.addLabel !== false && !before.includes(VERIFIER_PREFIX + plan.who)) workload[plan.who] = (workload[plan.who] ?? 0) + 1
    if (done) for (const name of plan?.removeLabels ?? []) {
      const who = name.slice(VERIFIER_PREFIX.length)
      if (before.includes(name) && workload[who] > 0) workload[who] -= 1
      movePending(map => map.get(who)?.delete(n))
    }
    if (done && plan?.who && plan.addLabel !== false) movePending(map => map.set(plan.who, new Set([...(map.get(plan.who) ?? []), n])))
    return done
  }
  if (env.EVENT === 'pushed') {
    for (const pr of tool.pushedPrs(env.BEFORE, env.AFTER)) {
      const body = mergedComment({ pr: pr.number, sha: pr.merge_commit_sha, milestone: pr.milestone?.title })
      for (const n of issuesFromPr({ title: pr.title, body: pr.body }).filter(n => n !== pr.number)) attempt(n, () => {
        const issue = tool.issue(n)
        const merged = applyPlan(tool, n, planMerged(issue), body)
        if (!issue || issue.pull_request || issue.state !== 'open') return merged
        const labelled = merged ? { ...issue, labels: [...labelNames(issue).filter(label => label !== LABEL_FIX), LABEL_VERIFY] } : issue
        return verifyOne(n, labelled, pr) || merged
      })
    }
  } else if (env.EVENT === 'verify-labeled') {
    const n = Number(env.ISSUE_NUMBER)
    attempt(n, () => verifyOne(n, tool.issue(n)))
  } else if (env.EVENT === 'verify-patrol') {
    const { openIssues } = verifyContext()
    const seen = new Set()
    for (const issue of openIssues.filter(i => hasLabel(i, LABEL_VERIFY) && !hasLabel(i, LABEL_FIX))) {
      if (seen.has(issue.number)) continue
      seen.add(issue.number)
      attempt(issue.number, () => {
        const comments = tool.comments(issue.number)
        const labelEvents = tool.labelEvents(issue.number)
        const pending = isChecklist(issue) || hasLabel(issue, LABEL_WAIT_DEVICE) ? null : pendingDeviceRemainder(comments, labelEvents)
        if (pending) return transferDevice(tool, issue.number, pending.item, { noticed: pending.noticed, missingNoticed: pending.missingNoticed, recheckPending: true })
        return verifyOne(issue.number, issue, null, comments, labelEvents)
      })
    }
  } else if (env.EVENT === 'fix-labeled') {
    const n = Number(env.ISSUE_NUMBER)
    attempt(n, () => applyPlan(tool, n, planFixLabeled(tool.issue(n)), ''))
  } else if (env.EVENT === 'closed') {
    const n = Number(env.ISSUE_NUMBER)
    attempt(n, () => applyPlan(tool, n, planClosed(tool.issue(n)), ''))
  } else if (env.EVENT === 'commented') {
    const item = deviceRemainder(env.COMMENT_BODY)
    if (item && !env.COMMENT_AUTHOR) throw new Error('workflow 沒帶 COMMENT_AUTHOR，認不出留言者是不是可信，這則先不處理')
    if (item) {
      const n = Number(env.ISSUE_NUMBER)
      attempt(n, () => tool.trusted({ login: env.COMMENT_AUTHOR, type: env.COMMENT_AUTHOR_TYPE }) && transferDevice(tool, n, item))
    }
  } else if (env.EVENT === 'comment') {
    const n = Number(env.ISSUE_NUMBER)
    const labels = JSON.parse(env.ISSUE_LABELS || '[]')
    const check = verifyCommentCheck(env.COMMENT_BODY)
    if (env.ISSUE_IS_PR !== 'true' && labels.includes(LABEL_VERIFY) && check.isVerify && check.missing.length && !env.COMMENT_AUTHOR) throw new Error('workflow 沒帶 COMMENT_AUTHOR，認不出留言者是不是可信，這則先不處理')
    attempt(n, () => {
      if (env.ISSUE_IS_PR === 'true' || !labels.includes(LABEL_VERIFY)) return false
      if (!check.isVerify || !check.missing.length) return false
      if (!tool.trusted({ login: env.COMMENT_AUTHOR, type: env.COMMENT_AUTHOR_TYPE })) return false
      const issue = tool.issue(n)
      if (!issue || issue.pull_request || issue.state !== 'open' || !hasLabel(issue, LABEL_VERIFY) || hasLabel(issue, LABEL_FIX)) return false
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
