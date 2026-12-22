import { decodePct } from './const-fold-2105.mjs'
import { loadsKitCss } from './kit-css-load.mjs'
import { stripCodeComments } from './js-import-guard-2105.mjs'
export const TOKENS = Object.freeze({ '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' })
const EXACT = new Set(Object.values(TOKENS).map(v => parseFloat(v)))
const SP_NAME = /^--sp-[1-5]$/
const SP_VAR = String.raw`(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*--sp-[1-5][ \t\n\r\f]*(?:,|\))`
const blank = text => text.replace(/[^\n\r\f]/g, ' ')
export const cssTrim = text => text.replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/g, '')
function skipString(text, start) {
  const quote = text[start]
  let i = start + 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') i += text[i + 1] === '\r' && text[i + 2] === '\n' ? 3 : 2
    else if (ch === quote) return i + 1
    else if (ch === '\n' || ch === '\r' || ch === '\f') return i
    else i++
  }
  return text.length
}
function decodeEscape(text, start) {
  let i = start + 1
  if (i >= text.length || text[i] === '\n' || text[i] === '\r' || text[i] === '\f') return { char: '�', end: i }
  if (/[0-9a-fA-F]/.test(text[i])) {
    let hex = ''
    while (i < text.length && hex.length < 6 && /[0-9a-fA-F]/.test(text[i])) hex += text[i++]
    if (text[i] === '\r' && text[i + 1] === '\n') i += 2
    else if (/[ \t\n\r\f]/.test(text[i] ?? '')) i++
    const cp = parseInt(hex, 16)
    return { char: cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? '�' : String.fromCodePoint(cp), end: i }
  }
  const char = String.fromCodePoint(text.codePointAt(i))
  return { char, end: i + char.length }
}
const isIdentChar = ch => ch !== undefined && (/[\w-]/.test(ch) || ch.codePointAt(0) >= 0x80)
function urlToken(text, start) {
  let i = start
  for (const want of 'url') {
    if (text[i] === '\\') {
      const decoded = decodeEscape(text, i)
      if (decoded.char.toLowerCase() !== want) return null
      i = decoded.end
    } else if (text[i]?.toLowerCase() === want) i++
    else return null
  }
  if (text[i] !== '(') return null
  i++
  let j = i
  for (;;) {
    while (j < text.length && /[ \t\n\r\f]/.test(text[j])) j++
    if (!text.startsWith('/*', j)) break
    const close = text.indexOf('*/', j + 2)
    j = close < 0 ? text.length : close + 2
  }
  if (text[j] === '"' || text[j] === "'") return { end: i, quoted: true }
  let k = i
  while (k < text.length) {
    if (text[k] === '\\') k = decodeEscape(text, k).end
    else if (text[k] === ')') return { end: k + 1, quoted: false }
    else k++
  }
  return { end: text.length, quoted: false }
}
function classAttrString(css, start) {
  let i = start + 1
  const skipWs = () => {
    for (;;) {
      while (/[ \t\n\r\f]/.test(css[i] ?? '')) i++
      if (!css.startsWith('/*', i)) break
      const close = css.indexOf('*/', i + 2)
      i = close < 0 ? css.length : close + 2
    }
  }
  const ident = () => {
    let identText = ''
    while (i < css.length) {
      if (css[i] === '\\') {
        const decoded = decodeEscape(css, i)
        identText += decoded.char
        i = decoded.end
      } else if (isIdentChar(css[i])) identText += css[i++]
      else break
    }
    return identText
  }
  skipWs()
  if (css[i] === '*' && css[i + 1] === '|') i += 2
  else if (css[i] === '|' && css[i + 1] !== '=') i++
  let attrLabel = ident()
  skipWs()
  if (css[i] === '|' && css[i + 1] !== '=') {
    i++
    skipWs()
    attrLabel = ident()
    skipWs()
  }
  if (attrLabel.toLowerCase() !== 'class') return null
  let op
  if (css[i] === '~' && css[i + 1] === '=') {
    op = '~='
    i += 2
  } else if (css[i] === '=') {
    op = '='
    i++
  } else return null
  skipWs()
  const quote = css[i]
  if (quote !== '"' && quote !== "'") return null
  i++
  let value = ''
  while (i < css.length && css[i] !== quote) {
    const ch = css[i]
    if (ch === '\n' || ch === '\r' || ch === '\f') break
    let decoded
    if (ch === '\\') {
      if (css[i + 1] === '\n' || css[i + 1] === '\f') {
        i += 2
        continue
      }
      if (css[i + 1] === '\r') {
        i += css[i + 2] === '\n' ? 3 : 2
        continue
      }
      const escape = decodeEscape(css, i)
      decoded = escape.char
      i = escape.end
    } else {
      decoded = String.fromCodePoint(css.codePointAt(i))
      i += decoded.length
    }
    value += decoded === '�'
      ? '��'
      : /[\w-]/.test(decoded) || decoded.codePointAt(0) >= 0x80 || decoded === ' ' || decoded === '\t'
        ? decoded
        : '�' + String.fromCodePoint(0xe000 + decoded.codePointAt(0))
  }
  const closed = css[i] === quote
  return { text: `[class${op}"${value}${closed ? '"' : ''}`, end: closed ? i + 1 : i }
}
export function maskCommentsAndStrings(css) {
  if (css.charCodeAt(0) === 0xfeff) css = css.slice(1)
  let out = ''
  let i = 0
  while (i < css.length) {
    const url = (css[i] === '\\' || css[i] === 'u' || css[i] === 'U') && !isIdentChar(out[out.length - 1])
      ? urlToken(css, i)
      : null
    const attr = css[i] === '[' ? classAttrString(css, i) : null
    if (css.startsWith('/*', i)) {
      const close = css.indexOf('*/', i + 2)
      const end = close < 0 ? css.length : close + 2
      out += blank(css.slice(i, end))
      i = end
    } else if (css[i] === '"' || css[i] === "'") {
      const end = skipString(css, i)
      const closed = end > i + 1 && css[end - 1] === css[i]
      out += css[i] + blank(css.slice(i + 1, closed ? end - 1 : end)) + (closed ? css[i] : '')
      i = end
    } else if (attr) {
      out += attr.text
      i = attr.end
    } else if (url) {
      out += url.quoted ? 'url(' : blank(css.slice(i, url.end))
      i = url.end
    } else if (css[i] === '\\') {
      const decoded = decodeEscape(css, i)
      out += isIdentChar(decoded.char)
        ? (decoded.char === '�' ? '��' : decoded.char)
        : '�' + String.fromCodePoint(0xe000 + decoded.char.codePointAt(0))
      i = decoded.end
    } else {
      out += css[i] === '�' ? '��' : css[i]
      i++
    }
  }
  return out.replace(/<!--|-->/g, m => blank(m))
}
export function stripCssComments(css) {
  let out = '', i = 0
  while (i < css.length) {
    if (css.startsWith('/*', i)) { const close = css.indexOf('*/', i + 2), end = close < 0 ? css.length : close + 2; out += blank(css.slice(i, end)); i = end }
    else if (css[i] === '"' || css[i] === "'") { const end = skipString(css, i); out += css.slice(i, end); i = end }
    else if (css[i] === '\\') { out += css.slice(i, i + 2); i += 2 }
    else { out += css[i]; i++ }
  }
  return out
}

