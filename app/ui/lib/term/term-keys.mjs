// 手機看別台終端時的按鍵列與「複製畫面文字」（#1512 B）。這裡只放純函式與固定字，不碰網路與 Tauri。
// 按鍵一律走打字的同一條路（remoteInputApi.send，那台交給窗格前照樣重讀畫面）：
// 按什麼送什麼；只有停在外來訊息的確認框時那台不收（#1254、#3279）。
import { t } from '../i18n/t.mjs'
import { BARE_URL } from '../chat/bare-url.mjs'
import { stringWidth } from './term-width.mjs'

/**
 * 按鍵區第一列的四顆固定鍵：顯示的字、送出的按鍵、唸給讀屏的說法。順序就是畫面上的順序（第五、六格是「複製畫面文字」）。
 * 數字鈕不在這裡：它只在畫面上真的有編號選項時才出現在第二列（findNumberedOptions、numberKeys，#2738）
 */
export const TERM_KEYS = Object.freeze([
  { id: 'up', label: '↑', seq: '\x1b[A', get aria() { return t('term_keys.up') } },
  { id: 'down', label: '↓', seq: '\x1b[B', get aria() { return t('term_keys.down') } },
  { id: 'esc', label: 'Esc', seq: '\x1b', get aria() { return t('term_keys.esc') } },
  { id: 'enter', label: 'Enter', seq: '\r', get aria() { return t('term_keys.enter') } },
])

export const KEYS_TEXT = Object.freeze({
  get row() { return t('term_keys.row') },
  get copy() { return t('term_keys.copy') },
  get copyLabel() { return t('common.copy') },
  get copied() { return t('term_keys.copied') },
  get copyFailed() { return t('term_keys.copy_failed') },
  // 網址長鈕（第二列左邊四格合併）：一個網址寫簡短網域、後面接「開新視窗」圖示、直接開；兩個以上寫「多個連結」、後面是網址個數的數字徽章，
  // 按了從下方滑出清單讓本人挑。完整網域與路徑放在長按提示與讀屏說法。畫面上的網址不一定是登入用的（可能是遠端控制連結、文件連結），所以不寫「登入」（#2737）
  openUrl: full => t('term_keys.open_url', { full }),
  get urlMany() { return t('term_keys.url_many') },
  urlListAria: n => t('term_keys.url_list_aria', { n }),
  get urlSheetTitle() { return t('term_keys.url_sheet_title') },
  // 還沒更新到 #3279 的電腦會回報：這批有東西沒交出去
  get dropped() { return t('term_keys.dropped') },
})

/**
 * 畫面文字去掉終端跳脫序列，只留看得見的字（#1696）：frame.text 是帶顏色的畫面，複製、找網址、判斷折行、畫底圖都要純文字。
 * CSI 照規格整段吃：參數位元組 0x30–0x3F（含 ; : ? 與冒號子參數，例如 38:2::r:g:b、48:2:r:g:b、58:2::r:g:b）、
 * 中間位元組 0x20–0x2F、結尾位元組 0x40–0x7E；OSC 到 BEL 或 ST；字元集 ESC ( B 等；落單的 ESC 也拿掉。不會把序列的殘字印出來
 */
