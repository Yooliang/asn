import { BARE_URL } from './bare-url.mjs'
import { literalAt } from './literal-names.mjs'
import { emo, esc, keepsLetters } from './text.mjs'
import { cutText } from '../core/value.mjs'

const MAX_LEN = 60000
const CACHE_MAX = 400
const MAX_DEPTH = 6
const MAX_CELLS = 20000
const DOC_BUDGET_MS = 2000

export const MD_TAGS = {
  p: [], br: [], hr: [], strong: [], em: [], del: [], code: [], pre: ['class'],
  h1: [], h2: [], h3: [], h4: [], h5: [], h6: [],
  ul: [], ol: ['start'], li: [], blockquote: [],
  table: [], thead: [], tbody: [], tr: [], th: ['class'], td: ['class'],
  a: ['href', 'rel'], div: ['class'], span: ['class', 'title'],
}
const CLASS_OK = /^(md-tablewrap|md-code|emo|al-l|al-c|al-r)$/
const HREF_OK = /^(?:https?:\/\/[^\s<>"'`\\]+|mailto:[^\s<>"'`\\]+)$/i

const PUNCT = '\\`*_{}[]()#+-.!~|>:<"\'&/$%^=,;?@'
const CELL_BREAK = /^<br ?\/?>/i
const LATIN = /[A-Za-z0-9]/
const STAR_AS_IS = /^[：:、，,。；;)）」』】\]]|[、，,；;(（「『【\[]$/
const GLOB_STAR = /^(?:\/|\.\w)|\/$/
const isWord = c => !!c && /[\p{L}\p{N}]/u.test(c)

function linkOf(url) {
  url = String(url ?? '').trim()
  return HREF_OK.test(url) && url.length <= 2000 ? url : null
}
const aTag = (url, inner) => `<a href="${esc(url)}" rel="noopener noreferrer nofollow">${inner}</a>`
let docMode = false, faces = {}
const DOC_SEGMENT_MAX = 10000
const textOut = s => (docMode ? esc(s) : emo(s, faces)).replace(/\r?\n/g, '<br>')
let cellsLeft = 0, deadline = Infinity
const spend = cells => {
  cellsLeft -= cells
  if (cellsLeft < 0 || Date.now() > deadline) throw new RangeError('內容太多，改用純文字')
}

const AT_URL = new RegExp(`^${BARE_URL.source}`, 'i')
const AT_WWW = new RegExp(`^${BARE_URL.source.replace('https?:\\/\\/', 'www\\.(?=[a-z0-9-]+\\.[a-z]{2})')}`, 'i')
const NOT_BEFORE_URL = /[A-Za-z0-9_]/
const NOT_BEFORE_WWW = /[A-Za-z0-9.@/_-]/

function trimUrl(u) {
  const open = u.split('(').length - 1
  let close = u.split(')').length - 1, end = u.length
  while (end > 0 && /[.,;:!?'")]/.test(u[end - 1])) {
    if (u[end - 1] === ')') {
      if (open >= close) break
      close--
    }
    end--
  }
  return u.slice(0, end)
}

const LINK = /^\[((?:\\.|[^\]\\])*)\]\(\s*(?!\s)(<[^>\s]*>|(?:[^\s()]|\([^\s()]*\)|\()*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/
const NOT_SHOWN = /^(?:["']|<?(?:javascript|data|vbscript):)/i
const TITLE_ONLY_LINK = /^\[((?:\\.|[^\]\\])*)\]\(\s+(?:"[^"]*"|'[^']*')\s*\)/

function inline(s, depth = 0, inCell = false) {
  spend(0)
  if (depth > MAX_DEPTH || (docMode && s.length > DOC_SEGMENT_MAX)) return textOut(s)
  let out = '', buf = '', i = 0, nextClose = -2, nextParen = -2
  const dead = new Set()
  const flush = () => { if (buf) { out += textOut(buf); buf = '' } }
  const n = s.length
  while (i < n) {
    const c = s[i]
    const name = literalAt(s, i)
    if (name) { flush(); out += esc(name); i += name.length; continue }
    if (c === '\\' && i + 1 < n && PUNCT.includes(s[i + 1])) { buf += s[i + 1]; i += 2; continue }
    if (c === '`') {
      let j = i; while (s[j] === '`') j++
      const run = s.slice(i, j)
      const close = s.indexOf(run, j)
      let k = close
      while (k !== -1 && s[k + run.length] === '`') k = s.indexOf(run, k + run.length + 1)   // 結尾反引號不能更長
      if (k !== -1 && k > j) {
        flush()
        out += `<code>${esc(s.slice(j, k).replace(/\n/g, ' ').replace(/^ (.*\S.*) $/, '$1'))}</code>`
        i = k + run.length; continue
      }
      buf += run; i = j; continue
    }
    if (inCell && c === '<') {
      const br = CELL_BREAK.exec(s.slice(i, i + 7))
      if (br) { flush(); out += '<br>'; i += br[0].length; continue }
    }
    if (c === '[') {
      if (nextClose < i && nextClose !== -1) {
        nextClose = -1
        let run = 0
        for (let j = i + 1; j < n; j++) {
          if (s[j] === ']' && run % 2 === 0) { nextClose = j; break }
          run = s[j] === '\\' ? run + 1 : 0
        }
      }
      if (nextParen < i && nextParen !== -1) nextParen = s.indexOf(')', i)
      const head = nextClose !== -1 && nextClose - i < 4000 && s[nextClose + 1] === '(' && nextParen !== -1 && nextParen - i < 4000 ? s.slice(i, i + 4000) : ''
      const m = head && (LINK.exec(head) || TITLE_ONLY_LINK.exec(head))
      if (m) {
        const url = linkOf((m[2] ?? '').replace(/^<|>$/g, ''))
        if (!url && /[^\x21-\x7e]/.test(m[2] ?? '')) { buf += c; i++; continue }
        if (!url && m[2] && !docMode && !NOT_SHOWN.test(m[2])) {
          flush()
          out += `[${inline(m[1], depth + 1, inCell)}]${esc(m[0].slice(m[1].length + 2))}`
          i += m[0].length; continue
        }
        if (url && s[i - 1] === '!' && s[i - 2] !== '\\') buf = buf.slice(0, -1)
        flush()
        out += url ? aTag(url, m[1].trim() ? inline(m[1], depth + 1, inCell) : esc(url)) : inline(m[1], depth + 1, inCell)
        i += m[0].length; continue
      }
    }
    // <https://…> 自動連結（其他尖括號一律當文字）
    if (c === '<') {
      const m = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(s.slice(i, i + 2100))
      if (m && linkOf(m[1])) { flush(); out += aTag(m[1], esc(m[1])); i += m[0].length; continue }
    }
    if ((c === 'h' || c === 'H') && !NOT_BEFORE_URL.test(s[i - 1] ?? '')) {
      const m = AT_URL.exec(s.slice(i, i + 2100))
      if (m) {
        const u = trimUrl(m[0])
        if (u.length > 8 && linkOf(u)) { flush(); out += aTag(u, esc(u)); i += u.length; continue }
      }
    }
    if ((c === 'w' || c === 'W') && !NOT_BEFORE_WWW.test(s[i - 1] ?? '')) {
      const m = AT_WWW.exec(s.slice(i, i + 2100))
      const u = m && trimUrl(m[0])
      if (u && linkOf(`https://${u}`)) { flush(); out += aTag(`https://${u}`, esc(u)); i += u.length; continue }
    }
    if (c === '*' || c === '_' || c === '~') {
      const rest = s.slice(i)
      let m, tag
      const tryKind = (kind, re, openOk) => {
        if (m || !openOk || dead.has(c + kind)) return
        m = re.exec(rest)
        if (m) tag = kind
        else dead.add(c + kind)
      }
      if (c === '~') tryKind('del', /^~~(?=\S)([\s\S]*?\S)~~/, s.startsWith('~~', i) && /\S/.test(s[i + 2] ?? ''))
      else {
        const q = c === '*' ? '\\*' : '_'
        const wordOk = c === '*' || !isWord(s[i - 1])
        if (wordOk) {
          tryKind('strong+em', new RegExp(`^${q}${q}${q}(?=[^\\s${q}])([\\s\\S]*?[^\\s${q}])${q}${q}${q}`),
            s.startsWith(c.repeat(3), i) && !!s[i + 3] && !/\s/.test(s[i + 3]) && s[i + 3] !== c)
          tryKind('strong', new RegExp(`^${q}${q}(?=\\S)([\\s\\S]*?\\S)${q}${q}`),
            s.startsWith(c.repeat(2), i) && /\S/.test(s[i + 2] ?? ''))
          tryKind('em', new RegExp(`^${q}(?=[^\\s${q}])([\\s\\S]*?[^\\s${q}])${q}(?!${q})`),
            !!s[i + 1] && !/\s/.test(s[i + 1]) && s[i + 1] !== c && !(LATIN.test(s[i - 1] ?? '') && LATIN.test(s[i + 1])))
          if (m && c === '_' && isWord(s[i + m[0].length])) m = null
          if (m && c === '*' && tag === 'em' && (/\d/.test((s[i - 1] ?? '') + (s[i + m[0].length] ?? '')) || STAR_AS_IS.test(m[1]))) m = null
          if (m && c === '*' && GLOB_STAR.test(m[1])) m = null
        }
      }
      if (m && tag) {
        flush()
        const inner = inline(m[1], depth + 1, inCell)
        out += tag === 'strong+em' ? `<strong><em>${inner}</em></strong>` : `<${tag}>${inner}</${tag}>`
        i += m[0].length; continue
      }
    }
    buf += c; i++
  }
  flush()
  return out
}

// ---- 區塊 ----
// 下面每一條判斷對任何長度的行都要只掃一遍（改寫法前想清楚，太慢會卡住畫面）
const FENCE_MARK = /^ {0,3}(`{3,}|~{3,})/
const HR = /^ {0,3}([-*_])(?: *\1){2,} *$/
const HEAD_MARK = /^ {0,3}(#{1,6})[ \t]+/
const LINE_SEP = /[\p{Zl}\p{Zp}]/u
const QUOTE = /^ {0,3}>(?!=?\d)(?!\s?[._\-/wo]*<(?![a-z/!]))\s?/i
const ULI = /^(\s*)[-*+][ \t]+(?![ \t])(.*)$/
const OLI = /^(\s*)(\d{1,9})[.)][ \t]+(?![ \t])(.*)$/
const SEP = /^\|?\s*:?-+:?(?:\s*\|\s*:?-+:?)*(?:\s*\|)?$/
const indentOf = l => (/^\s*/.exec(l.replace(/\t/g, '    '))[0].length)
const isSep = line => SEP.test(line.trim())

const LANG_INFO = /^[\w+#.:/-]*(?:\s+(?:\{.*\}|[\w-]+=.*))?$/
function fenceOf(line) {
  const m = FENCE_MARK.exec(line)
  return m && !line.includes('`', m[0].length) ? { mark: m[1], info: line.slice(m[0].length).trim() } : null
}

const trimGapEnd = (s, end) => { while (end > 0 && (s[end - 1] === ' ' || s[end - 1] === '\t')) end--; return end }
// 標題行 → { level, text }；不是回 null。結尾的空白與「空白＋一串 #」不算內文
function headingOf(line) {
  const m = HEAD_MARK.exec(line)
  if (!m || LINE_SEP.test(line)) return null
  const rest = line.slice(m[0].length)
  const end = trimGapEnd(rest, rest.length)
  let hash = end
  while (hash > 0 && rest[hash - 1] === '#') hash--
  const before = trimGapEnd(rest, hash)
  return { level: m[1].length, text: rest.slice(0, hash < end && before < hash ? before : end) }
}

const HALF_BAR = c => c === '|'
const ANY_BAR = c => c === '|' || c === '\uFF5C'
function cells(line, loose = false, BAR = ANY_BAR) {
  let t = line.trim()
  if (BAR(t[0])) t = t.slice(1)
  if (BAR(t.at(-1)) && t.at(-2) !== '\\') t = t.slice(0, -1)
  const out = []; let cur = ''
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '\\' && BAR(t[i + 1])) { cur += t[i + 1]; i++ }
    else if (t[i] === '`') {
      const j = t.indexOf('`', i + 1)
      if (j > -1) { cur += t.slice(i, j + 1).replace(/\\(?=[|\uFF5C])/g, (m, k, code) => (BAR(code[k + 1]) ? '' : m)); i = j } else cur += t[i]
    } else if (BAR(t[i]) && loose && (BAR(t[i - 1]) || BAR(t[i + 1]))) cur += t[i]
    else if (BAR(t[i])) { out.push(cur.trim()); cur = '' }
    else cur += t[i]
  }
  out.push(cur.trim())
  return out
}
const isBlockStart = l => !!fenceOf(l) || HR.test(l) || !!headingOf(l) || QUOTE.test(l) || ULI.test(l) || OLI.test(l)
const hasBar = l => l.includes('|') || l.includes('\uFF5C')
const LOOSE_SEP = /^[:：]?[-－]+[:：]?$/
const looseRow = l => (l.trim() && hasBar(l) && !isBlockStart(l) ? cells(l, true) : null)
function looseTable(lines, i) {
  const head = looseRow(lines[i])
  if (!head || head.length < 2 || head.every(c => LOOSE_SEP.test(c))) return null
  const rows = []
  let k = i + 1
  for (let r; k < lines.length && (r = looseRow(lines[k])) && r.length === head.length; k++) if (!r.every(c => LOOSE_SEP.test(c))) rows.push(r)
  return rows.length ? { head, rows, end: k } : null
}
const gfmRow = (line, half, n) => {
  const row = half && line.includes('|') ? cells(line, false, HALF_BAR) : null
  if (row?.length === n) return row
  const any = cells(line)
  return row && any.length !== n ? row : any
}
const fitRow = (row, n) => (row.length > n ? [...row.slice(0, n - 1), row.slice(n - 1).join(' | ').replace(/(?: \| *)+$/, '')] : row)
const gfmTableAt = (lines, i) => hasBar(lines[i]) && i + 1 < lines.length && lines[i + 1].includes('-') && isSep(lines[i + 1])
const tableHtml = (head, rows, al = []) => {
  const cell = (tag, t, k) => `<${tag}${al[k] ? ` class="${al[k]}"` : ''}>${inline(t, 0, true)}</${tag}>`
  spend(head.length)
  let html = `<div class="md-tablewrap"><table><thead><tr>${head.map((t, k) => cell('th', t, k)).join('')}</tr></thead><tbody>`
  for (const r of rows) { spend(head.length); html += `<tr>${head.map((_, k) => cell('td', r[k] ?? '', k)).join('')}</tr>` }
  return `${html}</tbody></table></div>`
}

function blocks(lines, depth, tight) {
  const out = []
  let i = 0, paraEnd = -1
  const para = text => (tight ? inline(text, 0) : `<p>${inline(text, 0)}</p>`)
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    if (depth > MAX_DEPTH) { out.push(para(lines.slice(i).join('\n').trim())); break }
    const fence = fenceOf(line)
    if (fence) {
      const { mark, info } = fence
      const body = LANG_INFO.test(info) ? [] : [info]
      i++
      while (i < lines.length && !(lines[i].trim().startsWith(mark) && /^[`~]+\s*$/.test(lines[i].trim()))) body.push(lines[i++])
      i++
      out.push(`<pre class="md-code"><code>${esc(body.length ? body.join('\n') : info)}</code></pre>`)
      continue
    }
    if (HR.test(line)) { out.push('<hr>'); i++; continue }
    const heading = headingOf(line)
    if (heading) { out.push(`<h${heading.level}>${inline(heading.text)}</h${heading.level}>`); i++; continue }
    if (QUOTE.test(line)) {
      const q = []
      while (i < lines.length && lines[i].trim() && (QUOTE.test(lines[i]) || (q.length && !isBlockStart(lines[i])))) q.push(lines[i++].replace(QUOTE, ''))
      out.push(`<blockquote>${blocks(q, depth + 1, false)}</blockquote>`)
      continue
    }
    if (gfmTableAt(lines, i)) {
      const sep = cells(lines[i + 1]), half = cells(line, false, HALF_BAR).length === sep.length, head = half ? cells(line, false, HALF_BAR) : cells(line)
      if (head.length === sep.length) {
        const al = sep.map(c => (c.startsWith(':') && c.endsWith(':') ? 'al-c' : c.endsWith(':') ? 'al-r' : c.startsWith(':') ? 'al-l' : ''))
        const rows = []
        i += 2
        while (i < lines.length && lines[i].trim() && hasBar(lines[i])) rows.push(fitRow(gfmRow(lines[i++], half, head.length), head.length))
        out.push(tableHtml(head, rows, al))
        continue
      }
    }
    const loose = looseTable(lines, i)
    if (loose) { out.push(tableHtml(loose.head, loose.rows)); i = loose.end; continue }
    // 清單（含巢狀）：同縮排的同類標記為一個清單，更深縮排的行歸給上一項
    if (ULI.test(line) || OLI.test(line)) {
      const first = ULI.exec(line) || OLI.exec(line)
      const base = indentOf(first[1]), ordered = !ULI.test(line)
      const items = []
      // 這一行是不是同一個清單的下一項：同類標記、縮排差不超過一格
      const sibling = l => {
        const m = ordered ? OLI.exec(l) : ULI.exec(l)
        return m && indentOf(m[1]) <= base + 1 && indentOf(m[1]) >= base - 1 ? m : null
      }
      // 從 from 往下，第一個有字的行若是這個清單的下一項，回它的位置，否則 -1。
      // 分隔線（* * *、- - -、- ---）長得像清單項，但外層一向先把它當分隔線，這裡也不能吞掉，不然空行後的分隔線會變成一項
      const nextItemAfterBlank = from => {
        let k = from
        while (k < lines.length && !lines[k].trim()) k++
        return k < lines.length && !HR.test(lines[k]) && sibling(lines[k]) ? k : -1
      }
      while (i < lines.length) {
        const l = lines[i]
        const mm = sibling(l)
        if (mm) {
          items.push({ head: ordered ? mm[3] : mm[2], rest: [], n: ordered ? Number(mm[2]) : 0 })
          i++
        } else if (l.trim() === '' && nextItemAfterBlank(i + 1) > -1) {
          // 空行之後緊接著同類型、同縮排的下一項：還是同一個清單（AI 常用空行隔開編號項，#3209）；
          // 空行之後是別的東西（不縮排的段落、別種清單、分隔線）就照舊結束，那之後的項目是新的清單
          i = nextItemAfterBlank(i + 1)
        } else if (items.length && (l.trim() === '' ? (i + 1 < lines.length && lines[i + 1].trim() && indentOf(lines[i + 1]) > base) : indentOf(l) > base)) {
          items[items.length - 1].rest.push(l); i++
        } else break
      }
      const strip = rest => { const ind = Math.min(...rest.filter(x => x.trim()).map(indentOf), 1e9); return rest.map(x => x.replace(/\t/g, '    ').slice(Math.min(ind, indentOf(x)))) }
      const liOf = it => {
        const inner = it.rest.length ? blocks([it.head, ...strip(it.rest)], depth + 1, true) : inline(it.head)
        return `<li>${ordered ? inner : inner.replace(/^\[([ xX])\] /, (all, mark) => (mark === ' ' ? '☐ ' : '☑ '))}</li>`
      }
      if (!ordered) out.push(`<ul>${items.map(liOf).join('')}</ul>`)
      else {
        const lazyOnes = items.every(it => it.n === 1)
        let run = [], start = items[0].n
        const flushRun = () => { if (run.length) out.push(`<ol${start === 1 ? '' : ` start="${start}"`}>${run.map(liOf).join('')}</ol>`); run = [] }
        for (const it of items) {
          if (run.length && !lazyOnes && it.n !== start + run.length) { flushRun(); start = it.n }
          run.push(it)
        }
        flushRun()
      }
      continue
    }
    const p = [line]
    i++
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i]) && !gfmTableAt(lines, i) && !looseTable(lines, i)) p.push(lines[i++])
    if (tight && paraEnd === out.length) out.push('<br><br>')
    paraEnd = out.push(para(p.map(x => x.trimEnd()).join('\n')))
  }
  return out.join('')
}

// ---- 白名單淨化 ----
// 輸出只應含 MD_TAGS 的標籤與其白名單屬性；屬性值：class 限固定名稱、href 限 http(s)／mailto、rel 固定、title 只出現在 emo 的 span。
// 不合 → 回 null，呼叫端退回純文字。
export function sanitize(html) {
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z-]+="[^"<>]*")*)\s*(\/?)>/g
  const stripped = html.replace(re, (all, close, name, attrs) => {
    name = name.toLowerCase()
    const allowed = MD_TAGS[name]
    if (!allowed) return '\u0000'
    if (close && attrs.trim()) return '\u0000'
    const ar = /\s+([a-zA-Z-]+)="([^"]*)"/g
    let a
    while ((a = ar.exec(attrs))) {
      const [, k, v] = a
      if (!allowed.includes(k.toLowerCase())) return '\u0000'
      if (k === 'class' && !v.split(' ').every(x => CLASS_OK.test(x))) return '\u0000'
      if (k === 'rel' && v !== 'noopener noreferrer nofollow') return '\u0000'
      if (k === 'href' && !HREF_OK.test(v.replace(/&amp;/g, '&'))) return '\u0000'
      if (k.toLowerCase() === 'start' && !/^\d{1,9}$/.test(v)) return '\u0000'
    }
    return ''
  })
  // 剩下的文字裡不可再有未跳脫的 < 或 >（跳脫過的文字只會有 &lt; &gt;）、也不可有被標記的違規
  return /[<>\u0000]/.test(stripped) ? null : html
}

const cache = new Map()
export function renderMarkdown(src, { ai = false } = {}) {
  const text = String(src ?? ''), key = `${ai ? 'ai' : ''}|${text}`
  const hit = cache.get(key)
  if (hit !== undefined) { cache.delete(key); cache.set(key, hit); return hit }
  let html
  faces = { ai, asIs: keepsLetters(text, ai) }
  if (text.length > MAX_LEN) html = textOut(text)
  else {
    cellsLeft = MAX_CELLS
    try { html = sanitize(blocks(text.replace(/\r\n?/g, '\n').split('\n'), 0, false)) } catch { html = null }
    if (html == null) html = textOut(text)
  }
  cache.set(key, html)
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
  return html
}

// 檔案內容（文件預覽，#3000）轉安全的 HTML：和訊息同一套渲染與淨化，但不受聊天的 MAX_LEN 限制（大小由呼叫端限）、不進快取。
// 超過 DOC_SEGMENT_MAX 字的單一段落原樣顯示；整份排版超過 budgetMs 就整份原樣顯示：很長的內容會讓文件預覽卡住畫面
export function renderDocument(src, budgetMs = DOC_BUDGET_MS) {
  const text = String(src ?? '').replace(/\r\n?/g, '\n')
  docMode = true
  cellsLeft = MAX_CELLS
  deadline = Date.now() + budgetMs
  try {
    return sanitize(blocks(text.split('\n'), 0, false)) ?? textOut(text)
  } catch {
    return textOut(text)
  } finally {
    docMode = false
    deadline = Infinity
  }
}

// 外層點擊處理：點到 <a href> 就擋下預設導覽、交給 open(url)（系統瀏覽器）。回傳是否處理了。
export function handleLinkClick(ev, open) {
  const a = ev?.target?.closest?.('a[href]')
  if (!a) return false
  ev.preventDefault?.()
  const url = a.getAttribute('href') || ''
  if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) { try { open(url) } catch { console.warn('[ASN]', 'open link failed') } }
  return true
}

const PLAIN_BLOCK = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'tr', 'br', 'hr'])
const PLAIN_ENTITY = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' }
const PLAIN_SOURCE = 600
const odd = (text, mark) => (text.split(mark).length - 1) % 2 === 1
const closeCut = text => {
  let s = text.trimEnd().replace(/…$/, '').trimEnd().replace(/\[([^\][]*)\]\([^()\s]*$/, '$1')
  if (s.match(/`+/g)?.length % 2) s = s.replace(/`+$/, '').trimEnd()
  if (odd(s, '```')) s += '\n```'
  else if (odd(s.replaceAll('```', ''), '`')) s += '`'
  const bold = t => odd(t.replace(/```[^]*?```|`[^`]*`/g, ''), '**')
  if (!bold(s)) return s
  s = s.replace(/\*+$/, '').trimEnd()
  return bold(s) ? `${s}**` : s
}
export function markdownPlainText(src, opts) {
  const text = String(src ?? '')
  const more = /…\s*$/.test(text)
  const from = more || opts?.cut || text.length > PLAIN_SOURCE ? closeCut(cutText(text, PLAIN_SOURCE)) : text
  const stack = []
  let out = ''
  for (const m of renderMarkdown(from, opts).matchAll(/<(\/?)([a-z][a-z0-9]*)[^>]*>|([^<]+)/g)) {
    if (m[3] !== undefined) { out += m[3]; continue }
    const close = m[1] === '/', tag = m[2]
    if (!close && (tag === 'ol' || tag === 'ul')) stack.push({ tag, n: Number(/ start="(\d+)"/.exec(m[0])?.[1] ?? 1) - 1 })
    else if (close && (tag === 'ol' || tag === 'ul')) { stack.pop(); out += ' ' }
    else if (!close && tag === 'li') { const top = stack.at(-1); out += top?.tag === 'ol' ? ` ${++top.n}. ` : ' ' }
    else if (PLAIN_BLOCK.has(tag) || (!close && (tag === 'td' || tag === 'th'))) out += ' '
  }
  const plain = out.replace(/&(?:lt|gt|quot|amp);|&#39;/g, e => PLAIN_ENTITY[e]).replace(/\s+/g, ' ').trim()
  return plain ? plain + (more ? '…' : '') : text.replace(/\s+/g, ' ').trim()
}

const CODE_SPAN = /(^|[^`])((`+)[^`](?:[^]*?[^`])??\3)(?!`)/g
const DASH_CELL = '\\s*(?::?-{2,}:?|:-:?|-:)\\s*'
const RULE_ROW = new RegExp(`\\|?${DASH_CELL}(?:\\|${DASH_CELL})+\\|?|\\|${DASH_CELL}\\||\\|(?::?-:?\\|){2,}`, 'g')
const RULE_ROW_CUT = /\|(?:\s?:?-|:?|\s?\|\s?:?)-[\s:|-]*$/
const BAR = /\\?\|/g
const dropBars = (t, last = Infinity) => {
  const at = [...t.matchAll(BAR)].filter(m => m[0] === '|').map(m => m.index).slice(-last)
  return t.replace(BAR, (bar, i) => (at.includes(i) ? ' ' : bar))
}
function flatTables(t, cut) {
  const row = new RegExp(RULE_ROW).exec(t), at = row?.index ?? (cut ? t.search(RULE_ROW_CUT) : -1)
  if (at < 0) return t
  const rule = row?.[0] ?? '', whole = rule && !(cut && at + rule.length === t.length)
  const cols = rule.match(/-+/g)?.length, head = whole ? (rule.startsWith('|') ? cols + 1 : cols - 1) : Infinity
  return `${dropBars(t.slice(0, at), head)} ${dropBars(t.slice(at).replace(RULE_ROW, ' ').replace(cut ? RULE_ROW_CUT : /$^/, ' '))}`
}
export function flatMarkdownText(src, { ai, cut = false } = {}) {
  const raw = String(src ?? '').replace(/\s+/g, ' ').trim(), more = raw.endsWith('…')
  const text = cutText(more ? raw.slice(0, -1) : raw, PLAIN_SOURCE).trim(), half = cut || more || raw.length > PLAIN_SOURCE
  const codes = []
  const hide = code => `\0${codes.push(code) - 1}\0`
  let t = text.replaceAll('\0', '').replace(CODE_SPAN, (all, before, code) => before + hide(code))
  if (half) t = t.replace(/`+$/, '').replace(/(`+)([^`]*)$/, (all, tick, rest) => hide(`${tick}${rest.trim()}${tick}`))
  t = flatTables(t.replace(/(^|\s)(?:#{1,6}|\*{3,})(?=\s)/g, '$1'), half)
  if (half) t = t.replace(/(^|\s)#{1,6}$/, '')
  while (codes.length) {
    const code = codes.pop()
    t = t.replace(`\0${codes.length}\0`, () => code)
  }
  return markdownPlainText(`${t.trim() ? t : text}${more ? '…' : ''}`, { ai, cut: half })
}
