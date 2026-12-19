// UI class 掃描：掃 ui 底下的 html／js／mjs／css，找出符合名稱規則或掛在
// role=status／alert／note 元素上的 class，供各守門共用（#5386 改名清理）。
import fs from 'node:fs'
import path from 'node:path'
import { stripHtmlComments, stripSlashComments } from './name-key-strip.mjs'

export const HINT_RE = /(?:^|-)(note|hint|err|error|warn|warning|why|tip|notice|banner|toast)s?(?:$|-)/
const NOT_HINT_CLASSES = Object.freeze({
  "an-msg": "照片標註畫布上方的提示字，絕對定位疊在圖上、置中靠下；共用元件會佔位撐開畫布或蓋住圖，不是提示字的位置問題而是疊在照片上的版面",
  "att-ov": "聊天室照片格子的載入中與失敗覆蓋層，鋪滿整格（inset 0）疊在照片上，格子大小固定；共用元件會撐開格子，不換",
  "call-note": "通話畫面中央字幕區的錯誤字，通話畫面是全版面自己排的（頭像、狀態、字幕、按鈕），共用元件的邊距會破壞通話畫面的排版；通話裡的字不納入元件",
  "call-status": "通話畫面頭像下面的大字狀態（連線中、通話中），是通話畫面版面的一部分，不是說明或警告；通話裡的字不納入元件",
  "cmp-warn": "工作管理員樹上節點名稱旁的小標籤（狀態點一類），標示比對結果，不是提示字",
  "dv-block": "設備詳情電腦版「被擋下」的紅框整塊容器，裡面是一句說明加「重新接受」鈕；框外殼不是提示字，框裡那句說明（pair-warn）另外算、之後處理",
  "dv-devconfirm": "帳號切換框（確認框與進度框）共用的下邊距修飾，只管間距，不是提示字",
  "dv-prog": "帳號切換進度框的整塊容器（前導句、結果句、補充句加關閉鈕）；框外殼不算提示，框裡那句成敗的字（結果句、補充句）另外算、之後會處理，不能因為登記就沒人看",
  "fpm-tip": "指紋標記按鈕旁的浮動提示，絕對定位疊在按鈕左側（z-index 50），共用元件會撐開按鈕列或蓋住別的字",
  "m-dv-block": "設備詳情手機版「被擋下」的紅框整塊容器，內含說明、確認列與「重新接受」鈕；框外殼不是提示字，框裡那句說明（m-err）另外算、之後處理",
  "m-dv-prog": "帳號切換進度框的手機版整塊容器；框外殼不算提示，框裡那句成敗的字（粗體結果、m-fine 補充）另外算、之後會處理，不能因為登記就沒人看",
  "m-notice-go": "通知頁每一則通知自己的去處按鈕那一格，是按鈕的容器，不是提示字",
  "m-term-copied": "手機終端按鍵區的「已複製」，與複製鈕共用同一個格子（grid-column 5～6），取代複製鈕顯示一下，不是獨立的一行；共用元件會撐開按鍵列",
  "me-np": "名單左下「正在播放」的顯示字，role=status 只為了讓讀屏聽到，不是提示",
  "menu-warn": "啟動選單裡「N 個終端等你回答」的按鈕項目，按鈕本身的狀態不算提示",
  "notice-list": "通知分頁（位置 D）的版面容器，名稱帶 notice 但裝的是通知頁內容，不是提示字",
  "notice-pane": "通知分頁（位置 D）右側內容窗格的版面容器，裝通知詳情，不是提示字",
  "pv-count": "照片檢視器的「第幾張」計數，role=status 只為了讓讀屏聽到，不是提示",
  "term-remote-state": "遠端終端畫面上的狀態蓋板，鋪滿終端區（inset 0）疊在終端畫面上，共用元件會蓋住或撐開終端畫面，不換",
  "term-view-loading": "終端畫面左上角的「讀取更早的內容」小標籤，絕對定位疊在終端畫面上，共用元件會蓋住或撐開終端畫面",
  "term-wait-cover": "等對方回信時整片疊在終端畫面上的蓋板（inset 0、不擋點擊），裡面那一行是 term-wait-note；蓋板外殼不是提示",
  "term-wait-note": "疊在終端畫面最上緣的「等對方回信」一行，絕對定位貼著終端畫面上緣，共用元件會撐開終端畫面或把畫面往下推",
  "toast": "右下角小視窗（位置 F）那一頁自己的版面；F 已走共用出口（#4474）",
  "toast-body": "右下角小視窗（位置 F）內文區的版面；F 已走共用出口（#4474）",
  "toast-page": "透明小視窗頁（toast、setup-progress）的 html 標記，themes/skin-boot.js 靠它跳過塗底色，不能改名",
  "tone-err": "名單上遠端更新鈕的失敗色，按鈕狀態不算提示",
  "tone-warn": "終端清單每一列的授權狀態字色（狀態點一類），跟 tone-ok 成對，不是提示字",
  "ttab-notice": "左側頁籤列「通知」分頁的按鈕，是頁籤不是提示",
  "typing": "對話底部狀態列（位置 C）的根節點，由共用的 bar-status 承載，不是另一種提示",
  "typing-warn": "對話底部狀態列（位置 C）的警告底色，是 bar-status 的顯示類別，共用出口本身",
})
export const ALLOW_CLASSES = Object.freeze(new Set([
  ...Object.keys(NOT_HINT_CLASSES),
  'asn-status', 'k-busy', 'k-ok', 'k-warn', 'k-fail', 'k-empty', 'k-unreadable',
  'asn-note', 'asn-note-info', 'asn-note-warn', 'asn-note-banner', 'asn-note-text', 'asn-note-action',
  'asn-confirm',
  'asn-hover-tip',
  'asn-why',
]))
const ALLOW_RE = { test: n => ALLOW_CLASSES.has(n) }
const SCAN_EXT = new Set(['.html', '.js', '.mjs', '.css'])
const SKIP_DIRS = new Set(['vendor', 'node_modules'])
const TOKEN = /^[A-Za-z_][\w-]*$/
const HINT_ROLE = /\brole\s*=\s*["'](?:status|alert|note)["']|:role\s*=\s*(?:"[^"]*['`](?:status|alert|note)['`]|'[^']*["`](?:status|alert|note)["`])/

// 下面每個函式回傳 [{ n: class 名稱, pos: 在原文裡的位置 }]。位置用來去重：同一處被好幾關抓到只算一次，
// 所以「用處數」＝class 真的出現在 class 位置的次數（註解、一般字串、一般字眼都不算）
const blank = s => ' '.repeat(s.length)   // 同長度換成空白，位置不位移
const blankComments = (text, ext) => (ext === '.js' || ext === '.mjs' ? stripSlashComments(text, { htmlInStrings: true }) : stripHtmlComments(text))
const words = (s, off = 0) => [...s.matchAll(/\S+/g)].filter(m => TOKEN.test(m[0])).map(m => ({ n: m[0], pos: off + m.index }))
// :class 的運算式：取引號字串（拆空白）與物件寫法的鍵
const exprTokens = (e, off = 0) => {
  const out = []
  for (const m of e.matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)) out.push(...words(m[1] ?? m[2] ?? m[3] ?? '', off + m.index + 1))
  for (const m of e.matchAll(/[{,]\s*([A-Za-z_][\w-]*)\s*:/g)) out.push({ n: m[1], pos: off + m.index + m[0].search(/[A-Za-z_]/) })
  return out
}
const ATTR = /(?:^|[\s"'`])(:|v-bind:)?class\s*=\s*(?:"([^"]*)"|'([^']*)')/g
const attrClasses = (tag, off = 0) => {
  const out = []
  for (const m of tag.matchAll(ATTR)) {
    const val = m[2] ?? m[3] ?? ''
    const start = off + m.index + m[0].length - 1 - val.length
    if (m[1]) out.push(...exprTokens(val, start))
    else {
      for (const i of val.matchAll(/\$\{([^}]*)\}/g)) out.push(...exprTokens(i[1], start + i.index + 2))   // 模板字串的 ${} 插值裡的運算式
      out.push(...words(val.replace(/\{\{[\s\S]*?\}\}/g, blank).replace(/\$\{[^}]*\}/g, blank), start))
    }
  }
  return out
}

