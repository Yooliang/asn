// 孤兒 class 掃描（#1763 C10）：列出「樣式表（.css）裡定義了、但 app/ui 底下沒有任何畫面程式（.mjs／.js／.html）用到」的 class。純 node。
// 用法：
//   node ci/css-orphans.mjs            列出現況（依樣式表分組，每個 class 一行）
//   node ci/css-orphans.mjs --update   把基準縮成「基準 ∩ 現在的孤兒」：只會刪掉已不是孤兒的，絕不會加新的
//   node ci/css-orphans.mjs --init     第一次建立基準檔（檔案已存在就拒絕；之後要靠 --update 只減不增）
// 守門在 test/ui/css-orphans.test.mjs（棘輪）：多一個孤兒就紅、基準裡有已不是孤兒的也紅，所以基準只會越來越短。
// 基準檔 test/golden/css-orphans-baseline.json 只放 class 名稱。
//
// 判定規則：寧可漏報孤兒，也不要誤報（誤報會讓人刪掉還在用的樣式，漏報只是少刪一個）。
//  1. 「定義」：只看 .css 的選擇器（含逗號、巢狀、@media／@container 裡面的規則）。不算：註解、字串與 url() 內容、屬性選擇器 [..]、
//     @keyframes／@font-face 這類不含選擇器的區塊、宣告值裡的 0.5s、:not(...) 裡的 class（否定不是替它定樣式）。
//  2. 「用到」：class 名稱以整個 token（連續的字母數字 _ -）出現在任何 .mjs／.js／.html 的文字裡就算，不管是 class="…"、:class、classList、
//     querySelector('.x') 或任何字串。token 要整個相等：`m-btn` 不會因為出現 `m-btn-big` 而算用到。
//  3. 註解：只認「整行都是註解」的行（行首 // 、行首 /* … */ 區塊、html 的 <!-- -->），那些行裡出現的名字不算用到。
//     行尾註解、字串裡長得像註解的東西（'//cdn'、'ui/**/*.css'）很難和程式分開，一律當作程式碼（也就是算用到）——這是過度近似，會少報孤兒。
//  4. 動態拼接：'m-' + x、`panel-${k}`、class="tone-{{ k }}" 這種，蒐集「以 - 或 _ 結尾、後面緊接引號或插值」的字串前綴，
//     凡是以該前綴開頭的 class 一律視為用到。這是過度近似（前綴 `m-` 會讓所有 m-* 都算用到），所以只會少報孤兒，不會多報。
//  5. 第三方函式庫在執行時自己加上去的 class（目前只有 xterm.js 的 xterm、xterm-*）：畫面程式看不到名字，一律不算孤兒。要加別的，改下面的 LIBRARY_OWNED。
//  6. 不看 app/ui 以外的地方（Rust 產生的 HTML、測試檔、官網）：這些不是「畫面程式」。vendor、node_modules 資料夾略過。
//  7. 已知限制（下面兩種情況和上面「寧可漏報」相反：會多報孤兒。方向是紅燈、不是靜默，但看到紅燈時**不要直接刪樣式**，先照下面的說明確認它是不是真的沒人用；
//     測試裡各有一支把現在的行為鎖住〔css-orphans.test.mjs「已知限制」〕，哪天修了會紅，到時把測試改成修好後的行為）：
//     (a) 一個檔案裡「行首是 /*、但這一行沒有 */」的行，會被當成區塊註解的開頭，一路吃到下一個 */ 或檔尾，中間的程式都不算用到。
//         真的區塊註解沒問題；會誤判的是多行模板字串裡剛好有一行以 /* 開頭而且沒收尾。影響範圍只有那一個檔案（每個檔案各自判斷），
//         後果是那個檔案後面用到的 class 可能被多報成孤兒。紅燈時先看那個檔案裡有沒有這種字串，不要因為清單上有它就刪樣式。
//     (b) 樣式表裡的 `.sm\:flex` 這類帶跳脫字元的 class，會還原成含冒號的名字 `sm:flex`，但「用到」的 token 只認字母數字 _ -（不含冒號），
//         所以這種名字永遠對不上，一律被當成孤兒。目前 app/ui 沒有這種 class；基準檔也不接受含冒號的名字，所以真的出現時守門會紅。
//         出現時要改這支腳本（讓 token 認得冒號），不要為了過關去刪樣式。
import fs from 'node:fs'
import path from 'node:path'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, root, uiDir } from '../build/lib/root.mjs'