export function stripAnsi(text) {
  return String(text ?? '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, '')
    .replace(/\u001b[()*+][0-~]/g, '')
    // DCS／SOS／PM／APC（ESC P／X／^／_ 開頭，到 ST 或 BEL）：內容整段吃掉，不留殘字
    .replace(/\u001b[PX^_][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, '')
    // 兩字元序列：ESC 7／ESC 8（存取游標）、ESC =／ESC >（小鍵盤模式）等（ESC 後接 0x30–0x3F）；落單的 ESC
    .replace(/\u001b[@-_0-?]?/g, '')
    // 落單的 SI／SO（切換字元集）
    .replace(/[\u000e\u000f]/g, '')
}

const RULE_ROW = /^[\s─━═╌▔▁-]+$/u

/**
 * 終端畫面一列一列的字接回原本的行：一列寫滿（字寬到了欄數）就是被折下去的，和下一列接起來。
 * 每列結尾的空白拿掉，最後的空行拿掉。cols 不明（0、不是數字）就不接
 */
export function joinWrapped(text, cols) {
  const rows = stripAnsi(text).replace(/\r\n?/g, '\n').split('\n')
  const n = Number(cols)
  const out = []
  let cur = null
  for (const row of rows) {
    // 整列都是分隔線（─ 等）的不算折行：分隔線本來就畫滿整列
    const full = Number.isInteger(n) && n > 0 && stringWidth(row) >= n && !RULE_ROW.test(row)
    cur = cur === null ? row : cur + row
    if (!full) { out.push(cur.replace(/\s+$/, '')); cur = null }
  }
  if (cur !== null) out.push(cur.replace(/\s+$/, ''))
  while (out.length && !out[out.length - 1]) out.pop()
  return out.join('\n')
}

/** 登入網址只認這幾個官方網域（完全相同，不收子網域、不收長得像的） */
export const LOGIN_HOSTS = Object.freeze(['claude.ai', 'claude.com', 'console.anthropic.com', 'platform.claude.com', 'auth.openai.com'])
/** 畫面上最多列幾個網址：兩個以上時由下方抽屜（可捲動）讓本人挑，所以放寬到 8（原本 2，#2738；上面的網域白名單沒動） */
export const LOGIN_MAX = 8
const URL_RE = new RegExp(BARE_URL.source.replace('https?', 'https'), 'g')   // 和聊天訊息同一條規則，緊接的中文不算網址

/** 從（接回折行後的）畫面文字找出登入網址：只收 https、官方網域、沒有帳密；結尾的標點拿掉，重複的只留一個 */
export function findLoginUrls(text) {
  const seen = new Set(), out = []
  for (const m of String(text ?? '').matchAll(URL_RE)) {
    const raw = m[0].replace(/[).,;:!?\]}>」』）。，]+$/u, '')
    let u
    try { u = new URL(raw) } catch { continue }
    if (u.protocol !== 'https:' || u.username || u.password || !LOGIN_HOSTS.includes(u.hostname) || raw.length > 2000) continue
    if (seen.has(raw)) continue
    seen.add(raw)
    out.push({ url: raw, host: u.hostname })
    if (out.length >= LOGIN_MAX) break
  }
  return out
}

/** 網址長鈕上寫的簡短網域：和 LOGIN_HOSTS 一一對應，每個網域固定一種寫法；白名單新增網域時這裡要同步（守門測試會比對） */
export const URL_SHORT = Object.freeze({
  'claude.ai': 'claude.ai',
  'claude.com': 'claude.com',
  'console.anthropic.com': 'console',
  'platform.claude.com': 'platform',
  'auth.openai.com': 'openai',
})
const URL_FULL_MAX = 80

/**
 * 一個網址按鈕要顯示與提示的字（輸入：findLoginUrls 認得的那個網址）。
 * short 是格子上寫的簡短網域；full 是完整網域加路徑（長按提示、讀屏用），問號與井字號後面的內容一律不顯示（裡面常是授權參數），太長截斷加「…」
 */
export function urlButtonLabel(url) {
  let u
  try { u = new URL(String(url ?? '')) } catch { return { short: '', full: '' } }
  const path = u.pathname === '/' ? '' : u.pathname
  const full = u.hostname + path
  return { short: URL_SHORT[u.hostname] ?? u.hostname, full: full.length > URL_FULL_MAX ? full.slice(0, URL_FULL_MAX - 1) + '…' : full }
}

/**
 * 按鍵區第二列左邊的網址長鈕（四格合併，#2737、#2738）要怎麼畫。輸入：findLoginUrls 找到的 [{ url }]，每一個這裡再驗一次（白名單、https、沒有帳密、
 * 前後沒有被截掉的標點）；格式不對、不在白名單、重複的不收，超過 LOGIN_MAX 的截掉。
 *   none  沒有網址：整列不出現
 *   one   一個網址：寫簡短網域、後面接「開新視窗」圖示，按了直接開
 *   many  兩個以上：寫「多個連結」、後面是網址個數的數字徽章，按了不直接開，從下方滑出清單讓本人挑（items 每一列寫 full）
 * aria 同時是長按提示（title）。
 */