function spacingDecls(css) {
  return [...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*((?:-(?:[a-z0-9_\u0080-\uFFFF]+-)+)?(?:(?:scroll-)?(?:padding|margin)|(?:grid-)?(?:row-|column-)?gap|border(?:-(?:vertical|horizontal))?-spacing|shape-margin)(?:-[a-z0-9_\u0080-\uFFFF]+)*)[ \t\n\r\f]*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: cssTrim(m[2]) }))
}

export function propertyInitialValues(css) {
  const bare = maskCommentsAndStrings(css)
  const found = []
  for (const m of bare.matchAll(/(?:^|[;{}])[ \t\n\r\f]*@property[ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)[ \t\n\r\f]*\{/gi)) {
    let depth = 1
    let quote = null
    let i = m.index + m[0].length
    for (; i < bare.length && depth > 0; i++) {
      const ch = bare[i]
      if (quote) {
        if (ch === '\\') i++
        else if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") quote = ch
      else if (ch === '{') depth++
      else if (ch === '}') depth--
    }
    const body = bare.slice(m.index + m[0].length, depth === 0 ? i - 1 : bare.length)
      .replace(/"[^"]*"|'[^']*'/g, '""')
    const initials = [...body.matchAll(/(?:^|;)[ \t\n\r\f]*initial-value[ \t\n\r\f]*:([^;]+)/gi)]
    if (initials.length === 0) found.push({ name: m[1], value: null })
    for (const initial of initials) found.push({ name: m[1], value: cssTrim(initial[1]) })
  }
  return found
}

export function customProps(css) {
  const props = new Map()
  const add = (propLabel, value) => {
    if (!props.has(propLabel)) props.set(propLabel, [])
    props.get(propLabel).push(value)
  }
  for (const m of maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)[ \t\n\r\f]*:([^;}]+)/g)) {
    add(m[1], cssTrim(m[2]))
  }
  for (const { name: propLabel, value } of propertyInitialValues(css)) if (value !== null) add(propLabel, value)
  return props
}