export const BASELINE = path.join(root, 'test', 'golden', 'css-orphans-baseline.json')
export const NOTE = '樣式表裡定義了、卻沒有任何畫面程式用到的 class（孤兒）。只准減少：刪掉樣式或真的用上它之後，把它從這裡拿掉（node ../ci/css-orphans.mjs --update）；新的孤兒不准加進來，請刪掉那條樣式。規則見 ci/css-orphans.mjs 開頭'
const SKIP_DIRS = new Set(['vendor', 'node_modules'])
const USE_EXT = new Set(['.mjs', '.js', '.html'])
// 內容是「規則」的 at-rule：要往裡面找選擇器；其他 at-rule（@keyframes、@font-face、@page…）整個區塊略過
const RULE_AT = /^@(?:media|supports|layer|container|scope|document|-moz-document|starting-style)\b/i
// 第三方函式庫在執行時自己加的 class：樣式表為了蓋掉它們的預設樣式而寫，畫面程式裡不會出現名字，不能當孤兒（見開頭第 5 點）
export const LIBRARY_OWNED = /^xterm(?:-|$)/

// ── 樣式表：取出定義了哪些 class ──────────────────────────────────────────
const ident = /\.(-?(?:[A-Za-z_]|[^\x00-\x7f]|\\.)(?:[\w-]|[^\x00-\x7f]|\\.)*)/g

