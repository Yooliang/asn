// 提示類 class 掃描（#2425）：給 test/ui/hint-classes.test.mjs 用。掃 ui 底下的 html／js／mjs／css，
// 找出「名稱像提示」或「掛在 role=status／alert／note 元素上」的 class。規範見 docs/畫面規範.md〈四之一、訊息與提示的位置〉。
import fs from 'node:fs'
import path from 'node:path'
import { stripHtmlComments, stripSlashComments } from './name-key-strip.mjs'

export const HINT_RE = /(?:^|-)(note|hint|err|error|warn|warning|why|tip|notice|banner|toast)s?(?:$|-)/
export const NOT_HINT_CLASSES = Object.freeze({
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
  "asn-notice-feed": "通知分頁（位置 D）清單的版面容器，名稱帶 notice 但裝的是通知頁內容，不是提示字",
  "asn-notice-detail": "通知分頁（位置 D）右側內容窗格的版面容器，裝通知詳情，不是提示字",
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
export const ALLOW_RE = { test: n => ALLOW_CLASSES.has(n) }
export const SCAN_EXT = new Set(['.html', '.js', '.mjs', '.css'])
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
  const re = opts.re ?? HINT_RE            // 預設是提示類名稱；#2425 提示清單守門傳入自己的名稱規則（.sys、.typing…）重用同一支掃描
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

/** 一段檔案內容裡的提示類 class（已去掉白名單）。ext 是副檔名（含點）。 */
export const scanText = (text, ext) => new Set(scanTextCounts(text, ext).keys())

export const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? (SKIP_DIRS.has(e.name) ? [] : walk(path.join(dir, e.name))) : SCAN_EXT.has(path.extname(e.name)) ? [path.join(dir, e.name)] : [])

// 一段檔案內容裡每個 class 的「用處數」＝它在 class 位置上出現的次數，直接用掃描器的結果（不另外寫一份比對）。
// 註解、一般字串、屬性名（st.voice.note）、role="note" 都不算
export const countUses = (text, ext, opts) => scanTextCounts(text, ext, opts)

/**
 * 掃一批來源：entries 是 [{ rel: 相對 app 的路徑（用 /）, text: 內容 }]。
 * 回傳 { files, classes: Map(class → 排序後的檔案清單), uses: Map(class → 總用處數，只算掃得到那個 class 的檔) }。
 * 本機的檔與 git 某個提交上的檔共用這一支，base 與 head 的次數才是同一把尺。
 */
export function scanSources(entries, opts) {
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

// 要掃的檔：副檔名在清單內、路徑裡沒有 vendor／node_modules
export const isScanPath = p => SCAN_EXT.has(path.extname(p)) && !p.split('/').some(s => SKIP_DIRS.has(s))

/** 掃 git 某個提交上的 app/ui（不碰工作樹）。gitShow(路徑) 讀該提交上的檔，gitList() 回傳該提交上 app/ui 底下的全部路徑（從 repo 根算）。 */
export function scanUiAt(gitList, gitShow) {
  const entries = gitList()
    .filter(isScanPath)
    .map(p => ({ rel: p.replace(/^app\//, ''), text: gitShow(p) }))
  return scanSources(entries)
}

// ── 同一張 PR 裡的搬家（#2425）──────────────────────────────────────
// 搬進 ui/parts/ 的基準那一列要有註記（放在基準檔的 moved 對照表）：{ "note": "搬家帶進共用元件、待換", "from": "來源檔" }。
// 之後換成 AsnStatus 時，那一列連註記一起清掉
export const MOVE_NOTE = '搬家帶進共用元件、待換'
export const PARTS_PREFIX = 'ui/parts/'
export const moveKey = (cls, file) => `${cls}（${file}）`

/**
 * 同一張 PR 裡的搬家比對（純函式）。
 *  baseGolden／headGolden：基準檔內容 { classes: {class: [檔…]}, moved?: {"class（檔）": { note, from }} }
 *  baseUses／headUses：base 與 head 實際掃到的各 class 總用處數（Map 或物件）
 *  baseByFile／headByFile：各 class 在每個檔的用處數（class → { 檔: 次數 }，Map 或物件）；次數都只數 class 位置
 * 一個 class 在 head 基準多記了檔（＝新增）時，要同時符合：
 *  1. 總用處數不增加（headUses ≤ baseUses）
 *  2. 檔案數：不在 ui/parts/ 的，只准一對一換檔（總檔案數不增）；目的地在 ui/parts/ 的，總檔案數最多多一個
 *  3. 目的地在 ui/parts/ 的，moved 要有註記文字，並寫明來源檔（from，必須是 base 上這個 class 記著的檔）；
 *     來源檔的用處數減少量（base 減 head）至少等於目的地新增的用處數
 * 另外：新 class 一律紅（extra）；moved 的註記必須對得上基準裡真的記著的 class／檔（orphanNote）；
 * base 上已有註記、檔還在，註記不准偷刪（droppedNote）。
 * 回傳各種違規的清單，全空才算過。
 */
export function evaluateMoves({ baseGolden, headGolden, baseUses, headUses, baseByFile, headByFile }) {
  const num = (u, k) => (u instanceof Map ? u.get(k) : u?.[k])
  const fileUse = (m, k, f) => { const c = m instanceof Map ? m.get(k) : m?.[k]; return (c instanceof Map ? c.get(f) : c?.[f]) ?? 0 }
  const bc = baseGolden.classes; const hc = headGolden.classes
  const bm = baseGolden.moved ?? {}; const hm = headGolden.moved ?? {}
  const out = { extra: [], moreFiles: [], usesGrew: [], missingNote: [], noFrom: [], badSource: [], orphanNote: [], droppedNote: [] }
  for (const [k, files] of Object.entries(hc)) {
    if (!(k in bc)) { out.extra.push(k); continue }
    const added = files.filter(f => !bc[k].includes(f))
    if (added.length === 0) continue
    const excess = files.length - bc[k].length
    const partsAdded = added.filter(f => f.startsWith(PARTS_PREFIX))
    if (excess > 1 || (excess === 1 && partsAdded.length === 0)) out.moreFiles.push(...added.map(f => moveKey(k, f)))
    const b = num(baseUses, k); const h = num(headUses, k)
    if (!Number.isFinite(b) || !Number.isFinite(h)) out.usesGrew.push(`${k}（讀不到用處數：base ${b}、head ${h}）`)
    else if (h > b) out.usesGrew.push(`${k}（${b} → ${h}）`)
    for (const f of partsAdded) {
      const key = moveKey(k, f); const e = hm[key]
      if (e?.note !== MOVE_NOTE) { out.missingNote.push(key); continue }
      // from 可以是一個檔（字串），也可以是幾個檔（陣列，#1763 C7a：電腦與手機兩邊的設備列合進同一個元件，來源有兩個檔）；幾個來源的減少量加總要不少於新增量
      const froms = Array.isArray(e.from) ? e.from : [e.from]
      if (froms.length === 0 || froms.some(x => typeof x !== 'string' || !x) || new Set(froms).size !== froms.length) { out.noFrom.push(key); continue }
      const gain = fileUse(headByFile, k, f) - fileUse(baseByFile, k, f)
      const badFrom = froms.find(x => !bc[k].includes(x) || x === f)
      const drops = froms.map(x => fileUse(baseByFile, k, x) - fileUse(headByFile, k, x))
      const drop = drops.reduce((a, b) => a + b, 0)
      const fromText = froms.join('、')
      const idle = froms.find((x, i) => drops[i] <= 0)
      if (badFrom) out.badSource.push(`${key}（來源 ${badFrom} 不是 base 上這個 class 記著的檔）`)
      else if (gain <= 0) out.badSource.push(`${key}（目的地 ${f} 沒有新增用處）`)
      else if (idle) out.badSource.push(`${key}（來源 ${idle} 沒有減少）`)
      else if (drop < gain) out.badSource.push(`${key}（來源 ${fromText} 減少 ${drop} 處，少於新增的 ${gain} 處）`)
    }
  }
  for (const [k, files] of Object.entries(hc)) {
    if (!(k in bc)) continue
    const dests = files.filter(f => !bc[k].includes(f) && f.startsWith(PARTS_PREFIX))
      .map(f => ({ f, e: hm[moveKey(k, f)] }))
      .filter(({ e }) => e?.note === MOVE_NOTE)
      .map(({ f, e }) => ({ f, froms: [...new Set(Array.isArray(e.from) ? e.from : [e.from])], gain: fileUse(headByFile, k, f) - fileUse(baseByFile, k, f) }))
      .filter(({ froms, gain }) => gain > 0 && froms.length > 0 && froms.every(x => typeof x === 'string' && x && bc[k].includes(x)))
    const seen = new Set()
    for (const start of dests) {
      if (seen.has(start)) continue
      const group = []
      const queue = [start]
      seen.add(start)
      while (queue.length) {
        const dest = queue.shift()
        group.push(dest)
        for (const other of dests) {
          if (seen.has(other) || !other.froms.some(x => dest.froms.includes(x))) continue
          seen.add(other)
          queue.push(other)
        }
      }
      if (group.length < 2) continue
      const sources = [...new Set(group.flatMap(({ froms }) => froms))]
      const dropOf = new Map(sources.map(x => [x, Math.max(0, fileUse(baseByFile, k, x) - fileUse(headByFile, k, x))]))
      const gain = group.reduce((a, dest) => a + dest.gain, 0)
      const drop = [...dropOf.values()].reduce((a, b) => a + b, 0)
      const nodeCount = group.length + sources.length + 2
      const sink = nodeCount - 1
      const capacity = Array.from({ length: nodeCount }, () => Array(nodeCount).fill(0))
      group.forEach((dest, i) => {
        capacity[0][i + 1] = dest.gain
        for (const x of dest.froms) capacity[i + 1][group.length + 1 + sources.indexOf(x)] = gain + drop + 1
      })
      sources.forEach((x, i) => { capacity[group.length + 1 + i][sink] = dropOf.get(x) })
      let allocated = 0
      for (;;) {
        const previous = Array(nodeCount).fill(-1)
        previous[0] = 0
        const waiting = [0]
        while (waiting.length && previous[sink] < 0) {
          const at = waiting.shift()
          for (let next = 0; next < nodeCount; next++) {
            if (previous[next] >= 0 || capacity[at][next] <= 0) continue
            previous[next] = at
            waiting.push(next)
          }
        }
        if (previous[sink] < 0) break
        let amount = Infinity
        for (let at = sink; at !== 0; at = previous[at]) amount = Math.min(amount, capacity[previous[at]][at])
        for (let at = sink; at !== 0; at = previous[at]) {
          capacity[previous[at]][at] -= amount
          capacity[at][previous[at]] += amount
        }
        allocated += amount
      }
      if (allocated >= gain) continue
      const reached = Array(nodeCount).fill(false)
      reached[0] = true
      const waiting = [0]
      while (waiting.length) {
        const at = waiting.shift()
        for (let next = 0; next < nodeCount; next++) {
          if (reached[next] || capacity[at][next] <= 0) continue
          reached[next] = true
          waiting.push(next)
        }
      }
      const shortDests = group.filter((_, i) => reached[i + 1])
      const shortSources = sources.filter((_, i) => reached[group.length + 1 + i])
      const shortGain = shortDests.reduce((a, dest) => a + dest.gain, 0)
      const shortDrop = shortSources.reduce((a, x) => a + dropOf.get(x), 0)
      out.badSource.push(`${k}（${shortDests.map(({ f }) => f).join('、')} 合計新增 ${shortGain} 處，來源 ${shortSources.join('、')} 合計只減少 ${shortDrop} 處）`)
    }
  }
  for (const [key, e] of Object.entries(hm)) {
    const m = /^(.+)（(.+)）$/.exec(key)
    if (!m || !hc[m[1]]?.includes(m[2]) || e?.note !== MOVE_NOTE) out.orphanNote.push(key)
  }
  for (const key of Object.keys(bm)) {
    const m = /^(.+)（(.+)）$/.exec(key)
    if (m && hc[m[1]]?.includes(m[2]) && !(key in hm)) out.droppedNote.push(key)
  }
  for (const v of Object.values(out)) v.sort()
  return out
}

export function withScanned(baseGolden, rawBaseScan) {
  const classes = { ...baseGolden.classes }
  for (const [name, files] of withoutPaired(rawBaseScan, baseGolden.paired).byFile) if (files.size) classes[name] = [...new Set([...(classes[name] ?? []), ...files.keys()])].sort()
  return { ...baseGolden, classes }
}

export const PAIRED_NOTE = '手機與窄版共用同一份 ⋯ 選單元件（#3498 第 4 步）'
export const PAIRED_ALLOWED = Object.freeze({
  file: 'ui/parts/phone-frame.mjs',
  with: 'ui/parts/phone-frame.mjs',
  classes: Object.freeze([]),
})
export const pairedAllowedKeys = () => PAIRED_ALLOWED.classes.map(c => moveKey(c, PAIRED_ALLOWED.file)).sort()
const splitKey = key => { const m = /^(.+)（(.+)）$/.exec(key); return m ? { cls: m[1], file: m[2] } : null }

export function pairedProblems({ golden, foundClasses }) {
  const out = { notAllowed: [], badNote: [], unknownClass: [], notUsed: [], phoneGone: [] }
  const allowed = new Set(pairedAllowedKeys())
  for (const [key, e] of Object.entries(golden.paired ?? {})) {
    const k = splitKey(key)
    if (!k || !allowed.has(key)) { out.notAllowed.push(key); continue }
    if (e?.note !== PAIRED_NOTE || e?.with !== PAIRED_ALLOWED.with) out.badNote.push(key)
    if (!golden.classes[k.cls]) out.unknownClass.push(key)
    const files = (foundClasses instanceof Map ? foundClasses.get(k.cls) : foundClasses?.[k.cls]) ?? []
    if (!files.includes(k.file)) out.notUsed.push(key)
    if (!files.includes(PAIRED_ALLOWED.with)) out.phoneGone.push(key)
  }
  for (const v of Object.values(out)) v.sort()
  return out
}

export function withoutPaired(scan, paired = {}) {
  const uses = new Map(scan.uses)
  const byFile = new Map([...scan.byFile].map(([cls, files]) => [cls, new Map(files)]))
  for (const key of Object.keys(paired)) {
    const k = splitKey(key)
    const n = k ? byFile.get(k.cls)?.get(k.file) ?? 0 : 0
    if (!n) continue
    uses.set(k.cls, (uses.get(k.cls) ?? 0) - n)
    byFile.get(k.cls).delete(k.file)
  }
  return { ...scan, uses, byFile }
}
