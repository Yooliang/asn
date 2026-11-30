// 名字當鍵守門（#2479）用的去註解工具。回傳值一律和原文等長、換行保留（行號不變）；字串內容原樣保留，
// 因為有些規則要看字串裡的東西（樣板字串組出來的鍵、SQL 片段）。Rust 的去註解用 hint-registry-scan.mjs 那一支，不在這裡另寫。

const blank = s => s.replace(/[^\n]/g, ' ')
// 前一個有意義的字是這些，接下來的 / 是正規式字面的開頭，不是除號
const REGEX_AFTER_CHAR = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^'])
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'delete', 'void', 'throw', 'new', 'in', 'of', 'else', 'do', 'yield', 'await'])

// 一般引號字串的結尾（含收尾引號）；沒收尾就停在行尾，避免一個落單的引號吃掉整個檔
const quotedEnd = (text, i) => {
  const q = text[i]
  let j = i + 1
  while (j < text.length && text[j] !== q && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1
  return text[j] === q ? j + 1 : Math.min(j, text.length)
}
// 樣板字串的一段：從 from 掃到收尾的 ` 或下一個 ${
const templatePart = (text, from) => {
  let j = from
  while (j < text.length) {
    if (text[j] === '\\') { j += 2; continue }
    if (text[j] === '`') return { end: j + 1, open: false }
    if (text[j] === '$' && text[j + 1] === '{') return { end: j + 2, open: true }
    j++
  }
  return { end: text.length, open: false }
}
// 正規式字面的結尾；同一行沒有收尾就回 -1（當成除號）
const regexEnd = (text, i) => {
  let inClass = false
  for (let j = i + 1; j < text.length && text[j] !== '\n'; j++) {
    const c = text[j]
    if (c === '\\') j++
    else if (inClass) { if (c === ']') inClass = false }
    else if (c === '[') inClass = true
    else if (c === '/') return j + 1
  }
  return -1
}

/** JS／TS／Kotlin 去註解。regex=false 時不認正規式字面（Kotlin） */
export function stripSlashComments(text, { regex = true } = {}) {
  let out = ''
  let i = 0
  let last = ''
  let word = ''
  const templates = []   // 每一層 ${ } 裡還沒收的大括號數
  const keep = (end, mark) => { out += text.slice(i, end); i = end; last = mark; word = '' }
  const drop = end => { out += blank(text.slice(i, end)); i = end }
  const template = () => {
    const p = templatePart(text, i + 1)
    if (p.open) templates.push(0)
    keep(p.end, p.open ? '{' : ')')
  }
  while (i < text.length) {
    const c = text[i]
    const n = text[i + 1]
    if (c === '/' && n === '/') { const j = text.indexOf('\n', i); drop(j < 0 ? text.length : j) }
    else if (c === '/' && n === '*') { const j = text.indexOf('*/', i + 2); drop(j < 0 ? text.length : j + 2) }
    else if (c === '"' || c === "'") keep(quotedEnd(text, i), ')')
    else if (c === '`') template()
    else if (c === '}' && templates.length && templates.at(-1) === 0) { templates.pop(); template() }
    else if (c === '/' && regex && (REGEX_AFTER_CHAR.has(last) || REGEX_AFTER_WORD.has(word))) {
      const end = regexEnd(text, i)
      if (end < 0) keep(i + 1, '/')
      else keep(end, ')')
    } else if (/[A-Za-z_$]/.test(c)) {
      const w = /[\w$]+/y
      w.lastIndex = i
      const found = w.exec(text)[0]
      out += found; i += found.length; last = 'a'; word = found
    } else {
      if (templates.length && (c === '{' || c === '}')) templates[templates.length - 1] += c === '{' ? 1 : -1
      out += c; i++
      if (!/\s/.test(c)) { last = c; word = '' }
    }
  }
  return out
}

/** SQL 去註解（-- 與 /* *\/）。單引號字串原樣保留；$$ 函式本體是程式，照樣去註解 */
export function stripSqlComments(text) {
  let out = ''
  let i = 0
  while (i < text.length) {
    const c = text[i]
    const n = text[i + 1]
    let end = i + 1
    let drop = false
    if (c === '-' && n === '-') { const j = text.indexOf('\n', i); end = j < 0 ? text.length : j; drop = true }
    else if (c === '/' && n === '*') { const j = text.indexOf('*/', i + 2); end = j < 0 ? text.length : j + 2; drop = true }
    else if (c === "'") { const j = text.indexOf("'", i + 1); end = j < 0 ? text.length : j + 1 }
    out += drop ? blank(text.slice(i, end)) : text.slice(i, end)
    i = end
  }
  return out
}

/** HTML：清掉 <!-- -->，<script> 區塊裡再照 JS 去註解；標籤屬性裡的運算式原樣保留 */
export function stripHtmlComments(text) {
  const noHtml = text.replace(/<!--[\s\S]*?-->/g, blank)
  return noHtml.replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi, (_, open, body, close) => open + stripSlashComments(body) + close)
}