// 去掉註解，並把字串、url(...) 的內容清成空的（裡面的 { } ; . 都不能影響結構）
function cleanCss(src) {
  let out = ''
  for (let i = 0; i < src.length;) {
    const c = src[i]
    if (c === '/' && src[i + 1] === '*') { const j = src.indexOf('*/', i + 2); i = j < 0 ? src.length : j + 2; out += ' '; continue }
    if (c === '"' || c === "'") {
      let j = i + 1
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1
      out += '""'; i = j + 1; continue
    }
    if (/^url\(\s*[^\s"']/i.test(src.slice(i, i + 12)) && !/[\w-]/.test(src[i - 1] ?? ' ')) {
      const j = src.indexOf(')', i); out += 'url()'; i = j < 0 ? src.length : j + 1; continue
    }
    out += c; i++
  }
  return out
}

// 從 open（一個 {）找到對應的 }；找不到回字串長度
function closeOf(s, open) {
  for (let depth = 0, i = open; i < s.length; i++) {
    if (s[i] === '{') depth++
    else if (s[i] === '}' && --depth === 0) return i
  }
  return s.length
}

// 選擇器裡的 class 名稱（排除屬性選擇器 [..] 與 :not(...) 裡的）
function classesInSelector(prelude) {
  let sel = prelude.replace(/\[[^\]]*\]/g, '')
  for (let at = sel.indexOf(':not('); at >= 0; at = sel.indexOf(':not(')) {
    let depth = 0, j = at + 4
    for (; j < sel.length; j++) { if (sel[j] === '(') depth++; else if (sel[j] === ')' && --depth === 0) break }
    sel = sel.slice(0, at) + ' ' + sel.slice(j + 1)
  }
  return [...sel.matchAll(ident)].map(m => m[1].replace(/\\(.)/g, '$1'))
}

function collectRules(s, from, to, found) {
  let start = from
  for (let i = from; i < to; i++) {
    const c = s[i]
    if (c === ';' || c === '}') start = i + 1
    else if (c === '{') {
      const prelude = s.slice(start, i).trim()
      const close = Math.min(closeOf(s, i), to)
      if (!prelude.startsWith('@')) { for (const n of classesInSelector(prelude)) found.add(n); collectRules(s, i + 1, close, found) }
      else if (RULE_AT.test(prelude)) collectRules(s, i + 1, close, found)
      i = close; start = close + 1
    }
  }
}

/** 一份 .css 文字裡定義了哪些 class：Set(名稱) */
export function definedClasses(cssText) {
  const s = cleanCss(cssText)
  const found = new Set()
  collectRules(s, 0, s.length, found)
  return found
}

// ── 畫面程式：取出哪些名稱算用到 ───────────────────────────────────────────
// 去掉「整行都是註解」的行（行首 //、行首的區塊註解）；html 另外去掉 <!-- … -->。其他一律保留（見開頭第 3 點）
export function dropCommentLines(text, ext = '.mjs') {
  const src = ext === '.html' ? text.replace(/<!--[\s\S]*?-->/g, ' ') : text
  const out = []
  let inBlock = false
  for (let line of src.split(/\r?\n/)) {
    if (inBlock) {
      const end = line.indexOf('*/')
      if (end < 0) continue
      inBlock = false
      line = line.slice(end + 2)
    } else if (/^\s*\/\//.test(line)) continue
    else if (/^\s*\/\*/.test(line)) {
      const end = line.indexOf('*/', line.indexOf('/*') + 2)
      if (end < 0) { inBlock = true; continue }
      line = line.slice(end + 2)
    }
    out.push(line)
  }
  return out.join('\n')
}

const TOKEN = /[\w\u0080-￿-]+/g
// 動態拼接的前綴：以 - 或 _ 結尾，後面緊接引號（'m-' + x）或插值（`panel-${k}`、tone-{{ k }}）
const PREFIX = /([A-Za-z_][\w-]*[-_])(?=\\*['"`]|\$\{|\{\{)/g

/** 一份畫面程式文字的名稱與動態前綴：{ tokens: Set(整個 token), prefixes: Set(前綴) } */
export function usageOf(text, ext = '.mjs') {
  const code = dropCommentLines(text, ext)
  return { tokens: new Set(code.match(TOKEN) ?? []), prefixes: new Set([...code.matchAll(PREFIX)].map(m => m[1])) }
}

const entriesOf = m => (m instanceof Map ? [...m] : Object.entries(m ?? {}))

/**
 * 找孤兒（純函式，不碰檔案）。cssFiles／useFiles 是 { 相對路徑: 檔案文字 }（物件或 Map）；useFiles 的副檔名決定怎麼去註解。
 * 回傳 { defined: Map(class → 排序後的樣式表清單), orphans: Map(class → 樣式表清單，已排序), prefixes: 排序後的動態前綴, savedByPrefix: 因動態前綴而算用到的 class 數 }
 */
export function findOrphans(cssFiles, useFiles) {
  const defined = new Map()
  for (const [rel, text] of entriesOf(cssFiles)) {
    for (const n of definedClasses(text)) defined.set(n, [...(defined.get(n) ?? []), rel])
  }
  const tokens = new Set(), prefixes = new Set()
  for (const [rel, text] of entriesOf(useFiles)) {
    const u = usageOf(text, path.extname(rel))
    u.tokens.forEach(t => tokens.add(t)); u.prefixes.forEach(p => prefixes.add(p))
  }
  const prefixList = [...prefixes].sort()
  const orphans = new Map(); let savedByPrefix = 0
  for (const [n, files] of [...defined].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (tokens.has(n) || LIBRARY_OWNED.test(n)) continue
    if (prefixList.some(p => n.startsWith(p))) { savedByPrefix++; continue }
    orphans.set(n, [...new Set(files)].sort())
  }
  return { defined, orphans, prefixes: prefixList, savedByPrefix }
}

// ── 讀檔 ─────────────────────────────────────────────────────────────────
function walk(dir, rel = '') {
  const out = []
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) out.push(...walk(dir, r)) }
    else out.push(r)
  }
  return out.sort()
}

/** 讀 ui 資料夾：{ css: { 'themes/x.css': 文字 }, uses: { 'lib/y.mjs': 文字 } }（路徑相對 ui、用 /） */
export function readUiFiles(dir = uiDir) {
  const css = {}, uses = {}
  for (const rel of walk(dir)) {
    const ext = path.extname(rel)
    if (ext !== '.css' && !USE_EXT.has(ext)) continue
    ;(ext === '.css' ? css : uses)[rel] = fs.readFileSync(path.join(dir, rel), 'utf8')
  }
  return { css, uses }
}

/** 掃整個 ui：findOrphans 的結果，加上 cssFiles／useFiles 兩個檔案數 */
export function scanOrphans(dir = uiDir) {
  const { css, uses } = readUiFiles(dir)
  return { ...findOrphans(css, uses), cssFiles: Object.keys(css).length, useFiles: Object.keys(uses).length }
}

// ── 基準與比對 ────────────────────────────────────────────────────────────
export function readBaseline(file = BASELINE) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).classes
}

