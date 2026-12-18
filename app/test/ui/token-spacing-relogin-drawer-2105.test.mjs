import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const TOKENS = { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' }
const EXACT = new Set(Object.values(TOKENS).map(v => parseFloat(v)))
const SP_NAME = /^--sp-[1-5]$/
const SP_VAR = String.raw`(?<![\w\u0080-\uFFFF-])[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?:,|\))`
const blank = text => text.replace(/[^\n\r\f]/g, ' ')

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
  return [...maskCommentsAndStrings(css).matchAll(/(?:^|[;{])\s*((?:padding|margin|scroll-padding|scroll-margin|(?:grid-)?(?:row-|column-)?gap)(?:-[a-z]+)*)\s*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: m[2].trim() }))
}

function propertyInitialValues(css) {
  const bare = maskCommentsAndStrings(css)
  const found = []
  for (const m of bare.matchAll(/(?:^|[;{}])\s*@property\s+(--[\w\u0080-\uFFFF-]+)\s*\{/gi)) {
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
    for (const initial of body.matchAll(/(?:^|;)\s*initial-value\s*:([^;]+)/gi)) {
      found.push({ name: m[1], value: initial[1].trim() })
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
  for (const m of maskCommentsAndStrings(css).matchAll(/(?:^|[;{])\s*(--[\w\u0080-\uFFFF-]+)\s*:([^;}]+)/g)) {
    add(m[1], m[2].trim())
  }
  for (const { name, value } of propertyInitialValues(css)) add(name, value)
  return props
}

function varSpans(value) {
  const spans = []
  const re = /var\(/gi
  let m
  while ((m = re.exec(value)) !== null) {
    if (m.index > 0 && /[\w\u0080-\uFFFF-]/.test(value[m.index - 1])) continue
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
      name: value.slice(m.index + 4, comma < 0 ? innerEnd : comma).trim(),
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

function spDefinitions(css) {
  return [
    ...[...maskCommentsAndStrings(css).matchAll(/(?:^|[;{])\s*(--sp-[1-5])\s*:([^;}]+)/g)]
      .map(m => ({ token: m[1], value: m[2].trim() })),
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

function spacingTokenClasses(css) {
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
        const at = head.trim().match(/^@([a-z-]+)/i)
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

function usesClass(text, cls) {
  const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\w\\u0080-\\uFFFF-])${escaped}(?![\\w\\u0080-\\uFFFF-])`, 'i').test(text.replaceAll('location.search', 'location'))
}

function scan(css) {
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

test('#2105 token 前提：kit.css 的間距變數值與畫面規範第五節一致，且全樹只有這一處定義', () => {
  const kit = read('ui/themes/base/kit.css')
  const defs = spDefinitions(kit)
  for (const [tokenName, value] of Object.entries(TOKENS)) {
    assert.deepEqual(defs.filter(d => d.token === tokenName).map(d => d.value), [value], `${tokenName} 應在 kit.css 恰定義一次且為 ${value}`)
  }
  const cssFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css') && f !== 'themes/base/kit.css')
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 支其他 CSS，守門可能是空的`)
  for (const f of cssFiles) {
    assert.deepEqual(spDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --sp-1～--sp-5`)
  }
  assert.equal(spDefinitions(':root{--sp-2:8px;--sp-2:9px}').length, 2)
  assert.deepEqual(spDefinitions('/* --sp-2:9px */ .a{padding:var(--sp-2)}'), [])
  assert.deepEqual(spDefinitions('@property --sp-2{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('@property --sp-2{syntax:"<length>";inherits:false;initial-value:8px;initial-value:9px}'), [{ token: '--sp-2', value: '8px' }, { token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('/* @property --sp-2{initial-value:9px} */ .a{padding:var(--sp-2)}'), [])
  assert.deepEqual(spDefinitions('.a{content:"/*"} :root{--sp-2:9px} .b{content:"*/"}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions(".a{content:'/*'} @property --sp-2{initial-value:9px} .b{content:'*/'}"), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('/* " */ :root{--sp-2:9px} /* \' */'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('.a{content:";--sp-2:9px"}'), [])
  assert.deepEqual(spDefinitions('.a{background:url(/*)} :root{--sp-2:9px} .b{background:url(*/)}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions(':root{--sp\\-2:9px}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('@property --sp\\-2{initial\\-value:9px}'), [{ token: '--sp-2', value: '9px' }])
})


test('#2105 relogin-drawer 間距：等於 token 值的寫死 px 歸零，token 用處不少於 2，剩餘寫死 px 不多於 7', () => {
  const found = scan(read('ui/parts/relogin-drawer.css'))
  assert.ok(found.decls.length >= 9, `只掃到 ${found.decls.length} 條間距宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 2, `間距 token 只剩 ${found.tokenUses} 處，少於這片遷移的 2 處`)
  assert.ok(found.px.length <= 7, `間距寫死 px 剩 ${found.px.length} 處，高於遷移後的 7 處（遷移前 9 處）`)
})


test('#2105 間距掃描規則：只看 padding／margin／gap／grid-gap／scroll 間距，只有真 var(--sp-1)～var(--sp-5) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，屬性與 px 大小寫、小數與科學記號寫法正規化後比對，自訂變數間接寫死追定義、假 var 不豁免', () => {
  assert.deepEqual(scan('.a{padding:8px 10px;margin-top:4px;gap:6px}').exact.map(d => d.px), ['8px', '4px'])
  assert.deepEqual(scan('.a{padding:12PX;margin:4.0px;gap:16.00Px;row-gap:24.000pX}').exact.map(d => d.px), ['12PX', '4.0px', '16.00Px', '24.000pX'])
  assert.deepEqual(scan('.a{padding:12.5px;margin:4.5PX;gap:8.1px}').exact, [])
  assert.deepEqual(scan('.a{padding:12e0px;margin:1.2e1px;gap:.12e2px;row-gap:1200e-2px}').exact.map(d => d.px), ['12e0px', '1.2e1px', '.12e2px', '1200e-2px'])
  assert.deepEqual(scan('.a{padding:12E+0PX;margin:.4e1px;gap:400e-2px;row-gap:0.16e2px}').exact.map(d => d.px), ['12E+0PX', '.4e1px', '400e-2px', '0.16e2px'])
  assert.deepEqual(scan('.a{padding:var(--x,12e0px);margin:calc(12e0px);gap:var(--sp-3,12e0px)}').exact.map(d => d.px), ['12e0px', '12e0px'])
  assert.deepEqual(scan('.a{padding:12.5e0px;margin:125e-1px;gap:.125e2px}').exact, [])
  assert.deepEqual(scan('.a{padding:12.5e0px;margin:125e-1px;gap:.125e2px}').px.map(d => d.px), ['12.5e0px', '125e-1px', '.125e2px'])
  assert.deepEqual(scan('.a{PADDING:12px;Margin-Top:4PX}').exact.map(d => d.px), ['12px', '4PX'])
  assert.deepEqual(scan('.a{padding:var(--sp-2,8px) var(--sp-3);border:8px solid red;font-size:12px;width:16px}').exact, [])
  assert.deepEqual(scan('.a{padding:VAR( --sp-3 , 12px )}').exact, [])
  assert.deepEqual(scan('.a{padding:var(--sp-2,calc(8px + 4px))}').exact, [])
  assert.deepEqual(scan('.a{padding:var(--x,12px)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{padding:var(--x,4.0PX)}').exact.map(d => d.px), ['4.0PX'])
  assert.deepEqual(scan('.a{padding:var(--sp-6,12px);margin:var(--sp-22,8px);gap:var(--brand-gap,16px)}').exact.map(d => d.px), ['12px', '8px', '16px'])
  assert.deepEqual(scan('.a{padding:var(--x,calc(8px))}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:var(--x,var(--sp-2,8px))}').exact, [])
  assert.deepEqual(scan('.a{padding:calc(8px + env(safe-area-inset-top,0px)) 10px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:calc(env(safe-area-inset-top,0px) + var(--sp-5)) 20px}').exact, [])
  assert.equal(scan('.a{gap:var(--sp-2);margin:0 var(--sp-3)}').tokenUses, 2)
  assert.equal(scan('.a{gap:VAR(--sp-2,8px);margin:var(--x,12px)}').tokenUses, 1)
  assert.deepEqual(scan('/* .a{padding:8px} */ .b{gap:6px}').exact, [])
  assert.deepEqual(scan('.a{row-gap:8px;column-gap:12px;margin-inline-start:4px}').exact.map(d => d.px), ['8px', '12px', '4px'])
  assert.deepEqual(scan('.a{margin:-8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{grid-gap:8px;grid-row-gap:12px;grid-column-gap:4px;GRID-GAP:16PX}').exact.map(d => d.px), ['8px', '12px', '4px', '16PX'])
  assert.deepEqual(scan('.a{scroll-margin-top:8px;scroll-padding-bottom:12PX;SCROLL-PADDING:4px}').exact.map(d => d.px), ['8px', '12PX', '4px'])
  assert.deepEqual(scan('.a{--pad:12px;padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{--pad:var(--pad2);--pad2:1.6e1px;padding:var(--pad)}').exact.map(d => d.px), ['1.6e1px'])
  assert.deepEqual(scan('.a{--pad:6px}.b{--pad:8px;padding:var(--pad)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{--pad:var(--pad);padding:var(--pad,6px)}').exact, [])
  assert.deepEqual(scan('.a{--pad:var(--sp-3,12px);padding:var(--pad)}').exact, [])
  assert.deepEqual(scan('.a{--pad:8PX;padding:calc(VAR( --pad ) + 2px)}').exact.map(d => d.px), ['8PX'])
  assert.deepEqual(scan('.a{padding:xvar(--sp-2,12px);margin:my-var(--sp-3,8px)}').exact.map(d => d.px), ['12px', '8px'])
  assert.equal(scan('.a{padding:xvar(--sp-2);margin:my-var(--sp-3)}').tokenUses, 0)
  assert.deepEqual(spacingTokenClasses('.g{padding:var(--sp-6)} .h{padding:xvar(--sp-2)} .i{padding:var(--SP-3)} .j{padding:var(--sp-22)}'), [])
  assert.deepEqual(scan('.a{padding:évar(--sp-2,12px);margin:Évar(--sp-3,8px);gap:中var(--sp-1,4px)}').exact.map(d => d.px), ['12px', '8px', '4px'])
  assert.equal(scan('.a{padding:évar(--sp-2);margin:calc(var(--sp-3,12px))}').tokenUses, 1)
  assert.deepEqual(spacingTokenClasses('.k{padding:évar(--sp-2)} .l{gap:中var(--sp-3)} .m{margin:var(--sp-1)}'), ['m'])
  assert.deepEqual(scan('@property --pad{syntax:"<length>";inherits:false;initial-value:12px} .a{padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('@PROPERTY --pad{INITIAL-VALUE:1.2e1PX;syntax:"<length>";inherits:false} .a{padding:calc(var(--pad) + 2px)}').exact.map(d => d.px), ['1.2e1PX'])
  assert.deepEqual(scan('@property --pad{syntax:"<length>";inherits:false;initial-value:6px} @property --pad{syntax:"<length>";inherits:false;initial-value:8px} .a{padding:var(--pad)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('@property --pad{syntax:"<length>";inherits:false;initial-value:6px;INITIAL-VALUE:12px} .a{padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('@property --pad{syntax:"*";inherits:false} .a{padding:var(--pad,12px);margin:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('/* @property --pad{initial-value:12px} */ .a{padding:var(--pad)}').exact, [])
  assert.deepEqual(scan('.a{--pád:12px;padding:var(--pád)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('@property --pád{syntax:"<length>";inherits:false;initial-value:8px} .a{padding:var(--pád)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:e\u0301var(--sp-2,12px);margin:calc(évar(--sp-3,8px))}').exact.map(d => d.px), ['12px', '8px'])
  assert.deepEqual(scan('.a{gap:6px}@property --pad{syntax:"}";inherits:false;initial-value:12px} .b{padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(spacingTokenClasses('.A .B{padding:VAR(--sp-2)} .C{gap:var( --sp-1 )}'), ['a', 'b', 'c'])
  assert.deepEqual(
    spacingTokenClasses('.a .b{padding:var(--sp-2)} .c{gap:8px} .d,.e{margin:var(--sp-1)} @media (min-width:1px){.f{padding:var(--sp-3)}} /* .g{padding:var(--sp-4)} */'),
    ['a', 'b', 'd', 'e', 'f'],
  )
  assert.equal(usesClass('location.search', 'search'), false)
  assert.equal(usesClass('<div class="m-rl">', 'm-rl'), true)
  assert.equal(usesClass("querySelector('.m-rl')", 'm-rl'), true)
  assert.equal(usesClass('m-rl-x x-m-rl', 'm-rl'), false)
  assert.deepEqual(scan('.a{padding:1.2e1px;margin:1.6E1PX;gap:.8e1px;row-gap:120e-1px;column-gap:2.4E+1PX}').exact.map(d => d.px), ['1.2e1px', '1.6E1PX', '.8e1px', '120e-1px', '2.4E+1PX'])
  assert.deepEqual(scan('.a{padding:120e-1px}').px.map(d => d.px), ['120e-1px'])
  assert.deepEqual(scan('.a{padding:var(--x,2.4e1px);margin:var(--sp-3,1.2e1px)}').exact.map(d => d.px), ['2.4e1px'])
  assert.deepEqual(
    spacingTokenClasses('.a{padding:VAR(--sp-3)} .b{margin:var( --sp-3 , 12px )} .c{gap:VaR(  --sp-5)} .d{padding:var(--sp-6)} .e{padding:var(--sp-22)} .f{padding:var( --x)}'),
    ['a', 'b', 'c'],
  )
  assert.deepEqual(scan('.a{content:"/*";padding:8px} .b{content:"*/"}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan(".a{content:'/*';margin:4px} .b{content:'*/'}").exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{content:"\\"/*";padding:8px} .b{content:"*/"}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('/* " */ .a{padding:8px} /* \' */').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{content:"/*";--pad:12px} .b{content:"*/";padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{content:";--pad:12px";padding:var(--pad)}').exact, [])
  assert.deepEqual(scan('.a{content:";padding:8px"}').exact, [])
  assert.equal(scan('.a{padding:"var(--sp-2)"}').tokenUses, 0)
  assert.equal(scan('.a{padding:var(--sp-3) "var(--sp-2)";margin:var(--x,"var(--sp-1)")}').tokenUses, 1)
  assert.deepEqual(scan('.a{padding:"8px";margin:var(--x,"12px")}').px, [])
  assert.deepEqual(spacingTokenClasses('.a{content:"var(--sp-2)"} .b{padding:var(--sp-3)}'), ['b'])
  assert.deepEqual(spacingTokenClasses('.a{color:red;&:hover{padding:var(--sp-2)}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{&:hover{color:red}padding:var(--sp-2)}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{padding:var(--sp-2);&:hover{color:red}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{.b{padding:var(--sp-2)}}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('.a{&:hover .b{margin:var(--sp-3)}}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('.a{@media (min-width:1px){padding:var(--sp-2)}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('@media (min-width:1px){.a{&:hover{padding:var(--sp-2)}}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{&:hover{content:"{";padding:var(--sp-2)}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{content:"{";padding:var(--sp-2)} .b{content:"}";margin:var(--sp-3)}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('.a[data-x="{"]{padding:var(--sp-2)} .b[data-x="}"]{margin:var(--sp-3)}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('.a[data-x="]{.b"]{padding:var(--sp-2)}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.é{padding:var(--sp-2)} .中{margin:var(--sp-3)} .aé中{padding:var(--sp-1)} .É{gap:var(--sp-4)}'), ['é', '中', 'aé中'])
  assert.equal(usesClass('<div class="é">', 'é'), true)
  assert.equal(usesClass('xé é中', 'é'), false)
  assert.deepEqual(scan('.a{content:"\\\\";padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(spacingTokenClasses('.a{.b{.c{padding:var(--sp-2)}}}'), ['a', 'b', 'c'])
  assert.deepEqual(spacingTokenClasses('.a{@supports (display:grid){padding:var(--sp-2)}} .b{@media (min-width:1px){color:red}margin:var(--sp-3)}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('@property --pad{initial-value:var(--sp-2)} .a{padding:var(--sp-3)}'), ['a'])
  assert.deepEqual(spacingTokenClasses('/* {.b{padding:var(--sp-2)}} */ .a{margin:var(--sp-3)}'), ['a'])
  assert.deepEqual(scan('.a{background:url(/*);padding:8px} .b{background:url(*/)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:URL(/*);padding:8px} .b{background:Url(*/)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url(/*);--pad:12px} .b{background:url(*/);padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.equal(scan('.a{padding:url(var(--sp-2))}').tokenUses, 0)
  assert.equal(scan('.a{padding:url(var(--sp-2,8px))}').tokenUses, 0)
  assert.deepEqual(scan('.a{padding:url(var(--sp-2,8px))}').exact, [])
  assert.equal(scan('.a{padding:xurl(var(--sp-2));margin:my-url(var(--sp-3))}').tokenUses, 2)
  assert.deepEqual(spacingTokenClasses('.a{padding:xurl(var(--sp-2))}'), ['a'])
  assert.deepEqual(scan('.a{background:url("/*");padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url( "/*" );padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url( /* );padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url(a\\)/*);padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:u\\72l(/*);padding:8px} .b{background:url(*/)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:\\75rl(/*);padding:8px} .b{background:url(*/)}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{padding:\\78 url(var(--sp-2))}').tokenUses, 1)
  assert.deepEqual(scan('.a{p\\61 dding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:v\\61r(--sp-2,8px)}').exact, [])
  assert.equal(scan('.a{padding:v\\61r(--sp-2,8px)}').tokenUses, 1)
  assert.deepEqual(scan('.a{padding:v\\61r(--x,12px)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{padding:var(--sp\\-2,8px)}').exact, [])
  assert.equal(scan('.a{padding:var(--sp\\-2,8px)}').tokenUses, 1)
  assert.deepEqual(spacingTokenClasses('.a{padding:var(--sp\\-2)}'), ['a'])
  assert.deepEqual(scan('.a{--p\\61 d:12px;padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{--pad:12px;padding:var(--p\\61 d)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(spacingTokenClasses('.m\\-ops\\-panel{padding:var(--sp-2)}'), ['m-ops-panel'])
  assert.deepEqual(scan('.a{padding:8\\70 x;margin:8p\\78}').exact.map(d => d.px), ['8px', '8px'])
  assert.deepEqual(scan('@\\70 roperty --pad{initial-value:12px} .a{padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{--p\\e1 d:12px;padding:var(--pád)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(spacingTokenClasses('.\\31 23{padding:var(--sp-2)}'), ['123'])
  assert.deepEqual(scan('.a{padding\\:8px}').px, [])
  assert.deepEqual(scan('.a{--x:1\\;padding:8px}').exact, [])
  assert.deepEqual(spacingTokenClasses('.a\\.b{padding:var(--sp-2)}'), ['a.b'])
  assert.deepEqual(spacingTokenClasses('.a\\{x{padding:var(--sp-2)}'), ['a{x'])
  for (const [css, html] of [['.a\\.b', 'a.b'], ['.a\\:b', 'a:b'], ['.a\\2e b', 'a.b']]) {
    const [cls] = spacingTokenClasses(`${css}{padding:var(--sp-2)}`)
    assert.equal(cls, html)
    assert.equal(usesClass(`<div class="${html}">`, cls), true)
    assert.equal(usesClass(`<div class="${html}-x">`, cls), false)
    assert.equal(usesClass(`<div class="x${html}">`, cls), false)
    assert.equal(usesClass(`<div class="${html}c">`, cls), false)
  }
  assert.equal(usesClass('<div class="a b">', spacingTokenClasses('.a\\.b{padding:var(--sp-2)}')[0]), false)
  assert.deepEqual(spacingTokenClasses('.a\uE02Eb{padding:var(--sp-2)}'), ['a\uE02Eb'])
  assert.deepEqual(spacingTokenClasses('.a\\e02e b{padding:var(--sp-2)}'), ['a\uE02Eb'])
  assert.equal(usesClass('<div class="a\uE02Eb">', spacingTokenClasses('.a\uE02Eb{padding:var(--sp-2)}')[0]), true)
  assert.equal(usesClass('<div class="a.b">', spacingTokenClasses('.a\uE02Eb{padding:var(--sp-2)}')[0]), false)
  assert.equal(usesClass('<div class="a.b">', spacingTokenClasses('.a\\e02e b{padding:var(--sp-2)}')[0]), false)
  assert.equal(usesClass('<div class="a\uE02Eb-x">', spacingTokenClasses('.a\uE02Eb{padding:var(--sp-2)}')[0]), false)
  assert.equal(usesClass('<div class="xa\uE02Eb">', spacingTokenClasses('.a\\e02e b{padding:var(--sp-2)}')[0]), false)
  assert.deepEqual(spacingTokenClasses('.a\\.b{padding:var(--sp-2)} .a\uE02Eb{margin:var(--sp-3)}'), ['a.b', 'a\uE02Eb'])
  assert.deepEqual(spacingTokenClasses('.a�b{padding:var(--sp-2)}'), ['a�b'])
  assert.deepEqual(spacingTokenClasses('.a\\fffd b{padding:var(--sp-2)}'), ['a�b'])
  assert.equal(usesClass('<div class="a�b">', spacingTokenClasses('.a�b{padding:var(--sp-2)}')[0]), true)
  assert.equal(usesClass('<div class="a.b">', spacingTokenClasses('.a\\fffd b{padding:var(--sp-2)}')[0]), false)
  assert.deepEqual(spacingTokenClasses('.a�\uE02Eb{padding:var(--sp-2)}'), ['a�\uE02Eb'])
  assert.deepEqual(spacingTokenClasses('.a\\.�b{padding:var(--sp-2)}'), ['a.�b'])
  assert.deepEqual(spacingTokenClasses('.a�\\.b{padding:var(--sp-2)}'), ['a�.b'])
  assert.deepEqual(scan('.a{background:\\/*;padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:\\2f *;padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url (/*);padding:8px} .b{background:url (*/)}').exact, [])
  assert.deepEqual(scan('.a{background:url(/*x*/"/*");padding:8px}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{padding:url(/*x*/var(--sp-2))}').tokenUses, 0)
  assert.equal(scan('.a{padding:var(--sp\\2d 2)}').tokenUses, 1)
  assert.deepEqual(scan('.a{p\\000061dding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:/\\*;padding:8px}').exact.map(d => d.px), ['8px'])
})

test('#2105 載入 relogin-drawer 的頁面都有載入定義 token 的 kit.css（toast 還沒載 kit.css 時，toast 目錄含子目錄與所有副檔名的檔都不能用遷移的間距規則）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('parts/relogin-drawer.css'))
  assert.ok(loading.length >= 1, `只找到 ${loading.length} 個載入 relogin-drawer.css 的頁面`)
  for (const f of loading) {
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--sp-…) 卻沒載入 kit.css`)
  }
  const spClasses = spacingTokenClasses(read('ui/parts/relogin-drawer.css'))
  assert.ok(spClasses.length >= 2, `只從 relogin-drawer.css 導出 ${spClasses.length} 個用到 var(--sp-…) 的 class，守門可能是空的`)
  assert.ok(spClasses.includes('m-ops-panel'), '導出的 class 清單應含 m-ops-panel，導出規則可能壞了')
  assert.deepEqual(
    spacingTokenClasses('.m-ops-panel.m-rl{gap:VAR(--sp-4);padding:var( --sp-3 , 12px )}'),
    ['m-ops-panel', 'm-rl'],
    'VAR 大寫或 var( 後有空格時也要導出 class，toast 檢查才不會被繞過',
  )
  const toastDir = path.join(root, 'ui/pages/toast')
  const toastFiles = fs.readdirSync(toastDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => fs.statSync(path.join(toastDir, f)).isFile())
    .map(f => `ui/pages/toast/${f}`)
  assert.ok(toastFiles.includes('ui/pages/toast/toast.html') && toastFiles.length >= 2, `只找到 ${toastFiles.length} 個 toast 檔`)
  const toastLoadsKit = loadsKitCss(read('ui/pages/toast/toast.html'))
  if (!toastLoadsKit) {
    for (const file of toastFiles) {
      const text = read(file)
      for (const cls of spClasses) {
        assert.ok(!usesClass(text, cls), `${file} 用到 ${cls}，toast 還沒載入 kit.css，要先讓 toast 載入 kit.css 才能用`)
      }
    }
  }
})
