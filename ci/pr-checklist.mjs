import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { isMainScript } from '../build/lib/root.mjs'
import { COMMENT_BASELINE_GIT, commentCountOf, readCommentBaseline } from './comment-lines.mjs'
import { existsAt, showAt } from '../app/test/helpers/pr-base.mjs'

export const ITEMS = [
  { id: 'both', key: '手機和電腦一起改了嗎', label: '手機和電腦一起改了嗎' },
  { id: 'real', key: '測試用的是真資料或真路徑嗎', label: '測試用的是真資料或真路徑嗎' },
  { id: 'regress', key: '舊程式會紅」的回歸測試嗎', label: '有「舊程式會紅」的回歸測試嗎' },
  { id: 'reuse', key: '新增的共用東西嗎', label: '新增的共用東西嗎', allowNone: true, emptyWhy: '沒有填（沒有新增就寫「無」，有就逐項列出並寫為什麼不用現成的；或還是範本的「…」）' },
  { id: 'less', key: '這張少做了什麼', label: '這張少做了什麼', allowNone: true, listed: true, emptyWhy: '沒有填（沒有少做就只寫「無」，有就逐行寫、每一行帶追蹤單號；或還是範本的「…」）' },
]
export const STALE_ITEM = {
  id: 'stale',
  key: '改到的檔有舊註釋',
  label: '改到的檔有舊註釋要核查嗎',
  emptyWhy: '沒有寫說明（逐條核查了哪幾個檔、刪了幾行、哪些資訊搬到 PR 說明或議題；或還是範本的「…」）',
}
export const EXEMPT_LABEL = '免檢查表'
export const RECUR_LABEL = '復發'
export const ONE_SIDED_KEY = '只改一邊'
export const NOT_RECUR_KEY = '不是復發'
export const SEARCH_KEY = '先搜再寫'
const keyLine = key => new RegExp(`^[\\s>*_-]*${key}[\\s*_]*[：:](.*)$`)
const SEARCH_LINE = keyLine(SEARCH_KEY)
const DECLARE_LINES = [SEARCH_KEY, ONE_SIDED_KEY, NOT_RECUR_KEY].map(keyLine)
const TICKET = /#\d+/
const DEFERRED = /留給(?:下一張|下張|後續)|(?:另開|留到)下一張|下一張(?:再|做|小 ?PR)|(?:之後|以後)再(?:補|做|處理|說|接|排)|下[個一]階段|先不做|搬不搬|未實作|還沒做[：:]/
const QUOTED = /`[^`]*`|「[^」]*」/g
const LIST_OR_INDENT = /^(?:\s+|[-*+]\s|\d+[.、)])/
const MIN_DESC = 6
const BOX = /^\s*[-*]\s*\[[ xX]\]/
const CHECKED = /^\s*[-*]\s*\[[xX]\]/

export const stripComments = body => String(body ?? '').replace(/<!--[\s\S]*?-->/g, '')

export function descOk(desc) {
  const t = String(desc ?? '').trim()
  if (!t || t.startsWith('…') || t.startsWith('...')) return false
  const core = t.replace(/[\s…。，、；：:;,.()（）「」『』\-—*_`~!?！？]/g, '')
  return core.length >= MIN_DESC
}