function varSpans(value) {
  const spans = []
  const re = /var\(/gi
  let m
  while ((m = re.exec(value)) !== null) {
    if (m.index > 0 && !/[ \t\n\r\f(:,*)/]/.test(value[m.index - 1])) continue
    let depth = 1
    let comma = -1
    let i = m.index + 4
    for (; i < value.length && depth > 0; i++) {
      const ch = value[i]
      if (ch === '(') depth++
      else if (ch === ')') {
        depth--
        if (depth === 0) break
      } else if (ch === ',' && depth === 1 && comma < 0) comma = i
    }
    const closed = depth === 0
    const end = closed ? i + 1 : value.length
    const innerEnd = closed ? i : value.length
    spans.push({
      start: m.index,
      end,
      name: cssTrim(value.slice(m.index + 4, comma < 0 ? innerEnd : comma)),
      fallback: comma < 0 ? null : value.slice(comma + 1, innerEnd),
    })
    re.lastIndex = end
  }
  return spans
}

function plainPx(text, via) {
  return [...text.matchAll(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?px)\b/gi)]
    .map(m => (via ? { px: m[1], via } : { px: m[1] }))
}

const PROP_LABEL = /^--[\w\u0080-\uFFFF-]+$/

export function pxByProp(defs, exemptName = SP_NAME) {
  const sets = new Map([...defs.keys()].map(propLabel => [propLabel, new Set()]))
  const dependents = new Map()
  const collect = (value, into) => {
    let at = 0
    for (const span of varSpans(value)) {
      for (const found of plainPx(value.slice(at, span.start), null)) into.add(found.px)
      if (!exemptName.test(span.name)) {
        if (PROP_LABEL.test(span.name)) for (const px of sets.get(span.name) ?? []) into.add(px)
        else for (const found of plainPx(span.name, null)) into.add(found.px)
        if (span.fallback !== null) collect(span.fallback, into)
      }
      at = span.end
    }
    for (const found of plainPx(value.slice(at), null)) into.add(found.px)
  }
  for (const [propLabel, values] of defs) for (const value of values) for (const refLabel of varRefLabels(value)) {
    if (!dependents.has(refLabel)) dependents.set(refLabel, [])
    dependents.get(refLabel).push(propLabel)
  }
  const queue = [...defs.keys()]
  const queued = new Set(queue)
  for (let head = 0; head < queue.length; head++) {
    const propLabel = queue[head]
    queued.delete(propLabel)
    const next = new Set()
    for (const value of defs.get(propLabel)) collect(value, next)
    if (next.size === sets.get(propLabel).size) continue
    sets.set(propLabel, next)
    for (const depLabel of dependents.get(propLabel) ?? []) if (!queued.has(depLabel)) {
      queued.add(depLabel)
      queue.push(depLabel)
    }
  }
  return sets
}