export function urlRowView(urls) {
  const items = [], seen = new Set()
  for (const u of Array.isArray(urls) ? urls : []) {
    const url = typeof u === 'string' ? u : String(u?.url ?? '')
    const ok = findLoginUrls(url)
    if (ok.length !== 1 || ok[0].url !== url || seen.has(url)) continue
    seen.add(url)
    items.push({ url, ...urlButtonLabel(url) })
    if (items.length >= LOGIN_MAX) break
  }
  const count = items.length
  if (count === 0) return { kind: 'none', count, items, label: '', short: '', full: '', aria: '' }
  if (count === 1) return { kind: 'one', count, items, label: items[0].short, short: items[0].short, full: items[0].full, aria: KEYS_TEXT.openUrl(items[0].full) }
  return { kind: 'many', count, items, label: KEYS_TEXT.urlMany, short: '', full: '', aria: KEYS_TEXT.urlListAria(count) }
}

// ---- 編號選項偵測（#2738）：按鍵區第二列的數字鈕 ----
// 和 Rust 端 launch/claude_screen.rs 的 menu_at_bottom／parse_options 同一個思路（只看畫面最底下的區塊、編號從 1 連續、恰好一個游標），
// 但這裡只決定「要不要多顯示數字鈕」，按下去走原本打字那條路，所以不必逐條照抄。
// 偵測範圍（用 src-tauri/tests/fixtures/term-screens 的真畫面定的，測試見 test/ui/term-keys.test.mjs）：
//  1. 從畫面最底下往上，先跳過空行、分隔線、「↑ N more lines」、操作提示頁尾（Esc to cancel／Enter to confirm／Enter to select／Enter to continue／ctrl+g to edit）；
//     頁尾最多 3 行；碰到狀態列字樣（auto mode on、? for shortcuts 等）＝底下還有輸入框，不是在等人選，一律不算。
//  2. 再往上是選項區：每一列是「❯ 3. 文字」或「3. 文字」（編號 1～2 位數、點後面有空白）、選項之間的分隔線、或選項的折行與說明
//     （要縮排、連續最多 3 列）；碰到空行、對話記號（● ✻ ⎿ ⏺）、不縮排的字就停。
//  3. 一路往上找到編號 1 為止；編號要從 1 起連續、至少 2 項、至多 9 項、剛好一個 ❯ 游標；游標列的正上方是分隔線＝那是輸入框裡打的字，不算。
// 誤判（多出數字鈕）：畫面最底下剛好是上面三條都符合的選單形狀，但其實不是選單，例如對方把「❯ 1. …」「2. …」這種格式的字貼在畫面最底；
//   按了就是把那個數字打進那台。漏判（選單在卻沒出現數字列）：Claude 以外的選單（游標字樣不同，沒有真畫面可對）、頁尾認不得的選單、
//   選單下面還有輸入框的畫面；輸入框打數字照舊能用。
const CURSOR = '❯'
const FOOTER_PREFIXES = ['Esc to cancel', 'Enter to confirm', 'Enter to select', 'Enter to continue', 'ctrl+g to edit']
const FOOTER_TAIL_WORDS = ['·', 'ctrl', 'Tab to', 'to cancel', 'to amend', 'to stop', 'twice', 'agents']
const STATUS_MARKS = ['bypass permissions on', 'auto mode on', 'manual mode on', 'accept edits on', 'plan mode on', '? for shortcuts']
const DIALOGUE_MARK = /^[●✻⎿⏺]/u
const OPTION_ROW = /^(❯\s*)?(\d{1,2})\.\s+(\S.*)$/u
const RULE_CHARS = /[─━═╌▔▁]/gu
const MORE_LINES = /^[↑↓]\s*\d+\s+more\s+lines?$/u
const DESCRIBED_MENU_FOOTERS = ['Enter to select', 'ctrl+g to edit']
const MENU_FOOTER_MAX = 3, MENU_MORE_MAX = 2, MENU_WRAP_MAX = 3, MENU_OPTIONS_MAX = 9, NUMBER_KEYS_MAX = 4

export const isRuleRow = t => /^[─━═╌▔▁]/u.test(t) && /[─━═╌▔▁]$/u.test(t) && (t.match(RULE_CHARS) ?? []).length >= 10
const isFooterRow = t => FOOTER_PREFIXES.some(p => t.startsWith(p))
// 頁尾太長折成兩行時，緊接在頁尾行下面、長得像頁尾後半段的那一行也算頁尾（Rust 端 is_footer_continuation 同一條）
const isFooterWrap = (rows, i) => {
  const t = rows[i].trim()
  return i > 0 && !t.startsWith(CURSOR) && !OPTION_ROW.test(t) && FOOTER_TAIL_WORDS.some(w => t.includes(w)) && isFooterRow(rows[i - 1].trim())
}