export const isNone = desc => /^[\s（(「『"']*無[\s）)」』"'。.]*$/.test(String(desc ?? ''))

export function parseChecklist(body, items = ITEMS) {
  const lines = stripComments(body).split(/\r?\n/)
  return items.map(it => {
    const i = lines.findIndex(l => BOX.test(l) && l.includes(it.key))
    if (i < 0) return { id: it.id, label: it.label, found: false, checked: false, desc: '', entries: [], ok: false, why: '說明裡找不到這一項（不要刪掉範本的必填檢查）' }
    const checked = CHECKED.test(lines[i])
    const after = lines[i].slice(lines[i].indexOf(it.key) + it.key.length)
    const m = /[：:]/.exec(after)
    const first = m ? after.slice(m.index + 1) : ''
    const rest = []
    for (let j = i + 1; j < lines.length; j++) {
      if (BOX.test(lines[j]) || /^#{1,6}\s/.test(lines[j])) break
      if (SEARCH_LINE.test(lines[j])) break
      if (it.listed && DECLARE_LINES.some(re => re.test(lines[j]))) break
      if (it.listed && [first, ...rest].some(l => l.trim()) && !lines[j - 1].trim() && lines[j].trim() && !LIST_OR_INDENT.test(lines[j])) break
      rest.push(lines[j])
    }
    const entries = [first, ...rest].map(l => l.replace(/\*+/g, '').trim()).filter(Boolean)
    const desc = [first, ...rest].join(' ').replace(/\*+/g, '').trim()
    const written = descOk(desc) || (it.allowNone === true && isNone(desc))
    const ok = checked && written
    const why = !checked ? '沒有勾' : !written ? (it.emptyWhy ?? '沒有寫說明（或還是範本的「…」）') : ''
    return { id: it.id, label: it.label, found: true, checked, desc, entries, ok, why }
  })
}

export const TRACKED_HOW = '怎麼辦：沒有少做就只寫「無」（後面不加話）；有少做就逐行寫，每一行都帶追蹤單號（例：「手機版還沒接（#123）」），單還沒開的先開。'

export function trackedCheck(items = []) {
  const less = items.find(i => i.id === 'less')
  if (!less?.ok || isNone(less.desc)) return { required: false, ok: true, why: '' }
  const bare = less.entries.filter(l => !TICKET.test(l))
  if (!bare.length) return { required: true, ok: true, why: '' }
  return { required: true, ok: false, why: `「這張少做了什麼」有 ${bare.length} 行沒帶單號：「${bare[0].slice(0, 60)}」。${TRACKED_HOW}` }
}

export const DEFERRED_HOW = '怎麼辦：把追蹤單開好、單號寫在同一行；只是在引用這種說法的話，用「」或反引號框起來。'

export const deferredLines = body => stripComments(body).split(/\r?\n/).map(l => l.trim())
  .filter(l => DEFERRED.test(l.replace(QUOTED, '')) && !TICKET.test(l))

const NONE_HEAD = new RegExp('^[\\s（(「『"\'`*_]*(?:無|沒有)(?:$|[\\s。，、；：,;:.!！?？（）()「」『』】\\]"\'`*_—-]|新)')
export const declaresNone = desc => NONE_HEAD.test(String(desc ?? ''))

export const SEARCH_FIRST_HOW = '「新增的共用東西」說明列了新東西，但沒有「先搜再寫：」那一行（或還是範本的「…」、太短）。怎麼辦：另起一行寫「先搜再寫：搜過哪些關鍵字、找到哪些現成的、為什麼不能用」（寫在註解外面）；真的沒有新增，就把說明改成「無」。'

export function searchFirstCheck(items = [], body = '') {
  const reuse = items.find(i => i.id === 'reuse')
  if (!reuse?.ok || declaresNone(reuse.desc)) return { required: false, ok: true, reason: '', why: '' }
  const d = declared(body, SEARCH_KEY)
  return d.ok ? { required: true, ok: true, reason: d.reason, why: '' } : { required: true, ok: false, reason: d.reason, why: SEARCH_FIRST_HOW }
}

export const isDocOrCi = f => /\.md$/i.test(f) || f.startsWith('docs/') || f.startsWith('.github/')

export function exemption({ title = '', headRef = '', labels = [], files = [] } = {}) {
  if (/^tmp:/i.test(title.trim())) return { exempt: true, why: '臨時 CI 載具 PR（標題 tmp:）' }
  if (headRef.startsWith('release/')) return { exempt: true, why: 'release 分支' }
  if (labels.includes(EXEMPT_LABEL)) {
    const bad = files.filter(f => !isDocOrCi(f))
    if (files.length === 0) return { exempt: false, abuse: '貼了「免檢查表」標籤但看不到改了哪些檔案', why: '' }
    if (bad.length) return { exempt: false, abuse: `貼了「免檢查表」標籤，但改了文件與 CI 設定以外的檔案：${bad.slice(0, 5).join('、')}${bad.length > 5 ? ` 等 ${bad.length} 個` : ''}`, why: '' }
    return { exempt: true, why: '免檢查表標籤（改的檔案只有文件與 CI 設定）' }
  }
  return { exempt: false, why: '' }
}

export function declared(body, key) {
  let first = null
  for (const l of stripComments(body).split(/\r?\n/)) {
    const m = keyLine(key).exec(l)
    if (!m) continue
    const reason = m[1].replace(/\*+/g, '').trim()
    if (descOk(reason)) return { found: true, ok: true, reason }
    first ??= { found: true, ok: false, reason }
  }
  return first ?? { found: false, ok: false, reason: '' }
}

const UI_DIR = 'app/ui/'
export const MOBILE_UI = ['pages/m/m.html', 'themes/base/mobile.css']
export const DESKTOP_UI = ['pages/list/list.html', 'pages/panel/panel.html', 'pages/chat/chat.html', 'pages/login/login.html', 'pages/onboard/onboard.html']
const SIDE_NAME = { mobile: '手機', desktop: '電腦' }
export const ONE_SIDED_SCOPE = '這項只看頁面與樣式檔；腳本檔與共用的畫面模組（ui/lib、ui/parts、style.css）不在檢查範圍，要靠審查的人看。'

export function uiSide(f) {
  const p = String(f ?? '')
  if (!p.startsWith(UI_DIR)) return ''
  const rel = p.slice(UI_DIR.length)
  return MOBILE_UI.includes(rel) ? 'mobile' : DESKTOP_UI.includes(rel) ? 'desktop' : ''
}

export function oneSided(files = []) {
  const mobile = files.filter(f => uiSide(f) === 'mobile')
  const desktop = files.filter(f => uiSide(f) === 'desktop')
  if (mobile.length && !desktop.length) return { side: 'mobile', files: mobile }
  if (desktop.length && !mobile.length) return { side: 'desktop', files: desktop }
  return { side: '', files: [] }
}

export function oneSidedCheck({ files = [], body = '' } = {}) {
  const os = oneSided(files)
  if (!os.side) return { required: false, ok: true, side: '', files: [], reason: '', why: '' }
  const here = SIDE_NAME[os.side]
  const other = SIDE_NAME[os.side === 'mobile' ? 'desktop' : 'mobile']
  const seen = `只動到${here}的頁面與樣式檔（${os.files.join('、')}），${other}的頁面與樣式檔完全沒動`
  const d = declared(body, ONE_SIDED_KEY)
  if (d.ok) return { required: true, ok: true, ...os, reason: d.reason, why: `${seen}；PR 說明寫的原因：${d.reason.replace(/[。.]+$/, '')}。${ONE_SIDED_SCOPE}` }
  const how = `怎麼辦：補上${other}那一邊；或在 PR 說明另外加一行「${ONE_SIDED_KEY}：是哪個平台本來就沒有這個功能」（${other}那一邊其實改在腳本檔或共用的檔，也寫在這一行）。`
  const why = d.found
    ? `這張 PR ${seen}。PR 說明裡「${ONE_SIDED_KEY}：」後面的原因沒寫清楚（太短，或還是範本的「…」）。${how}${ONE_SIDED_SCOPE}`
    : `這張 PR ${seen}。${how}${ONE_SIDED_SCOPE}`
  return { required: true, ok: false, ...os, reason: d.reason, why }
}

export const isTestPath = f => /(^|\/)(tests?|__tests__|golden)\//.test(f) || /([._-]test\.|_test\.|tests\.rs$)/.test(f)

export function addedLines(diff) {
  const out = new Map()
  let file = ''
  for (const l of String(diff ?? '').split(/\r?\n/)) {
    const m = /^\+\+\+ b\/(.+)$/.exec(l)
    if (m) { file = m[1]; if (!out.has(file)) out.set(file, []); continue }
    if (l.startsWith('+') && !l.startsWith('+++') && file) out.get(file).push(l.slice(1))
  }
  return out
}

export function recurrence({ labels = [], body = '', files = [], added = new Map() } = {}) {
  if (!labels.includes(RECUR_LABEL)) return { required: false, ok: true, why: '' }
  const m = /復發單號\s*[：:]\s*#?(\d+)/.exec(stripComments(body))
  if (!m) return { required: true, ok: false, why: '有「復發」標籤，PR 說明要寫「復發單號：#單號」' }
  const n = m[1]
  const num = new RegExp(`(^|[^0-9])${n}([^0-9]|$)`)
  const byName = files.filter(f => isTestPath(f) && num.test(f))
  if (byName.length) return { required: true, ok: true, n, why: `守門測試檔：${byName[0]}` }
  for (const [f, lines] of added) {
    if (!(isTestPath(f) || f.endsWith('.rs') || f.endsWith('.ts'))) continue
    if (lines.some(l => num.test(l) && /(test|fn |assert|describe|it\()/.test(l))) return { required: true, ok: true, n, why: `守門測試：${f}` }
  }
  return { required: true, ok: false, n, why: `復發的 PR 必須加一支以單號 #${n} 命名的守門測試（檔名含 ${n}，或新增的測試裡寫上 ${n}）` }
}


export const isFixTitle = t => /(?<![A-Za-z])fix(?:e[sd]|ing)?(?![A-Za-z])|修|復發/i.test(String(t ?? ''))

export const isReleaseTitle = t => String(t ?? '').startsWith('release: ')

export function ticketNumbers(title, { own } = {}) {
  let t = String(title ?? '')
  const mine = own == null ? '' : String(own)
  const tail = /\s*\(#(\d+)\)\s*$/.exec(t)
  if (tail && (!mine || tail[1] === mine)) t = t.slice(0, tail.index)
  const out = []
  for (const m of t.matchAll(/#(\d+)/g)) if (m[1] !== mine && !out.includes(m[1])) out.push(m[1])
  return out
}

export function scanRecurrences(items = [], titleOf = x => x) {
  const pending = new Map()
  const released = new Map()
  const hits = []
  for (const it of items) {
    const title = titleOf(it)
    if (isReleaseTitle(title)) {
      for (const [n, fix] of pending) released.set(n, fix)
      pending.clear()
      continue
    }
    if (!isFixTitle(title)) continue
    for (const n of ticketNumbers(title)) {
      if (released.has(n)) hits.push({ n, current: it, prior: released.get(n) })
      pending.set(n, it)
    }
  }
  return { hits, released }
}

export function recurrenceHits(title, baseTitles = [], { own } = {}) {
  if (!isFixTitle(title)) return []
  const nums = ticketNumbers(title, { own })
  if (!nums.length) return []
  const { released } = scanRecurrences(baseTitles)
  return nums.filter(n => released.has(n)).map(n => ({ n, prior: released.get(n) }))
}

export function autoRecurrence({ title = '', number, baseTitles = [], body = '', files = [], added = new Map() } = {}) {
  const hits = recurrenceHits(title, baseTitles, { own: number })
  if (!hits.length) return { required: false, ok: true, hits, waived: '', why: '' }
  const nums = hits.map(h => `#${h.n}`).join('、')
  const priors = hits.map(h => `${hits.length > 1 ? `#${h.n} ` : ''}「${h.prior}」`).join('；')
  const seen = `標題是修正，修的 ${nums} 在主線上已經修過並且發過版（先前那筆修正：${priors}），機器判定是復發`
  const no = declared(body, NOT_RECUR_KEY)
  if (no.ok) return { required: true, ok: true, hits, waived: no.reason, why: `${seen}；PR 說明寫「${NOT_RECUR_KEY}：${no.reason}」，請審查的人確認這個原因` }
  const rc = recurrence({ labels: [RECUR_LABEL], body, files, added })
  const same = rc.n != null && hits.some(h => h.n === rc.n)
  if (rc.ok && same) return { required: true, ok: true, hits, waived: '', why: `${seen}，照復發處理；復發單號 #${rc.n}，${rc.why}` }
  const ways = `兩條路擇一：一、是復發：在 PR 說明寫「復發單號：#${hits[0].n}」，並在這張 PR 加一支以單號命名的守門測試（檔名含單號，或新增的測試裡寫上單號）。二、確定不是復發：在 PR 說明另外加一行「${NOT_RECUR_KEY}：原因」，審查的人會看這一句。`
  const lack = rc.n != null && !same ? `機器比對到的是 ${nums}，PR 說明寫的復發單號是 #${rc.n}，不是同一張；復發單號要寫機器比對到的那一張，守門測試也要用那個單號命名。`
    : rc.n != null ? `PR 說明寫了復發單號 #${rc.n}，但這張 PR 沒有以 ${rc.n} 命名的守門測試。`
    : no.found ? `PR 說明裡「${NOT_RECUR_KEY}：」後面的原因沒寫清楚（太短，或還是範本的「…」）。` : ''
  return { required: true, ok: false, hits, waived: '', why: `這張 PR 的${seen}。${lack}${ways}` }
}

export function evaluate({ title, number, body, headRef, labels = [], files = [], added = new Map(), baseTitles, comments }) {
  const errors = []
  const lines = []
  const ex = exemption({ title, headRef, labels, files })
  if (ex.abuse) errors.push(ex.abuse)
  if (ex.exempt) lines.push(`- ✅ 免檢查表：${ex.why}`)
  else {
    const items = parseChecklist(body)
    for (const r of items) {
      if (r.ok) lines.push(`- ✅ ${r.label}`)
      else { lines.push(`- ❌ ${r.label}：${r.why}`); errors.push(`「${r.label}」${r.why}`) }
    }
    const sf = searchFirstCheck(items, body)
    if (sf.required) {
      if (sf.ok) lines.push(`- ✅ 先搜再寫：${sf.reason.length > 120 ? `${sf.reason.slice(0, 120)}…` : sf.reason}（簽核的人要照這些關鍵字再搜一次）`)
      else { lines.push(`- ❌ 先搜再寫：${sf.why}`); errors.push(sf.why) }
    }
    const tr = trackedCheck(items)
    if (tr.required) {
      if (tr.ok) lines.push('- ✅ 少做的項目每一行都帶單號（單開得對不對由簽核的人看）')
      else { lines.push(`- ❌ 少做的項目：${tr.why}`); errors.push(tr.why) }
    }
    const late = deferredLines(body)
    if (late.length) {
      const why = `PR 說明有 ${late.length} 行寫了延後但沒帶單號：「${late[0].slice(0, 60)}」。${DEFERRED_HOW}`
      lines.push(`- ❌ 延後的說法：${why}`)
      errors.push(why)
    }
    const os = oneSidedCheck({ files, body })
    if (os.required) {
      if (os.ok) lines.push(`- ✅ 只改一邊：${os.why}`)
      else { lines.push(`- ❌ 只改一邊：${os.why}`); errors.push(os.why) }
    }
    const sc = comments ? staleCommentCheck({ files, body, ...comments }) : null
    if (sc?.required) {
      if (sc.ok) lines.push(`- ✅ 改到的檔有舊註釋：${sc.why}`)
      else {
        for (const p of sc.problems) lines.push(`- ❌ 改到的檔有舊註釋：${p}`)
        errors.push(...sc.problems)
      }
    }
  }
  const auto = !ex.exempt && Array.isArray(baseTitles) ? autoRecurrence({ title, number, baseTitles, body, files, added }) : null
  if (auto?.required && !auto.waived) {
    if (auto.ok) lines.push(`- ✅ 復發：${auto.why}`)
    else { lines.push(`- ❌ 復發：${auto.why}`); errors.push(auto.why) }
  } else {
    if (auto?.required) lines.push(`- ✅ 復發：${auto.why}`)
    const rc = recurrence({ labels, body, files, added })
    if (rc.required) {
      if (rc.ok) lines.push(`- ✅ 復發：${rc.why}`)
      else { lines.push(`- ❌ 復發：${rc.why}`); errors.push(rc.why) }
    } else if (!ex.exempt && !Array.isArray(baseTitles)) lines.push('- （略過）復發的自動比對：沒有目標分支的提交歷史')
  }
  return { pass: errors.length === 0, lines, errors }
}

function git(args, cwd) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, cwd })
}

export function changedFiles(base, cwd) {
  const files = git(['diff', '--no-renames', '--name-only', `${base}...HEAD`], cwd).split(/\r?\n/).filter(Boolean)
  const added = addedLines(git(['diff', '-U0', '--no-color', `${base}...HEAD`], cwd))
  return { files, added }
}

export const STALE_HOW = '怎麼辦：把那幾個檔的註釋一條一條看過（能不能安全刪、裡面的資訊要不要搬走），全部刪光；該保留的理由寫進 PR 說明或議題，限制寫成測試。刪完跑 `node ci/comment-lines.mjs --update` 讓基準檔拿掉那幾個檔，再在 PR 說明勾「改到的檔有舊註釋要核查嗎」，寫核查了哪幾個檔、刪了幾行、搬去哪裡。'

export function staleCommentCheck({ files = [], body = '', baseBaseline, headBaseline = {}, counts = {} } = {}) {
  if (!baseBaseline) return { required: false, ok: true, skipped: true, stale: [], problems: [], why: '' }
  const stale = files
    .filter(file => (baseBaseline[file] ?? 0) > 0 && typeof counts[file] === 'number')
    .map(file => ({ file, was: baseBaseline[file], now: counts[file], recorded: headBaseline[file] ?? 0 }))
  if (!stale.length) return { required: false, ok: true, stale, problems: [], why: '' }
  const names = stale.map(s => s.file)
  const listed = `${names.slice(0, 5).join('、')}${names.length > 5 ? ` 等 ${names.length} 個` : ''}`
  const item = parseChecklist(body, [STALE_ITEM])[0]
  const problems = []
  if (!item.ok) {
    const reason = item.found ? item.why : '說明裡沒有這一項（範本已新增第六項）'
    problems.push(`這張 PR 改到的 ${names.length} 個檔在基準檔裡還記著舊註釋（${listed}），PR 說明的「${STALE_ITEM.label}」${reason}。${STALE_HOW}`)
  }
  const left = stale.filter(s => s.now > 0 || s.recorded > 0)
  if (left.length) {
    const detail = left.slice(0, 5).map(s => `${s.file}（現在 ${s.now} 行有註釋，基準檔還記 ${s.recorded} 行）`).join('、')
    problems.push(`這張 PR 改到的檔，舊註釋沒清光：${detail}${left.length > 5 ? ` 等 ${left.length} 個` : ''}。${STALE_HOW}`)
  }
  const done = `核查 ${names.length} 個檔（${listed}），註釋都已清光；核查內容合不合理由簽核的人看`
  return { required: true, ok: problems.length === 0, stale, problems, why: problems.length ? problems.join(' ') : done }
}

export function staleCommentInput(base, files, cwd = process.cwd()) {
  const mergeBase = git(['merge-base', base, 'HEAD'], cwd).trim()
  const baseBaseline = existsAt(cwd, mergeBase, COMMENT_BASELINE_GIT) ? JSON.parse(showAt(cwd, mergeBase, COMMENT_BASELINE_GIT)).files : {}
  const headFile = path.join(cwd, COMMENT_BASELINE_GIT)
  const headBaseline = fs.existsSync(headFile) ? readCommentBaseline(headFile) : {}
  const counts = {}
  for (const file of files) {
    const n = commentCountOf(file, cwd)
    if (n !== null) counts[file] = n
  }
  return { baseBaseline, headBaseline, counts }
}

export function historyLines(ref, { format = '%s', cwd } = {}) {
  return git(['log', '--reverse', '--topo-order', '--no-merges', `--format=${format}`, ref], cwd).split(/\r?\n/).filter(Boolean)
}

const CANNOT_CHECK = '檢查沒辦法做，不是你的 PR 有問題。請重跑這個檢查；一直這樣請回報領隊。'

function main() {
  const evPath = process.env.GITHUB_EVENT_PATH
  const ev = evPath && fs.existsSync(evPath) ? JSON.parse(fs.readFileSync(evPath, 'utf8')) : null
  const pr = ev?.pull_request
  if (!pr) { console.log('不是 pull_request 事件，略過'); return 0 }
  const base = `origin/${pr.base.ref}`
  const missing = []
  let files = [], added = new Map(), baseTitles = [], comments
  try {
    ;({ files, added } = changedFiles(base))
  } catch (e) {
    missing.push(`取不到這張 PR 改動的檔案清單（${String(e.message).split('\n')[0]}）`)
  }
  try {
    comments = staleCommentInput(base, files)
  } catch (e) {
    missing.push(`取不到舊註釋的基準資料（${String(e.message).split('\n')[0]}）`)
  }
  try {
    baseTitles = historyLines(base)
  } catch (e) {
    missing.push(`取不到目標分支的提交歷史（${String(e.message).split('\n')[0]}）`)
  }
  if (missing.length) {
    const md = ['## PR 範本檢查', '', `**${CANNOT_CHECK}**`, '', ...missing.map(m => `- ❌ ${m}`), ''].join('\n')
    console.log(md)
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n')
    for (const m of missing) console.log(`::error::${m}。${CANNOT_CHECK}`)
    return 1
  }
  const labels = (pr.labels ?? []).map(l => l.name)
  const res = evaluate({ title: pr.title, number: pr.number, body: pr.body, headRef: pr.head?.ref ?? '', labels, files, added, baseTitles, comments })
  const md = ['## PR 範本檢查', '', ...res.lines, '', res.pass ? '通過。' : '**沒通過**：到 PR 說明把五項必填檢查勾起來並寫說明（有新增共用東西的，另寫一行「先搜再寫：…」），其他紅的項目照那一項寫的做法處理（範本見 .github/pull_request_template.md）；只改文件／CI 的 PR 可加標籤「免檢查表」。', ''].join('\n')
  console.log(md)
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n')
  for (const e of res.errors) console.log(`::error::${e}`)
  return res.pass ? 0 : 1
}

if (isMainScript(import.meta.url)) process.exit(main())
