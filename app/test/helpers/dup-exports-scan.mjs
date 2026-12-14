// 找「同一個名字在兩個以上的檔都 export」的畫面程式（#2773）：給同名匯出守門（test/tools/dup-exports-guard.test.mjs）用。
// 為什麼要有：dup-fns-guard 只比「整支函式逐位元相同／換名後相同／結構相同」，同名但內容不同的（fmtTokens 在兩個檔各一份、行為不同）、
// 常數（POLL_MS、NAME_MAX…）都不在它的範圍內；同一個名字在兩處各寫一份，搜名字的人找到哪一份都可能是錯的。
// 範圍：app/ui 底下每支 .mjs／.js。算「宣告在這個檔」的匯出：
//   - `export function／async function／function*／const／let／var／class 名字`
//   - `export const A = 1, B = 2`：逗號多宣告每個名字都算（只切最外層的逗號：括號、中括號、大括號、字串、樣板字串、註解、正規表示式裡的不切）
//   - `export { 名字, 本名 as 別名 }`（別名才是對外的名字；後面接 `from` 的是轉手匯出，不算——同一個東西換個檔再丟出去不是另寫一份；別名叫 default 的不算）
// `export default`、`export *`、`export const { a, b } = …` 這類沒有單一名字的不算。
import fs from 'node:fs'
import path from 'node:path'

const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist'])
const UI_DIRS = ['ui']
const DECL = /^export\s+(?:async\s+)?(function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm
const LIST = /^export\s*\{([^}]*)\}(\s*from\s*['"][^'"]+['"])?/gm
const IDENT = /[A-Za-z_$][\w$]*/y
// 換行時語句還沒結束：上一個記號是這些運算符（`a =\n b`、`a,\n b`），或下一行以這些開頭（`, b`、`.then()`、`? x : y`）
const PREV_CONTINUES = ',=+-*/%&|?:<>'
const NEXT_CONTINUES = ',.?:|&'
// 這些記號後面的 `/` 是正規表示式的開頭，其餘（運算元後面）是除號
const REGEX_AFTER = '(,=:[!&|?{};+-*%<>~^'

/** dir 底下每支 .mjs／.js（略過 node_modules、vendor、dist）累加進 out；現成匯出索引（export-index.mjs）也用它 */
export function walk(dir, out) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(full, out)
    } else if (/\.(mjs|js)$/.test(e.name)) out.push(full)
  }
  return out
}

// 下面幾個小函式都是「從 i 這個位置跳過一段」，回傳跳過之後的位置
function skipLine(t, i) { while (i < t.length && t[i] !== '\n') i++; return i }
function skipBlock(t, i) { const e = t.indexOf('*/', i + 2); return e < 0 ? t.length : e + 2 }
function skipString(t, i) {   // t[i] 是引號；字串裡不會有沒跳脫的換行，碰到就停（避免認錯引號時一路吞到檔尾）
  const q = t[i]
  i++
  while (i < t.length && t[i] !== q && t[i] !== '\n') i += t[i] === '\\' ? 2 : 1
  return t[i] === q ? i + 1 : i
}
function skipTemplate(t, i) {   // t[i] 是反引號；`${ … }` 裡面可以再有字串、樣板字串
  i++
  while (i < t.length && t[i] !== '`') {
    if (t[i] === '\\') i += 2
    else if (t[i] === '$' && t[i + 1] === '{') i = skipInterpolation(t, i + 2)
    else i++
  }
  return i + 1
}
function skipInterpolation(t, i) {
  let depth = 1
  while (i < t.length && depth > 0) {
    const c = t[i]
    if (c === "'" || c === '"') i = skipString(t, i)
    else if (c === '`') i = skipTemplate(t, i)
    else { if (c === '{') depth++; else if (c === '}') depth--; i++ }
  }
  return i
}
function skipRegex(t, i) {   // t[i] 是開頭的 `/`；中括號裡的 `/` 不算結尾
  let inClass = false
  i++
  while (i < t.length && t[i] !== '\n') {
    const c = t[i]
    if (c === '\\') i++
    else if (c === '[') inClass = true
    else if (c === ']') inClass = false
    else if (c === '/' && !inClass) { i++; break }
    i++
  }
  while (i < t.length && /[a-z]/.test(t[i])) i++   // 旗標
  return i
}
/** 從 i 起跳過空白與註解，回傳下一個有意義的字元的位置 */
function nextSig(t, i) {
  while (i < t.length) {
    if (/\s/.test(t[i])) i++
    else if (t[i] === '/' && t[i + 1] === '/') i = skipLine(t, i)
    else if (t[i] === '/' && t[i + 1] === '*') i = skipBlock(t, i)
    else break
  }
  return i
}