function varRefLabels(value) {
  return varSpans(value).flatMap(span => [span.name, ...(span.fallback === null ? [] : varRefLabels(span.fallback))])
}

export function hardcodedPx(value, pxSets, via = null, exemptName = SP_NAME) {
  const found = []
  let at = 0
  for (const span of varSpans(value)) {
    found.push(...plainPx(value.slice(at, span.start), via))
    if (!exemptName.test(span.name)) {
      if (PROP_LABEL.test(span.name)) for (const px of pxSets.get(span.name) ?? []) found.push({ px, via: via ?? span.name })
      else found.push(...plainPx(span.name, via))
      if (span.fallback !== null) found.push(...hardcodedPx(span.fallback, pxSets, via, exemptName))
    }
    at = span.end
  }
  found.push(...plainPx(value.slice(at), via))
  return found
}

export function spDefinitions(css) {
  return [
    ...[...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(--sp-[1-5])[ \t\n\r\f]*:([^;}]+)/g)]
      .map(m => ({ token: m[1], value: cssTrim(m[2]) })),
    ...propertyInitialValues(css)
      .filter(d => SP_NAME.test(d.name))
      .map(d => ({ token: d.name, value: d.value ?? '' })),
  ]
}

const decodeMasked = text => text.replace(/�(�|[\uE000-\uE07F])/g, (_, ch) => ch === '�' ? '�' : String.fromCodePoint(ch.codePointAt(0) - 0xe000))

function classesInSelector(selector) {
  const found = []
  let bare = ''
  const flush = () => {
    found.push(...[...bare.matchAll(/\.([\w\u0080-\uFFFF-]+)/g)].map(m => decodeMasked(m[1])))
    bare = ''
  }
  let i = 0
  while (i < selector.length) {
    const ch = selector[i]
    if (ch === '"' || ch === "'") {
      i = skipString(selector, i)
      bare += ' '
    } else if (ch === '[') {
      flush()
      let j = i + 1
      while (j < selector.length && selector[j] !== ']') {
        j = selector[j] === '"' || selector[j] === "'" ? skipString(selector, j) : j + 1
      }
      const inner = selector.slice(i + 1, j)
      const m = inner.match(/^[ \t\n\r\f]*(?:(?:[-\w\u0080-\uFFFF]+|\*)?\|)?class[ \t\n\r\f]*(~=|=)[ \t\n\r\f]*(?:"([^"]*)"|'([^']*)'|([^\s\]"']+))(?:[ \t\n\r\f]*[isIS])?[ \t\n\r\f]*$/i)
      if (m) found.push(...decodeMasked(m[2] ?? m[3] ?? m[4]).split(/[ \t\n\r\f]+/).filter(Boolean))
      i = j + 1
      bare += ' '
    } else {
      bare += ch
      i++
    }
  }
  flush()
  return found
}

function matchingBrace(text, start) {
  let depth = 0
  let i = start
  while (i < text.length) {
    const ch = text[i]
    if (ch === '"' || ch === "'") i = skipString(text, i)
    else if (ch === '\\') i += 2
    else if (ch === '{') {
      depth++
      i++
    } else if (ch === '}') {
      depth--
      i++
      if (depth === 0) return i - 1
    } else i++
  }
  return text.length
}

function lastTopLevelSemicolon(text) {
  let depth = 0
  let found = -1
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '"' || ch === "'") i = skipString(text, i)
    else if (ch === '\\') i += 2
    else {
      if (ch === '(' || ch === '[') depth++
      else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
      else if (ch === ';' && depth === 0) found = i
      i++
    }
  }
  return found
}

