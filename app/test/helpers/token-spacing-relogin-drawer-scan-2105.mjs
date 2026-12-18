export const TOKENS = Object.freeze({ '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' })
const EXACT = new Set(Object.values(TOKENS).map(v => parseFloat(v)))
const SP_NAME = /^--sp-[1-5]$/
const SP_VAR = String.raw`(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*--sp-[1-5][ \t\n\r\f]*(?:,|\))`
const blank = text => text.replace(/[^\n\r\f]/g, ' ')
const cssTrim = text => text.replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/g, '')

function skipString(text, start) {
  const quote = text[start]
  let i = start + 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') i += 2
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

function maskCommentsAndStrings(css) {
  let out = ''
  let i = 0
  while (i < css.length) {
    const url = (css[i] === '\\' || css[i] === 'u' || css[i] === 'U') && !isIdentChar(out[out.length - 1])
      ? urlToken(css, i)
      : null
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
  return out
}

function spacingDecls(css) {
  return [...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*((?:padding|margin|scroll-padding|scroll-margin|(?:grid-)?(?:row-|column-)?gap)(?:-[a-z]+)*)[ \t\n\r\f]*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: cssTrim(m[2]) }))
}

function propertyInitialValues(css) {
  const bare = maskCommentsAndStrings(css)
  const found = []
  for (const m of bare.matchAll(/(?:^|[;{}])[ \t\n\r\f]*@property[ \t\n\r\f]+(--[\w\u0080-\uFFFF-]+)[ \t\n\r\f]*\{/gi)) {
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
    for (const initial of body.matchAll(/(?:^|;)[ \t\n\r\f]*initial-value[ \t\n\r\f]*:([^;]+)/gi)) {
      found.push({ name: m[1], value: cssTrim(initial[1]) })
    }
  }
  return found
}

function customProps(css) {
  const props = new Map()
  const add = (name, value) => {
    if (!props.has(name)) props.set(name, [])
    props.get(name).push(value)
  }
  for (const m of maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)[ \t\n\r\f]*:([^;}]+)/g)) {
    add(m[1], cssTrim(m[2]))
  }
  for (const { name, value } of propertyInitialValues(css)) add(name, value)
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

function hardcodedPx(value, defs, seen = new Set(), via = null) {
  const found = []
  let at = 0
  for (const span of varSpans(value)) {
    found.push(...plainPx(value.slice(at, span.start), via))
    if (!SP_NAME.test(span.name)) {
      const innerVia = via ?? (/^--[\w\u0080-\uFFFF-]+$/.test(span.name) ? span.name : null)
      if (!/^--[\w\u0080-\uFFFF-]+$/.test(span.name)) found.push(...plainPx(span.name, via))
      const next = new Set(seen)
      next.add(span.name)
      if (defs.has(span.name) && !seen.has(span.name)) {
        for (const def of defs.get(span.name)) found.push(...hardcodedPx(def, defs, next, innerVia))
      }
      if (span.fallback !== null) found.push(...hardcodedPx(span.fallback, defs, next, via))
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
      .map(d => ({ token: d.name, value: d.value })),
  ]
}

function classesInSelector(selector) {
  let bare = ''
  let i = 0
  while (i < selector.length) {
    const ch = selector[i]
    if (ch === '"' || ch === "'") {
      i = skipString(selector, i)
      bare += ' '
    } else if (ch === '[') {
      i++
      while (i < selector.length && selector[i] !== ']') {
        i = selector[i] === '"' || selector[i] === "'" ? skipString(selector, i) : i + 1
      }
      i++
      bare += ' '
    } else {
      bare += ch
      i++
    }
  }
  return [...bare.matchAll(/\.([\w\u0080-\uFFFF-]+)/g)]
    .map(m => m[1].toLowerCase().replace(/�(�|[\uE000-\uE07F])/g, (_, ch) => ch === '�' ? '�' : String.fromCodePoint(ch.codePointAt(0) - 0xe000)))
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
  const tokenRe = new RegExp(SP_VAR)
  const addFrom = selector => {
    for (const cls of classesInSelector(selector)) classes.add(cls)
  }
  const checkDecl = (segment, selector) => {
    if (tokenRe.test(segment)) addFrom(selector)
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
          if (tokenRe.test(head)) addFrom(selector)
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
  const px = decls.flatMap(d => hardcodedPx(d.value, props).map(v => ({ ...d, ...v })))
  return {
    decls,
    px,
    exact: px.filter(d => EXACT.has(Math.abs(parseFloat(d.px)))),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(new RegExp(SP_VAR, 'g')) ?? []).length, 0),
  }
}