// 從 i 開始取一個運算式（到同一層的 , ; ) ] } 或換行為止；括號與字串內的不算）。給 class: / className = / setAttribute('class', …) 後面用
const exprAfter = (text, i) => {
  let depth = 0
  let j = i
  for (; j < text.length; j++) {
    const c = text[j]
    if (c === '"' || c === "'" || c === '`') {
      for (j++; j < text.length && text[j] !== c; j++) if (text[j] === '\\') j++
      continue
    }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) break; depth-- }
    else if (depth === 0 && (c === ',' || c === ';' || c === '\n')) break
  }
  return text.slice(i, j)
}
// class 出現的上下文：class: x、className = x、className += x、setAttribute('class', x)
// （HTML 的 class="…" 屬性另外由 attrClasses 處理，這裡不放，免得把同一個標籤裡別的屬性也當成運算式）
const CLASS_CTX = /(?<![\w-])class\s*:\s*|(?<![\w-])className\s*\+?=(?!=)\s*|\bsetAttribute\(\s*(['"`])class\1\s*,\s*/g

/**
 * 一段檔案內容裡的提示類 class（已去掉白名單），連同每個 class 在 class 位置上出現的次數：Map(class → 次數)。
 * ext 是副檔名（含點）。同一個位置被好幾關抓到只算一次；註解、一般字串、屬性名、role="note" 本身都不是 class 位置，不算。
 */
export function scanTextCounts(text, ext, opts = {}) {
  if (ext !== '.css') text = blankComments(text, ext)
  const re = opts.re ?? HINT_RE            // 預設是提示類名稱；呼叫端可傳入自己的名稱規則重用同一支掃描
  const roleAny = opts.roleAny !== false   // 預設 role 元素上的 class 不管名字都算；傳 false 就只看名稱
  const occ = new Map()   // class → Set(位置)
  // 結尾是 - 的是動態拼接的前綴（例如 'tone-' + 種類），不是完整的 class 名稱
  const put = (n, pos, any) => {
    if (ALLOW_RE.test(n) || n.endsWith('-') || !(any || re.test(n))) return
    if (!occ.has(n)) occ.set(n, new Set())
    occ.get(n).add(pos)
  }
  const keep = ({ n, pos }) => put(n, pos, false)
  const keepAny = ({ n, pos }) => put(n, pos, roleAny)
  const scanCss = (src, off) => {
    const css = src.replace(/\/\*[\s\S]*?\*\//g, blank)
    for (const h of css.matchAll(/([^{}]+)\{/g)) for (const m of h[1].matchAll(/\.([A-Za-z_][\w-]*)/g)) keep({ n: m[1], pos: off + h.index + m.index + 1 })
  }
  const done = () => new Map([...occ].map(([n, s]) => [n, s.size]))
  if (ext === '.css') { scanCss(text, 0); return done() }
  // .html 裡的 <style> 區塊：當 CSS 掃
  for (const s of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) scanCss(s[1], s.index + s[0].indexOf('>') + 1)
  // 一般 class 屬性（含 :class 運算式、字串裡跳脫的 class=\"…\"；跳脫換成同長度的空白＋引號，位置不位移）
  for (const t of attrClasses(text)) keep(t)
  for (const t of attrClasses(text.replace(/\\(["'])/g, ' $1'))) keep(t)
  // class 出現的上下文後面的運算式：class: [...] 陣列、三元、className = / +=、setAttribute('class', …)，裡面帶引號的字串與物件鍵都算
  for (const m of text.matchAll(CLASS_CTX)) { const at = m.index + m[0].length; for (const t of exprTokens(exprAfter(text, at), at)) keep(t) }
  for (const m of text.matchAll(/\bclassList\.(?:add|remove|toggle|replace)\(([^)]*)\)/g)) {
    const base = m.index + m[0].indexOf('(') + 1
    for (const s of m[1].matchAll(/['"`]([^'"`]*)['"`]/g)) for (const t of words(s[1], base + s.index + 1)) keep(t)
  }
  // role=status／alert／note 的元素：不管名字，掛的 class 都算（role 本身不是 class，不算次數）
  // 標籤比對要認得引號：屬性值裡的 > 不算標籤結束（例如 v-if="a > 1"）
  for (const t of text.matchAll(/<[A-Za-z][\w-]*\b(?:"[^"]*"|'[^']*'|[^<>"'])*>/g)) {
    if (HINT_ROLE.test(t[0])) for (const x of attrClasses(t[0], t.index)) keepAny(x)
  }
  return done()
}

export const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? (SKIP_DIRS.has(e.name) ? [] : walk(path.join(dir, e.name))) : SCAN_EXT.has(path.extname(e.name)) ? [path.join(dir, e.name)] : [])

// 一段檔案內容裡每個 class 的「用處數」＝它在 class 位置上出現的次數，直接用掃描器的結果（不另外寫一份比對）。
// 註解、一般字串、屬性名（st.voice.note）、role="note" 都不算
const countUses = (text, ext, opts) => scanTextCounts(text, ext, opts)

/**
 * 掃一批來源：entries 是 [{ rel: 相對 app 的路徑（用 /）, text: 內容 }]。
 * 回傳 { files, classes: Map(class → 排序後的檔案清單), uses: Map(class → 總用處數，只算掃得到那個 class 的檔) }。
 * 本機的檔與 git 某個提交上的檔共用這一支，base 與 head 的次數才是同一把尺。
 */
function scanSources(entries, opts) {
  const classes = new Map()
  const uses = new Map()
  const byFile = new Map()
  for (const { rel, text } of entries) {
    for (const [n, c] of countUses(text, path.extname(rel), opts)) {
      if (!classes.has(n)) { classes.set(n, new Set()); byFile.set(n, new Map()) }
      classes.get(n).add(rel)
      byFile.get(n).set(rel, c)
      uses.set(n, (uses.get(n) ?? 0) + c)
    }
  }
  const byName = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)
  return {
    files: entries.length,
    classes: new Map([...classes].sort(byName).map(([k, v]) => [k, [...v].sort()])),
    uses: new Map([...uses].sort(byName)),
    byFile,
  }
}

/** 掃 app/ui：回傳 { files: 掃到的檔案數, classes: Map(class → 排序後的檔案清單，相對 app、用 /), uses: Map(class → 總用處數) } */
export function scanUi(asnRoot, opts) {
  const files = walk(path.join(asnRoot, 'ui'))
  return scanSources(files.map(f => ({ rel: path.relative(asnRoot, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') })), opts)
}