export function spacingTokenClasses(css) {
  const classes = new Set()
  const defs = customProps(css)
  const reachSp = new Set()
  const dependents = new Map()
  for (const [propLabel, values] of defs) for (const value of values) for (const refLabel of varRefLabels(value)) {
    if (SP_NAME.test(refLabel)) reachSp.add(propLabel)
    else {
      if (!dependents.has(refLabel)) dependents.set(refLabel, [])
      dependents.get(refLabel).push(propLabel)
    }
  }
  const queue = [...reachSp]
  while (queue.length) for (const depLabel of dependents.get(queue.pop()) ?? []) if (!reachSp.has(depLabel)) {
    reachSp.add(depLabel)
    queue.push(depLabel)
  }
  const usesSp = value => varSpans(value).some(span =>
    SP_NAME.test(span.name) || reachSp.has(span.name) || (span.fallback !== null && usesSp(span.fallback)))
  const addFrom = selector => {
    for (const cls of classesInSelector(selector)) classes.add(cls)
  }
  const checkDecl = (segment, selector) => {
    if (usesSp(segment)) addFrom(selector)
  }
  const visit = (text, selector) => {
    let start = 0
    let i = 0
    while (i < text.length) {
      const ch = text[i]
      if (ch === '"' || ch === "'") {
        i = skipString(text, i)
      } else if (ch === '\\') {
        i += 2
      } else if (ch === ';') {
        checkDecl(text.slice(start, i), selector)
        i++
        start = i
      } else if (ch === '{') {
        const prelude = text.slice(start, i)
        const semi = lastTopLevelSemicolon(prelude)
        const head = semi < 0 ? prelude : prelude.slice(semi + 1)
        if (semi >= 0) checkDecl(prelude.slice(0, semi), selector)
        const end = matchingBrace(text, i)
        const body = text.slice(i + 1, end)
        const at = cssTrim(head).match(/^@([a-z-]+)/i)
        if (at) {
          const atRule = at[1].toLowerCase()
          if (!['property', 'font-face', 'page', 'keyframes', '-webkit-keyframes', 'counter-style'].includes(atRule)) {
            visit(body, atRule === 'scope' ? `${selector} ${head}` : selector)
          }
        } else {
          if (usesSp(head)) addFrom(selector)
          visit(body, `${selector} ${head}`)
        }
        i = end < text.length ? end + 1 : text.length
        start = i
      } else {
        i++
      }
    }
    checkDecl(text.slice(start), selector)
  }
  visit(maskCommentsAndStrings(css), '')
  return [...classes]
}

