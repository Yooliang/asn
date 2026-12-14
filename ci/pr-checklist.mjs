import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { isMainScript } from '../build/lib/root.mjs'
import { COMMENT_BASELINE_GIT, commentCountOf, commentLines, isScannedFile, kindOfFile, readCommentBaseline, renamedSince } from './comment-lines.mjs'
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
  emptyWhy: '沒有寫說明（核查了哪幾處、刪了幾行、哪些資訊搬到 PR 說明或議題；或還是範本的「…」）',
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
const MIN_DESC = 6   // 說明至少這麼多字（拿掉空白與符號後）
const BOX = /^\s*[-*]\s*\[[ xX]\]/   // 勾選項那一行的開頭：- [ ] 或 - [x]
const CHECKED = /^\s*[-*]\s*\[[xX]\]/

/** 去掉 HTML 註解（範本上方的說明文字不能算數） */
export const stripComments = body => String(body ?? '').replace(/<!--[\s\S]*?-->/g, '')

/** 說明是不是真的寫了：範本留下的「…」、純標點、太短都不算 */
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
    // 說明＝這一行問題後面「說明：」或「測試名稱：」之後的字，加上之後的續行（到下一個勾選項或標題為止）
    const after = lines[i].slice(lines[i].indexOf(it.key) + it.key.length)
    const m = /[：:]/.exec(after)
    const first = m ? after.slice(m.index + 1) : ''
    const rest = []
    for (let j = i + 1; j < lines.length; j++) {
      if (BOX.test(lines[j]) || /^#{1,6}\s/.test(lines[j])) break
      if (SEARCH_LINE.test(lines[j])) break   // 「先搜再寫：」自成一行、另外檢查，它和它後面的續行（內容可能跨好幾行）都不算進說明（否則「無」加這一行就不再是「無」）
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

/**
 * 第四項的說明是不是申報「沒有新增」：正面限定——「無」或「沒有」（前面的括號、引號、反引號、粗體不算），後面只認三種：
 * ①結尾；②空白或標點（`無。`、`無（理由）`、`沒有，因為…`）；③「新」開頭（`無新元件…`、`沒有新的畫面元件…`、`沒有新增共用出口…`：真 PR 最常見的寫法是「沒有新的…」，意思是沒有新東西；沒有真 PR 靠「共用」開頭放行，所以不收，`沒有共用元件可用，新增 SettingRow` 要寫先搜再寫）。其餘一律算有新增：
 * `沒有現成的，新增 SettingRow`、`無現成元件可用，新增 bar`、`無框按鈕 GhostButton`、`無法確認…` 都是在講新東西，不能只看開頭兩個字就當沒有新增。
 * 現有的 PR 幾乎都寫「無（理由）」，只認單獨一個「無」會把這些原本合法的都擋掉；誤擋的代價只是多寫一行，比誤放行便宜。
 * 已知放行的取捨：`無（但新增了 bar）` 開頭合格就放行，機器看不出後面說了什麼，要靠簽核的人看。
 */
const NONE_HEAD = new RegExp('^[\\s（(「『"\'`*_]*(?:無|沒有)(?:$|[\\s。，、；：,;:.!！?？（）()「」『』】\\]"\'`*_—-]|新)')
export const declaresNone = desc => NONE_HEAD.test(String(desc ?? ''))

/** 先搜再寫沒填時給人看的話（紅燈訊息與報告都用這一句） */
export const SEARCH_FIRST_HOW = '「新增的共用東西」說明列了新東西，但沒有「先搜再寫：」那一行（或還是範本的「…」、太短）。怎麼辦：另起一行寫「先搜再寫：搜過哪些關鍵字、找到哪些現成的、為什麼不能用」（寫在註解外面）；真的沒有新增，就把說明改成「無」。'

/**
 * 先搜再寫（#2773）：第四項勾了、也寫了說明，而且說明不算「沒有新增」（declaresNone）時，PR 說明要另有自成一行的「先搜再寫：內容」（行首規則與 declared() 共用 keyLine）。
 * items＝parseChecklist 的結果。第四項本身沒過（沒勾、空白、範本提示字）時不重複報，那一項已經紅了。
 * 機器只擋沒填，不擋寫了什麼；簽核的人照那些關鍵字再搜一次。回 { required, ok, reason, why }
 */
export function searchFirstCheck(items = [], body = '') {
  const reuse = items.find(i => i.id === 'reuse')
  if (!reuse?.ok || declaresNone(reuse.desc)) return { required: false, ok: true, reason: '', why: '' }
  const d = declared(body, SEARCH_KEY)
  return d.ok ? { required: true, ok: true, reason: d.reason, why: '' } : { required: true, ok: false, reason: d.reason, why: SEARCH_FIRST_HOW }
}

/** 檔案路徑是不是「只有文件或 CI 設定」（豁免標籤要靠這個驗證，貼了標籤也不放行程式變更） */
export const isDocOrCi = f => /\.md$/i.test(f) || f.startsWith('docs/') || f.startsWith('.github/')

/** 這張 PR 能不能免檢查表：回 { exempt, why, abuse }；abuse＝貼了標籤但改了不該豁免的檔案 */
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

/**
 * 找 PR 說明裡自成一行的「關鍵字：原因」（全形、半形冒號都收）。回 { found, ok, reason }：
 * found＝有這一行；ok＝原因過得了 descOk；有好幾行時取第一個原因寫清楚的。
 * 一定要在行首（前面只准有空白、清單符號、引言符號、粗體記號）：範本裡教人怎麼寫的那句話寫在括號或註解裡，不會被當成已經申報。
 */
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

// ---------- 只改一邊畫面 ----------
// 只看「頁面與樣式檔」：只有那一邊會載入的 html 與 css。兩邊都載入的（style.css、其他外觀樣式）是共用，不算任何一邊。
// 腳本檔（.js、.mjs）一律不算，包括 list.js、m.js 與 lib/mobile*.mjs：它們多半是邏輯，不是畫面。
// 領隊一審拿主線實測（2026-11-27）：把腳本檔也算進來時，主線最近 75 筆（不含發版提交）有 9 筆被判只改一邊，
// 其中 6 筆只動了 list.js、panel.js，是純邏輯的改動；只算頁面與樣式檔是 4 筆。
// 代價：只改腳本或共用畫面模組（ui/lib、ui/parts、style.css）的單邊改動，這一項看不出來，要靠審查的人看，報告那一行會寫明這個範圍。
const UI_DIR = 'app/ui/'
/** 手機的頁面與樣式檔：只有手機版載入 */
export const MOBILE_UI = ['pages/m/m.html', 'themes/base/mobile.css']
/**
 * 電腦的頁面檔：只有電腦版載入、而且手機在 m.html 裡有對應畫面的頁面（名單、設定與指引、聊天窗、登入、首次引導）。
 * 電腦沒有自己專屬的樣式檔。通知小窗、密碼框、安裝進度、截圖（toast／askpass／setup-progress／shot）是電腦才有的小視窗，手機沒有對應的頁面，不列。
 */
export const DESKTOP_UI = ['pages/list/list.html', 'pages/panel/panel.html', 'pages/chat/chat.html', 'pages/login/login.html', 'pages/onboard/onboard.html']
const SIDE_NAME = { mobile: '手機', desktop: '電腦' }
/** 報告那一行最後一定帶這一句，讓審查的人知道這一項看了什麼、沒看什麼 */
export const ONE_SIDED_SCOPE = '這項只看頁面與樣式檔；腳本檔與共用的畫面模組（ui/lib、ui/parts、style.css）不在檢查範圍，要靠審查的人看。'

/** 這個檔算哪一邊的頁面或樣式：'mobile'、'desktop'，或 ''（腳本檔、共用的檔、不是畫面檔） */
export function uiSide(f) {
  const p = String(f ?? '')
  if (!p.startsWith(UI_DIR)) return ''
  const rel = p.slice(UI_DIR.length)
  return MOBILE_UI.includes(rel) ? 'mobile' : DESKTOP_UI.includes(rel) ? 'desktop' : ''
}

/** 這張 PR 是不是只動到一邊的頁面與樣式檔：回 { side, files }；side＝'mobile'／'desktop'，兩邊都動或都沒動是 '' */
export function oneSided(files = []) {
  const mobile = files.filter(f => uiSide(f) === 'mobile')
  const desktop = files.filter(f => uiSide(f) === 'desktop')
  if (mobile.length && !desktop.length) return { side: 'mobile', files: mobile }
  if (desktop.length && !mobile.length) return { side: 'desktop', files: desktop }
  return { side: '', files: [] }
}

/** 只改一邊的檢查：只動到一邊時，PR 說明要有一行「只改一邊：原因」。回 { required, ok, side, files, reason, why }；why 最後一定帶檢查範圍那一句 */
export function oneSidedCheck({ files = [], body = '' } = {}) {
  const os = oneSided(files)
  if (!os.side) return { required: false, ok: true, side: '', files: [], reason: '', why: '' }
  const here = SIDE_NAME[os.side]
  const other = SIDE_NAME[os.side === 'mobile' ? 'desktop' : 'mobile']
  const seen = `只動到${here}的頁面與樣式檔（${os.files.join('、')}），${other}的頁面與樣式檔完全沒動`   // 清單上每邊最多 5 個檔，全部列出
  const d = declared(body, ONE_SIDED_KEY)
  if (d.ok) return { required: true, ok: true, ...os, reason: d.reason, why: `${seen}；PR 說明寫的原因：${d.reason.replace(/[。.]+$/, '')}。${ONE_SIDED_SCOPE}` }
  const how = `怎麼辦：補上${other}那一邊；或在 PR 說明另外加一行「${ONE_SIDED_KEY}：是哪個平台本來就沒有這個功能」（${other}那一邊其實改在腳本檔或共用的檔，也寫在這一行）。`
  const why = d.found
    ? `這張 PR ${seen}。PR 說明裡「${ONE_SIDED_KEY}：」後面的原因沒寫清楚（太短，或還是範本的「…」）。${how}${ONE_SIDED_SCOPE}`
    : `這張 PR ${seen}。${how}${ONE_SIDED_SCOPE}`
  return { required: true, ok: false, ...os, reason: d.reason, why }
}

/** 測試檔路徑 */
export const isTestPath = f => /(^|\/)(tests?|__tests__|golden)\//.test(f) || /([._-]test\.|_test\.|tests\.rs$)/.test(f)

/** 從 unified diff（-U0）取出每個檔案新增的行：Map(檔名 → [行…]) */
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

/** 「復發」標籤：PR 說明要寫「復發單號：#N」，而且這張 PR 要加一支以 N 命名的守門測試（檔名有 N，或新增的測試程式裡有 N） */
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

// ---------- 復發：機器比對歷史 ----------
// 定義（紀律 二.6）：這張 PR 是修正，而且它修的那張單在目標分支上已經修過並且發過版，就是復發。
// 下面這幾個函式是這條定義唯一的實作；復發報告（recur-report.mjs）也從這裡匯入，不另寫一份。

/** 標題是不是修正：fix（不分大小寫；前面不是英文字母，後面也不是別的字，所以 fixes／fixed／fixing 算、prefix／fixture 不算）、修、復發 */
export const isFixTitle = t => /(?<![A-Za-z])fix(?:e[sd]|ing)?(?![A-Za-z])|修|復發/i.test(String(t ?? ''))

/** 標題是不是發版提交（release: 開頭） */
export const isReleaseTitle = t => String(t ?? '').startsWith('release: ')

/**
 * 標題裡提到的單號（#數字，不重複，照出現順序）。
 * 結尾括號裡的「(#123)」是合併時自動加在標題後面的 PR 編號，不算單號。
 * 知道這張 PR 自己的編號（own）時改成精確比對：結尾括號裡不是自己編號的，是作者自己寫的單號，照算；自己的編號出現在哪裡都不算。
 */
export function ticketNumbers(title, { own } = {}) {
  let t = String(title ?? '')
  const mine = own == null ? '' : String(own)
  const tail = /\s*\(#(\d+)\)\s*$/.exec(t)
  if (tail && (!mine || tail[1] === mine)) t = t.slice(0, tail.index)
  const out = []
  for (const m of t.matchAll(/#(\d+)/g)) if (m[1] !== mine && !out.includes(m[1])) out.push(m[1])
  return out
}

/**
 * 走一遍歷史（由舊到新），照定義記帳。items 是提交（或提交標題）的陣列，titleOf 取出標題。回 { hits, released }：
 *  - released：Map(單號 → 最近一筆「已經發過版」的修正)，也就是之後再修這張單就算復發的依據。
 *  - hits：歷史裡每一筆復發 [{ n, current, prior }]（current＝這次的修正，prior＝先前那筆已發版的修正）。
 * 修正先記在「還沒發版」；遇到發版提交，才全部轉成「已經發過版」。所以修完還沒發版就再補一張，不算復發。
 */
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

/**
 * 這張 PR 是不是復發。輸入 PR 標題與目標分支的提交標題（由舊到新），回命中的 [{ n（單號）, prior（先前那筆修正的標題） }]；沒命中回 []。
 * own＝這張 PR 自己的編號（有給就不會把它當成單號）。
 */
export function recurrenceHits(title, baseTitles = [], { own } = {}) {
  if (!isFixTitle(title)) return []
  const nums = ticketNumbers(title, { own })
  if (!nums.length) return []
  const { released } = scanRecurrences(baseTitles)
  return nums.filter(n => released.has(n)).map(n => ({ n, prior: released.get(n) }))
}

/**
 * 機器比對出來的復發：沒貼「復發」標籤也照復發處理（要寫復發單號、要有以單號命名的守門測試）。
 * 復發單號必須是機器比對到的單號之一：隨便寫一張別的單、附一支以那張單命名的測試，不能過。
 * 退路：PR 說明自成一行的「不是復發：原因」，放行，並把原因印進報告給審查的人看。
 * 回 { required, ok, hits, waived（放行時的原因）, why }
 */
export function autoRecurrence({ title = '', number, baseTitles = [], body = '', files = [], added = new Map() } = {}) {
  const hits = recurrenceHits(title, baseTitles, { own: number })
  if (!hits.length) return { required: false, ok: true, hits, waived: '', why: '' }
  const nums = hits.map(h => `#${h.n}`).join('、')
  const priors = hits.map(h => `${hits.length > 1 ? `#${h.n} ` : ''}「${h.prior}」`).join('；')
  const seen = `標題是修正，修的 ${nums} 在主線上已經修過並且發過版（先前那筆修正：${priors}），機器判定是復發`
  const no = declared(body, NOT_RECUR_KEY)
  if (no.ok) return { required: true, ok: true, hits, waived: no.reason, why: `${seen}；PR 說明寫「${NOT_RECUR_KEY}：${no.reason}」，請審查的人確認這個原因` }
  const rc = recurrence({ labels: [RECUR_LABEL], body, files, added })
  // 申報的單號要是機器比對到的其中一張
  const same = rc.n != null && hits.some(h => h.n === rc.n)
  if (rc.ok && same) return { required: true, ok: true, hits, waived: '', why: `${seen}，照復發處理；復發單號 #${rc.n}，${rc.why}` }
  const ways = `兩條路擇一：一、是復發：在 PR 說明寫「復發單號：#${hits[0].n}」，並在這張 PR 加一支以單號命名的守門測試（檔名含單號，或新增的測試裡寫上單號）。二、確定不是復發：在 PR 說明另外加一行「${NOT_RECUR_KEY}：原因」，審查的人會看這一句。`
  const lack = rc.n != null && !same ? `機器比對到的是 ${nums}，PR 說明寫的復發單號是 #${rc.n}，不是同一張；復發單號要寫機器比對到的那一張，守門測試也要用那個單號命名。`
    : rc.n != null ? `PR 說明寫了復發單號 #${rc.n}，但這張 PR 沒有以 ${rc.n} 命名的守門測試。`
    : no.found ? `PR 說明裡「${NOT_RECUR_KEY}：」後面的原因沒寫清楚（太短，或還是範本的「…」）。` : ''
  return { required: true, ok: false, hits, waived: '', why: `這張 PR 的${seen}。${lack}${ways}` }
}

export function evaluate({ title, number, body, headRef, labels = [], files = [], added = new Map(), baseTitles, comments, pack = false }) {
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
    const sc = comments ? staleCommentCheck({ files, body, pack, ...comments }) : null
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

// core.quotePath=false：不加的話，git 會把中文檔名印成 "docs/\345\276…"（加引號、轉八進位），
// isDocOrCi／isTestPath 認不出來，只改中文檔名文件的 PR 貼「免檢查表」會被誤擋。
function git(args, cwd) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, cwd })
}

/** 取 base...HEAD 改到的檔名與新增行（檔名保留原字，不轉義） */
export function changedFiles(base, cwd) {
  const files = git(['diff', '--no-renames', '--name-only', `${base}...HEAD`], cwd).split(/\r?\n/).filter(Boolean)
  const added = addedLines(git(['diff', '-U0', '--no-color', `${base}...HEAD`], cwd))
  return { files, added }
}

export const STALE_HOW = '怎麼辦：把改到的那幾行附近（同一個差異區塊，含上下 3 行）的註釋一條一條看過（能不能安全刪、裡面的資訊要不要搬走），全部刪光；該保留的理由寫進 PR 說明或議題，限制寫成測試。刪完把基準檔那個檔的數字手改成現在的行數（刪光就拿掉那一筆，不要整批 --update），再在 PR 說明勾「改到的檔有舊註釋要核查嗎」，寫核查了哪幾處、刪了幾行、搬去哪裡。'

const rangeOf = (start, count) => {
  const s = Number(start)
  const n = Number(count)
  return n === 0 ? [s, s + 1] : [s, s + n - 1]
}

export function hunkRanges(diff) {
  const before = []
  const after = []
  for (const [, a, b = '1', c, d = '1'] of String(diff ?? '').matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    before.push(rangeOf(a, b))
    after.push(rangeOf(c, d))
  }
  return { before, after }
}

export const commentsWithin = (text, kind, ranges) => commentLines(text, kind).filter(r => ranges.some(([lo, hi]) => r.line >= lo && r.line <= hi))

const lineList = rows => rows.slice(0, 5).map(r => r.line).join('、') + (rows.length > 5 ? ` 等 ${rows.length} 行` : '')

export function staleCommentCheck({ files = [], body = '', pack = false, baseBaseline, headBaseline = {}, counts = {}, near = {} } = {}) {
  if (!baseBaseline) return { required: false, ok: true, skipped: true, stale: [], problems: [], why: '' }
  const seen = files.filter(file => near[file])
  const had = seen.filter(file => near[file].was.length > 0)
  const left = seen.filter(file => near[file].now.length > 0)
  const unsynced = had.filter(file => !left.includes(file) && (headBaseline[file] ?? 0) > (counts[file] ?? 0))
  const grew = files.filter(file => (headBaseline[file] ?? 0) > (baseBaseline[file] ?? 0))
  const problems = []
  if (had.length && !pack) {
    const item = parseChecklist(body, [STALE_ITEM])[0]
    if (!item.ok) {
      const reason = item.found ? item.why : '說明裡沒有這一項（範本已新增第六項）'
      problems.push(`這張 PR 改到的 ${had.length} 個檔，改到的那幾行附近原本有舊註釋（${had.slice(0, 5).join('、')}${had.length > 5 ? ` 等 ${had.length} 個` : ''}），PR 說明的「${STALE_ITEM.label}」${reason}。${STALE_HOW}`)
    }
  }
  if (left.length) {
    const detail = left.slice(0, 5).map(file => `${file}（第 ${lineList(near[file].now)} 行）`).join('、')
    problems.push(`這張 PR 改到的那幾行附近，還有註釋沒清掉：${detail}${left.length > 5 ? ` 等 ${left.length} 個檔` : ''}。${STALE_HOW}`)
  }
  if (unsynced.length) {
    const detail = unsynced.slice(0, 5).map(file => `${file}（現在 ${counts[file] ?? 0} 行有註釋，基準檔還記 ${headBaseline[file]} 行）`).join('、')
    problems.push(`附近的註釋清掉了，但基準檔沒同步：${detail}。${STALE_HOW}`)
  }
  if (grew.length) {
    const detail = grew.slice(0, 5).map(file => `${file}（${baseBaseline[file] ?? 0} 增為 ${headBaseline[file]}）`).join('、')
    problems.push(`基準檔的數字只准減少，這張 PR 改到的檔有增加：${detail}。`)
  }
  const done = pack ? `合併包只有合併提交，附近原本的舊註釋由各成員 PR 核查過，這裡不再要求第六項；仍清掉的註釋、基準檔同步與數字增加照查`
    : `核查 ${had.length} 個檔（${had.slice(0, 5).join('、')}${had.length > 5 ? ` 等 ${had.length} 個` : ''}），改到的行附近註釋都已清光；核查內容合不合理由簽核的人看`
  return { required: had.length > 0 || problems.length > 0, ok: problems.length === 0, stale: had, problems, why: problems.length ? problems.join(' ') : done }
}

export function isPurePack(base, headRef, cwd = process.cwd(), tip = 'HEAD') {
  if (!headRef.startsWith('pack/')) return false
  const first = git(['rev-list', '--first-parent', `${base}..${tip}`], cwd).split(/\r?\n/).filter(Boolean)
  const direct = git(['rev-list', '--first-parent', '--no-merges', `${base}..${tip}`], cwd).split(/\r?\n/).filter(Boolean)
  return first.length > 0 && direct.length === 0
}

export function staleCommentInput(base, files, cwd = process.cwd()) {
  const mergeBase = git(['merge-base', base, 'HEAD'], cwd).trim()
  const baseBaseline = existsAt(cwd, mergeBase, COMMENT_BASELINE_GIT) ? JSON.parse(showAt(cwd, mergeBase, COMMENT_BASELINE_GIT)).files : null
  const headFile = path.join(cwd, COMMENT_BASELINE_GIT)
  const headBaseline = fs.existsSync(headFile) ? readCommentBaseline(headFile) : {}
  const renames = renamedSince(cwd, mergeBase)
  if (baseBaseline) for (const [file, from] of renames) if (!(file in baseBaseline) && from in baseBaseline) baseBaseline[file] = baseBaseline[from]
  const counts = {}
  const near = {}
  for (const file of files) {
    const n = commentCountOf(file, cwd)
    if (n !== null) counts[file] = n
    const from = renames.get(file) ?? file
    if (!isScannedFile(file) || !existsAt(cwd, mergeBase, from) || !existsAt(cwd, 'HEAD', file)) continue
    const ranges = hunkRanges(git(['diff', '-U3', '-M', '--no-color', '--no-ext-diff', mergeBase, 'HEAD', '--', ...new Set([from, file])], cwd))
    near[file] = {
      was: commentsWithin(showAt(cwd, mergeBase, from), kindOfFile(from), ranges.before),
      now: commentsWithin(showAt(cwd, 'HEAD', file), kindOfFile(file), ranges.after),
    }
  }
  return { baseBaseline, headBaseline, counts, near }
}

export function historyLines(ref, { format = '%s', cwd } = {}) {
  return git(['log', '--reverse', '--topo-order', '--no-merges', `--format=${format}`, ref], cwd).split(/\r?\n/).filter(Boolean)
}

/** 資料取不到、檢查做不了時給人看的話 */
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
  let pack = false
  try {
    pack = isPurePack(base, pr.head?.ref ?? '', process.cwd(), pr.head?.sha || 'HEAD')
  } catch (e) {
    missing.push(`取不到這張 PR 的提交結構（${String(e.message).split('\n')[0]}）`)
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
  const res = evaluate({ title: pr.title, number: pr.number, body: pr.body, headRef: pr.head?.ref ?? '', labels, files, added, baseTitles, comments, pack })
  const md = ['## PR 範本檢查', '', ...res.lines, '', res.pass ? '通過。' : '**沒通過**：到 PR 說明把五項必填檢查勾起來並寫說明（有新增共用東西的，另寫一行「先搜再寫：…」），其他紅的項目照那一項寫的做法處理（範本見 .github/pull_request_template.md）；只改文件／CI 的 PR 可加標籤「免檢查表」。', ''].join('\n')
  console.log(md)
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n')
  for (const e of res.errors) console.log(`::error::${e}`)
  return res.pass ? 0 : 1
}

if (isMainScript(import.meta.url)) process.exit(main())
