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

/** JS／TS／Kotlin 去註解。regex=false 時不認正規式字面（Kotlin）；htmlInStrings=true 時，字串（引號或樣板字串）同一段裡自己收尾的 <!-- --> 也換成空白，跨字串或跨到程式本身的 <!-- 不動；maskLiterals 把字串／樣板／正規式內容換成底線，給 'blank' 換成空白（正規式旗標也一併空白），分隔符與 ${} 裡的程式保留 */
export function stripSlashComments(text, { regex = true, htmlInStrings = false, maskLiterals = false } = {}) {
  let out = ''
  let i = 0
  let last = ''
  let word = ''
  const templates = []   // 每一層 ${ } 裡還沒收的大括號數
  const keep = (end, mark, chunk = text.slice(i, end)) => { out += chunk; i = end; last = mark; word = '' }
  const drop = end => { out += blank(text.slice(i, end)); i = end }
  const htmlOf = end => (htmlInStrings ? stripXmlComments(text.slice(i, end)) : undefined)
  const masked = (chunk, head, tail) => (maskLiterals
    ? chunk.slice(0, head) + chunk.slice(head, chunk.length - tail).replace(/[^\n]/g, maskLiterals === 'blank' ? ' ' : '_') + chunk.slice(chunk.length - tail)
    : chunk)
  const quoted = () => {
    const end = quotedEnd(text, i)
    const chunk = htmlOf(end) ?? text.slice(i, end)
    keep(end, ')', masked(chunk, 1, chunk.length > 1 && chunk.at(-1) === text[i] ? 1 : 0))
  }
  const template = () => {
    const p = templatePart(text, i + 1)
    if (p.open) templates.push(0)
    const chunk = htmlOf(p.end) ?? text.slice(i, p.end)
    keep(p.end, p.open ? '{' : ')', masked(chunk, 1, p.open ? 2 : chunk.length > 1 && chunk.at(-1) === '`' ? 1 : 0))
  }
  while (i < text.length) {
    const c = text[i]
    const n = text[i + 1]
    if (c === '/' && n === '/') { const j = text.indexOf('\n', i); drop(j < 0 ? text.length : j) }
    else if (c === '/' && n === '*') { const j = text.indexOf('*/', i + 2); drop(j < 0 ? text.length : j + 2) }
    else if (c === '"' || c === "'") quoted()
    else if (c === '`') template()
    else if (c === '}' && templates.length && templates.at(-1) === 0) { templates.pop(); template() }
    else if (c === '/' && regex && (REGEX_AFTER_CHAR.has(last) || REGEX_AFTER_WORD.has(word))) {
      const end = regexEnd(text, i)
      if (end < 0) keep(i + 1, '/')
      else if (maskLiterals === 'blank') {
        let flagged = end
        while (/[a-z]/.test(text[flagged] ?? '')) flagged++
        keep(flagged, ')', `0${' '.repeat(flagged - i - 1)}`)
      } else keep(end, ')', masked(text.slice(i, end), 1, 1))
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

const DOLLAR_TAG = /(?<![\w$])\$(?:[A-Za-z_]\w*)?\$/y
// 從 i 開始的 $tag$ … $tag$：回 { tag, close: 收尾標籤的位置 }；不是或沒收尾回 null
const dollarQuoted = (text, i) => {
  DOLLAR_TAG.lastIndex = i
  const tag = DOLLAR_TAG.exec(text)?.[0]
  const close = tag ? text.indexOf(tag, i + tag.length) : -1
  return close < 0 ? null : { tag, close }
}

/**
 * SQL 去註解（-- 與 /* *\/）。單引號字串、雙引號識別字原樣保留；$tag$ 裡面多半是函式本體，照樣去註解，
 * 但範圍只到收尾標籤（裡面的註解符號吃不到標籤後面）
 */
export function stripSqlComments(text) {
  let out = ''
  let i = 0
  while (i < text.length) {
    const c = text[i]
    const n = text[i + 1]
    const quoted = c === '$' ? dollarQuoted(text, i) : null
    if (quoted) {
      const { tag, close } = quoted
      out += tag + stripSqlComments(text.slice(i + tag.length, close)) + tag
      i = close + tag.length
      continue
    }
    let end = i + 1
    let drop = false
    if (c === '-' && n === '-') { const j = text.indexOf('\n', i); end = j < 0 ? text.length : j; drop = true }
    else if (c === '/' && n === '*') { const j = text.indexOf('*/', i + 2); end = j < 0 ? text.length : j + 2; drop = true }
    else if (c === "'" || c === '"') { const j = text.indexOf(c, i + 1); end = j < 0 ? text.length : j + 1 }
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

export function stripCssComments(text) {
  let out = ''
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (c === '/' && text[i + 1] === '*') {
      const j = text.indexOf('*/', i + 2)
      const end = j < 0 ? text.length : j + 2
      out += blank(text.slice(i, end))
      i = end
    } else if (c === '"' || c === "'") {
      const end = quotedEnd(text, i)
      out += text.slice(i, end)
      i = end
    } else {
      out += c
      i++
    }
  }
  return out
}

export const stripXmlComments = text => text.replace(/<!--[\s\S]*?-->/g, blank)

export const stripHtmlStyleComments = text =>
  text.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_, open, body, close) => open + stripCssComments(body) + close)

const HASH_WORD_START = new Set([' ', '\t', ';', '|', '&', '('])

function stripHashLine(line, kind) {
  let quote = ''
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === '\\' && quote === '"') i++
      else if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (c === '\\' && kind === 'sh') i++
    else if (c === '#') {
      const prev = line[i - 1] ?? ' '
      const starts = kind === 'sh' ? HASH_WORD_START.has(prev) : kind === 'yml' ? /\s/.test(prev) : true
      if (starts) return line.slice(0, i) + blank(line.slice(i))
    }
  }
  return line
}

export function stripHashComments(text, kind = 'yml') {
  if (kind === 'props' || kind === 'unit') {
    const leaders = kind === 'props' ? '#!' : '#;'
    return text.split('\n').map(line => (leaders.includes(line.trimStart()[0] ?? '') ? blank(line) : line)).join('\n')
  }
  return text.split('\n').map(line => stripHashLine(line, kind)).join('\n')
}