export function usesClass(text, cls) {
  const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\w\\u0080-\\uFFFF-])${escaped}(?![\\w\\u0080-\\uFFFF-])`, 'i').test(text.replaceAll('location.search', 'location'))
}

export function scan(css) {
  const decls = spacingDecls(css)
  const props = customProps(css)
  const pxSets = pxByProp(props)
  const px = decls.flatMap(d => hardcodedPx(d.value, pxSets).map(v => ({ ...d, ...v })))
  return {
    decls,
    px,
    exact: px.filter(d => EXACT.has(Math.abs(parseFloat(d.px)))),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(new RegExp(SP_VAR, 'g')) ?? []).length, 0),
  }
}
export const decodeRefs = text => decodePct(decodePct(text.replace(/['"`]\s*\+\s*['"`]/g, '').replace(/\batob\(\s*['"`]([A-Za-z0-9+/=]+)['"`]\s*\)/g, (_, b64) => { try { return Buffer.from(b64, 'base64').toString('latin1') } catch { return _ } }).replace(/(?:String\.)?fromCharCode\(\s*([0-9,\s]+)\)/g, (_, nums) => nums.split(',').map(n => String.fromCharCode(Number(n.trim()))).join('')).replace(/(?:String\.)?fromCodePoint\(\s*([0-9,\s]+)\)/g, (_, nums) => nums.split(',').map(n => String.fromCodePoint(Number(n.trim()))).join('')).replace(/\[\s*((?:['\"`][^'\"`]*['\"`]\s*,\s*)*['\"`][^'\"`]*['\"`])\s*\]\s*\.join\(\s*(['\"`])([^'\"`]*)\2\s*\)/g, (_, items, _q, sep) => [...items.matchAll(/['\"`]([^'\"`]*)['\"`]/g)].map(m => m[1]).join(sep)).replace(/['"`]([^'"`]+)['"`]\s*\.\s*split\(\s*(['"`])\2\s*\)\s*\.\s*reverse\(\)\s*\.\s*join\(\s*(['"`])\3\s*\)/g, (_, str) => [...str].reverse().join(''))).replace(/&#x([0-9a-fA-F]+);?/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/&#(\d+);?/g, (_, dec) => String.fromCharCode(Number(dec))).replace(/&hyphen;/gi, '-').replace(/&colon;/gi, ':').replace(/&percnt;/gi, '%').replace(/&period;/gi, '.').replace(/&quot;/gi, '"').replace(/&apos;/gi, "'").replace(/&Tab;/g, '\t').replace(/&NewLine;/g, '\n').replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\(.)/g, '$1').replace(/[\t\n\r]/g, ''))
export const kitlessClassViolations = (html, files, classes) => loadsKitCss(html) ? [] : files.flatMap(({ file, text }) => classes.filter(cls => usesClass(text, cls)).map(cls => `${file} 用到 ${cls}`))
export const spJsHit = text => { const bare = decodeRefs(stripCodeComments(text.replace(/(?<!\\)\\[tnrfv]/g, ' '), maskCommentsAndStrings)); const flat = bare.replace(/\$\{/g, '').replace(/['"`+\s{}]/g, ''); return /(?:(?<![\w$\u0080-\uFFFF-])setProperty\]?\)*\??\.?\(\(*|(?<![\w$\u0080-\uFFFF-])registerProperty\]?\)*\??\.?\(.{0,500}?(?:(?<![\w$\u0080-\uFFFF-])\[?name\]?:\(*|(?:(?<![\w$\u0080-\uFFFF-])name|(?<![\w$\u0080-\uFFFF-])get(?:name|\[name\]))\(\)return\(*))--sp-[1-5](?![\w\u0080-\uFFFF-])/.test(flat) || /(?<![\w\u0080-\uFFFF-])--sp-[1-5](?![\w\u0080-\uFFFF-])(?:\s|\/\*[\s\S]*?\*\/)*:|@property(?:\s|\/\*[\s\S]*?\*\/)*--sp-[1-5](?![\w\u0080-\uFFFF-])/i.test(bare) || (/(?<![\w$\u0080-\uFFFF-])setProperty(?![\w$\u0080-\uFFFF])/.test(bare) && /(?<!var\(\s*)--sp-[1-5](?![\w\u0080-\uFFFF-])/i.test(bare)) || (/(?<![\w$\u0080-\uFFFF-])registerProperty(?![\w$\u0080-\uFFFF])/.test(bare) && /(?<!var\(\s*)--sp-[1-5](?![\w\u0080-\uFFFF-])/.test(bare.replace(/(?:rename|\$name|éname)['"`]?\s*:\s*['"`]--sp-[1-5]['"`]/g, '').replace(/(?:\$getname|égetname|'-getname'|\$get\['name'\])\s*\(\)\s*\{\s*return\s*['"`]--sp-[1-5]['"`]\s*\}/g, ''))) || /--sp-[1-5](?![\w\u0080-\uFFFF-])['"`](?:\s|\/\*[\s\S]*?\*\/)*\]\s*=(?!=)/.test(bare) }
export const makeIndirectDefs = names => css => [...[...maskCommentsAndStrings(css).matchAll(new RegExp('(?:^|[;{}])[ \\t\\n\\r\\f]*(' + names.join('|') + ')[ \\t\\n\\r\\f]*:([^;}]+)', 'g'))].map(m => m[1] + ':' + m[2].trim()), ...propertyInitialValues(css).filter(d => names.includes(d.name)).map(d => d.name + ':' + d.value)]