const indentOf = row => row.length - row.trimStart().length
const joinOptionLabel = (column, first, below) => {
  const kept = []
  for (const row of below) {
    if (indentOf(row) < column) break
    kept.push(row.trim())
  }
  return [first, ...kept].join(' ').replace(/\s+/g, ' ')
}

/**
 * 畫面（已接回折行的純文字）最底下有沒有編號選項的選單：有就回 [{ n, label }]（照編號由小到大，完整的選項，最多 9 項），沒有就回空陣列。
 * 讀不準就回空陣列：寧可不給數字鈕（輸入框照樣能打數字），也不要在一般回答的清單上多出會打進那台的鈕
 */
export function findNumberedOptions(text) {
  const rows = String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map(r => r.replace(/\s+$/, ''))
  let end = rows.length, footers = 0, mores = 0, described = false
  while (end > 0 && !rows[end - 1].trim()) end--
  while (end > 0) {
    const t = rows[end - 1].trim()
    if (STATUS_MARKS.some(m => t.includes(m))) return []
    if (!t || isRuleRow(t)) end--
    else if (MORE_LINES.test(t)) { if (++mores > MENU_MORE_MAX) return []; end-- }
    else if (isFooterRow(t) || isFooterWrap(rows, end - 1)) { if (++footers > MENU_FOOTER_MAX) return []; described ||= DESCRIBED_MENU_FOOTERS.some(p => t.startsWith(p)); end-- }
    else break
  }
  const found = []   // 由下往上
  let wraps = 0, below = []
  for (let i = end - 1; i >= 0; i--) {
    const row = rows[i], t = row.trim()
    if (!t) return []
    if (isRuleRow(t)) { below = []; continue }
    const m = OPTION_ROW.exec(t)
    if (m) {
      const label = described ? m[3] : joinOptionLabel(row.length - m[3].length, m[3], below.reverse())
      below = []
      found.push({ n: Number(m[2]), label, cursor: !!m[1], rule: i > 0 && isRuleRow(rows[i - 1].trim()) })
      wraps = 0
      if (found.length > MENU_OPTIONS_MAX) return []
      if (found[found.length - 1].n === 1) break
      continue
    }
    if (DIALOGUE_MARK.test(t) || t.startsWith(CURSOR) || ++wraps > MENU_WRAP_MAX) return []
    below.push(row)
  }
  found.reverse()
  const cursors = found.filter(o => o.cursor)
  if (found.length < 2 || found[0].n !== 1 || found.some((o, idx) => o.n !== idx + 1) || cursors.length !== 1 || cursors[0].rule) return []
  return found.map(({ n, label }) => ({ n, label }))
}

export function numberKeySpan(count) {
  return count === 2 ? 3 : count === 3 ? 2 : 1
}

/** 第二列的數字鈕：取編號選項的前四個；形狀和 TERM_KEYS 一樣（送出的按鍵就是數字本身），pressKey 直接可用 */
export function numberKeys(options) {
  const list = (Array.isArray(options) ? options : []).slice(0, NUMBER_KEYS_MAX)
  const span = numberKeySpan(list.length)
  return list.map(o => ({ id: String(o.n), label: `${o.n} ${o.label}`, seq: String(o.n), aria: t('term_keys.number', { n: o.n, label: o.label }), title: `${o.n}. ${o.label}`, span }))
}

/**
 * 按鍵串成一條送（#1561 審查必修）：前一顆送出、確認回來了（send 的 Promise 結束）才送下一顆，順序不看 IPC 誰先到。
 * send 回 false（沒送出）或丟錯：後面已經排進來的全部不送（不能少了「↓」還按 Enter）。cancel()：排著還沒送的全部作廢（結束打字時）。
 * push 回的 Promise 在這一顆處理完（送了、或被作廢）時結束
 */
export function createKeyChain(send) {
  let tail = Promise.resolve(), gen = 0
  return {
    push(seq) {
      const g = gen
      tail = tail.then(async () => {
        if (g !== gen) return
        let ok = false
        try { ok = await send(seq) } catch { ok = false }
        if (!ok) gen++
      })
      return tail
    },
    cancel() { gen++ },
  }
}

/** 那台回報的「按鍵被拿掉的次數」變大了沒（第一次看到大於 0 也算） */
export function droppedGrew(prev, next) {
  const a = Number(prev) || 0, b = Number(next)
  return Number.isFinite(b) && b > a
}