/** `export const 第一個名字` 後面接著的逗號多宣告（`, B = 2, C = 3`）的名字；from 是第一個名字結尾的位置 */
function laterDeclarators(t, from) {
  const names = []
  let depth = 0, prev = '=', i = from   // prev：上一個有意義的字元（'x' 代表運算元）
  while (i < t.length) {
    const c = t[i]
    if (c === '/' && t[i + 1] === '/') { i = skipLine(t, i); continue }
    if (c === '/' && t[i + 1] === '*') { i = skipBlock(t, i); continue }
    if (c === '\n') {
      if (depth === 0 && !PREV_CONTINUES.includes(prev) && !NEXT_CONTINUES.includes(t[nextSig(t, i)] ?? ' ')) break   // 語句結束（沒寫分號的寫法）
      i++
    } else if (/\s/.test(c)) i++
    else if (c === "'" || c === '"') { i = skipString(t, i); prev = 'x' }
    else if (c === '`') { i = skipTemplate(t, i); prev = 'x' }
    else if (c === '/') {
      if (REGEX_AFTER.includes(prev)) { i = skipRegex(t, i); prev = 'x' } else { prev = '/'; i++ }   // 運算元後面的 `/` 是除號   // 運算元後面的 `/` 是除號
    } else if ('([{'.includes(c)) { depth++; prev = c; i++ }
    else if (')]}'.includes(c)) { if (--depth < 0) break; prev = c; i++ }
    else if (c === ';' && depth === 0) break
    else if (c === ',' && depth === 0) {
      const j = nextSig(t, i + 1)
      IDENT.lastIndex = j
      const m = IDENT.exec(t)   // 逗號後面不是名字（`, { a } = obj` 解構）就不算
      if (m) { names.push(m[0]); i = j + m[0].length; prev = 'x' } else { i++; prev = ',' }
    } else { prev = /[\w$]/.test(c) ? 'x' : c; i++ }
  }
  return names
}

/**
 * 一個檔的文字裡「宣告在這個檔」的匯出：[{ name, kind, index, local }]（可能同名出現兩次，要不重複請用 exportedNames）。
 * kind＝function／const／let／var／class，清單寫法 `export { a as b }` 是 list（local＝本名 a）；
 * index＝宣告那一行開頭在「換行統一成 \n 之後」的文字裡的位置（呼叫端要拿位置去切文字，先自己統一換行再傳進來）。
 */
export function exportedDecls(text) {
  const t = text.replace(/\r\n/g, '\n')
  const out = []
  for (const m of t.matchAll(DECL)) {
    const kind = m[1].replace('*', '')
    out.push({ name: m[2], kind, index: m.index, local: m[2] })
    if (kind === 'const' || kind === 'let' || kind === 'var') for (const n of laterDeclarators(t, m.index + m[0].length)) out.push({ name: n, kind, index: m.index, local: n })
  }
  for (const m of t.matchAll(LIST)) {
    if (m[2]) continue   // `export { x } from './y'`：轉手匯出
    for (const part of m[1].split(',')) {
      const [local, alias = local] = part.trim().split(/\s+as\s+/).map(s => s.trim())
      if (alias && alias !== 'default') out.push({ name: alias, kind: 'list', index: m.index, local })   // `export { x as default }`：default 不是一個名字
    }
  }
  return out
}

/** 一個檔的文字裡「宣告在這個檔」的匯出名字（不重複） */
export function exportedNames(text) {
  return new Set(exportedDecls(text).map(d => d.name))
}

/** 名字 → 匯出它的檔（相對 root，用 /，排序）；只留兩個以上的檔都匯出的 */
export function duplicateExports(root) {
  const byName = new Map()
  let scanned = 0
  for (const dir of UI_DIRS) {
    for (const file of walk(path.join(root, dir), [])) {
      scanned += 1
      const rel = path.relative(root, file).split(path.sep).join('/')
      for (const n of exportedNames(fs.readFileSync(file, 'utf8'))) {
        if (!byName.has(n)) byName.set(n, [])
        byName.get(n).push(rel)
      }
    }
  }
  const out = {}
  // 名字用碼位排序（不依語系）：Windows 與 Linux 重寫清單時順序一樣，不會有順序雜訊
  for (const [name, files] of [...byName].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (files.length >= 2) out[name] = { copies: files.length, files: files.sort() }
  }
  Object.defineProperty(out, 'scanned', { value: scanned, enumerable: false })
  return out
}

/** 這一次的掃描結果跟基準比：新增的名字、變多的份數、變少的、已經消失的 */
export function diffExports(now, base) {
  const fresh = [], grew = [], shrunk = []
  const show = (n, g) => `${n}（${g.copies} 份）：${g.files.join('、')}`
  for (const [n, g] of Object.entries(now)) {
    if (!(n in base)) fresh.push(show(n, g))
    else if (g.copies > base[n].copies) grew.push(`${show(n, g)}（原本 ${base[n].copies} 份）`)
    else if (g.copies < base[n].copies) shrunk.push(n)
  }
  const gone = Object.keys(base).filter(n => !(n in now))
  return { fresh, grew, shrunk, gone }
}

/** 合成之後同步清單：只留還在、而且沒有變多的，內容換成現況（只會往下改） */
export function syncExports(now, base) {
  const next = {}
  for (const [n, g] of Object.entries(now)) if (n in base && g.copies <= base[n].copies) next[n] = g
  return next
}