export function baselineText(names) {
  return JSON.stringify({ note: NOTE, classes: [...new Set(names)].sort() }, null, 1) + '\n'
}

/** 棘輪比對：added＝現在是孤兒、基準沒有（新增的無人用 class）；gone＝基準有、現在已不是孤兒（被用了，或樣式已刪） */
export function compareOrphans(baselineNames, orphanNames) {
  const b = new Set(baselineNames), o = new Set(orphanNames)
  return { added: [...o].filter(n => !b.has(n)).sort(), gone: [...b].filter(n => !o.has(n)).sort() }
}

/** --update 的算法：基準 ∩ 現在的孤兒。只會刪掉已不是孤兒的，永遠不會加新名字 */
export const shrinkBaseline = (baselineNames, orphanNames) => { const o = new Set(orphanNames); return baselineNames.filter(n => o.has(n)) }

/** 基準檔有沒有被手改加料：head 基準裡有、base 基準裡沒有的名字（只准刪不准加） */
export const addedSinceBase = (baseNames, headNames) => { const b = new Set(baseNames); return [...new Set(headNames)].filter(n => !b.has(n)).sort() }

// ── 錯誤訊息（守門測試與腳本共用，讓人一看就知道怎麼辦）──────────────────────
export const UPDATE_CMD = 'node ../ci/css-orphans.mjs --update'
export function explainAdded(added, orphans) {
  const lines = added.map(n => `  .${n}（定義在 ${(orphans.get(n) ?? []).join('、')}）`)
  return `這些 class 在樣式表裡定義了，卻沒有任何畫面程式（app/ui 底下的 .mjs／.js／.html）用到。` +
    `處理：把那條樣式刪掉；如果是真的要用，請讓畫面程式實際用上它。不要把它加進 test/golden/css-orphans-baseline.json（基準只准減少）。\n${lines.join('\n')}`
}
export function explainGone(gone) {
  return `基準裡的這些 class 已經不是孤兒了（已經被畫面程式用到，或樣式已經刪掉）。請把它們從 test/golden/css-orphans-baseline.json 拿掉，基準才會變小：` +
    `在 app 資料夾執行 ${UPDATE_CMD}，或手動刪掉那幾行。\n${gone.map(n => `  .${n}`).join('\n')}`
}

// ── 直接執行 ─────────────────────────────────────────────────────────────
function main(argv) {
  const scan = scanOrphans()
  const names = [...scan.orphans.keys()]
  if (argv.includes('--init')) {
    if (fs.existsSync(BASELINE)) { console.error('基準檔已經存在，不能用 --init 重建（只准用 --update 縮小）'); process.exitCode = 1; return }
    writeFileDeep(BASELINE, baselineText(names))
    console.log(`已建立 ${path.relative(process.cwd(), BASELINE)}：${names.length} 個孤兒 class`)
  } else if (argv.includes('--update')) {
    const next = shrinkBaseline(readBaseline(), names)
    writeFileDeep(BASELINE, baselineText(next))
    console.log(`已更新 ${path.relative(process.cwd(), BASELINE)}：${next.length} 個（只會刪掉已不是孤兒的，不會新增）`)
  } else {
    const byFile = new Map()
    for (const [n, files] of scan.orphans) for (const f of files) byFile.set(f, [...(byFile.get(f) ?? []), n])
    for (const [f, ns] of [...byFile].sort()) console.log(`${f}（${ns.length}）\n  ${ns.map(n => `.${n}`).join(' ')}`)
    console.log(`孤兒 class 共 ${names.length} 個（定義共 ${scan.defined.size} 個，樣式表 ${scan.cssFiles} 個、畫面程式 ${scan.useFiles} 個；` +
      `動態前綴 ${scan.prefixes.length} 個，讓 ${scan.savedByPrefix} 個 class 算用到）`)
  }
}

if (isMainScript(import.meta.url)) main(process.argv.slice(2))
