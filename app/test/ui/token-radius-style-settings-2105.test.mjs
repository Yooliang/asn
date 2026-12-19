import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const TOKEN_NAME = /^--radius-1$/
function maskCommentsAndStrings(css) {
  let out = ''
  for (let i = 0; i < css.length; i++) {
    if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2)
      const stop = end < 0 ? css.length : end + 2
      out += css.slice(i, stop).replace(/[^\n\r]/g, ' ')
      i = stop - 1
    } else if (css[i] === '"' || css[i] === "'") {
      const quote = css[i]
      let j = i + 1
      while (j < css.length && css[j] !== quote && css[j] !== '\n') {
        if (css[j] === '\\') j++
        j++
      }
      const stop = Math.min(j + 1, css.length)
      out += css.slice(i, stop).replace(/[^\n\r]/g, ' ')
      i = stop - 1
    } else out += css[i]
  }
  return out
}
function decodeEscapes(css) {
  return css.replace(/\\([0-9a-fA-F]{1,6})[ \t\n\f\r]?|\\(.)/gs, (_, hex, ch) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : ch)
}
const prepared = css => decodeEscapes(maskCommentsAndStrings(css))
function declValue(bare, from) {
  let depth = 0
  let i = from
  for (; i < bare.length; i++) {
    const ch = bare[i]
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    else if (depth === 0 && (ch === ';' || ch === '}')) break
  }
  return bare.slice(from, i).trim()
}
function radiusDecls(css) {
  const bare = prepared(css)
  return [...bare.matchAll(/(?:^|[;{}])[ \t\n\f\r]*((?:-(?:[a-z][a-z0-9]*-)+)?border(?:-[a-z]+)*-radius(?:-(?:topleft|topright|bottomleft|bottomright))?)[ \t\n\f\r]*:/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: declValue(bare, m.index + m[0].length) }))
}
function customDefs(css) {
  const bare = prepared(css)
  const defs = new Map()
  const add = (name, value) => {
    if (!defs.has(name)) defs.set(name, [])
    defs.get(name).push(value.trim())
  }
  for (const m of bare.matchAll(/(?:^|[;{}])[ \t\n\f\r]*(--[\w-]+)[ \t\n\f\r]*:/g)) add(m[1], declValue(bare, m.index + m[0].length))
  for (const m of bare.matchAll(/@property[ \t\n\f\r]+(--[\w-]+)[ \t\n\f\r]*\{([^}]*)\}/gi)) {
    const initials = [...m[2].matchAll(/(?:^|;)[ \t\n\f\r]*initial-value[ \t\n\f\r]*:/gi)]
    if (!initials.length) add(m[1], '@property')
    for (const d of initials) add(m[1], declValue(m[2], d.index + d[0].length))
  }
  return defs
}
function topRootBlocks(css) {
  const bare = prepared(css)
  const blocks = []
  let start = 0
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === ';') { start = i + 1; continue }
    if (bare[i] !== '{') continue
    let depth = 1
    let j = i + 1
    for (; j < bare.length && depth > 0; j++) {
      if (bare[j] === '{') depth++
      else if (bare[j] === '}') depth--
    }
    if (bare.slice(start, i).trim().toLowerCase() === ':root') blocks.push(bare.slice(i + 1, j - 1))
    start = j
    i = j - 1
  }
  return blocks
}
function mathSpans(value) {
  const spans = []
  const re = /(?:calc|min|max|clamp|round|mod|rem|abs|sign|hypot|pow|sqrt|sin|cos|tan|asin|acos|atan|atan2|exp|log)\(/gi
  let m
  while ((m = re.exec(value)) !== null) {
    if (m.index > 0 && /[\w-]/.test(value[m.index - 1])) continue
    let depth = 1
    let i = m.index + m[0].length
    for (; i < value.length && depth > 0; i++) {
      if (value[i] === '(') depth++
      else if (value[i] === ')') depth--
    }
    spans.push({ start: m.index, end: i })
    re.lastIndex = m.index + m[0].length
  }
  return spans
}
function varSpans(value) {
  const spans = []
  const maths = mathSpans(value)
  const inMath = at => maths.some(sp => at > sp.start && at < sp.end)
  const re = /var\(/gi
  let m
  while ((m = re.exec(value)) !== null) {
    if (m.index > 0) {
      const prev = value[m.index - 1]
      if (/[ \t\n\f\r,\/):]/.test(prev)) {}
      else if (prev === '(' || prev === '+' || prev === '-') { if (!inMath(m.index)) continue }
      else if (prev === '*') {
        if (!inMath(m.index)) continue
        let j = m.index - 2
        while (j >= 0 && /[ \t\n\f\r]/.test(value[j])) j--
        if (j < 0 || !/[\w)%]/.test(value[j])) continue
      } else continue
    }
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
      varName: value.slice(m.index + 4, comma < 0 ? innerEnd : comma).replace(/^[ \t\n\f\r]+|[ \t\n\f\r]+$/g, ''),
      fallback: comma < 0 ? null : value.slice(comma + 1, innerEnd),
    })
    re.lastIndex = end
  }
  return spans
}
function plainPx(text) {
  return [...text.matchAll(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?px)\b/gi)].map(m => m[1])
}
function plainNonPx(text) {
  return [...text.matchAll(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?(?:rem|em|pt|pc|in|cm|mm|q|vw|vh|vi|vb|vmin|vmax|svw|svh|svi|svb|svmin|svmax|lvw|lvh|lvi|lvb|lvmin|lvmax|dvw|dvh|dvi|dvb|dvmin|dvmax|cqw|cqh|cqi|cqb|cqmin|cqmax|ch|ex|cap|ic|lh|rlh|rch|rex|rcap|ric))\b/gi)].map(m => m[1])
}

function mathHardIn(value) {
  let rest = value
  for (const span of varSpans(value).filter(sp => TOKEN_NAME.test(sp.varName)).reverse()) {
    rest = rest.slice(0, span.start) + ' '.repeat(span.end - span.start) + rest.slice(span.end)
  }
  return mathSpans(rest)
    .filter(sp => {
      const inner = rest.slice(sp.start, sp.end)
      return plainPx(inner).length > 0 || plainNonPx(inner).length > 0 ||
        varSpans(inner).some(v => !TOKEN_NAME.test(v.varName))
    })
    .map(sp => `${rest.slice(sp.start, sp.end).match(/^[a-z]+/i)[0].toLowerCase()}(...)`)
}

function hardcoded(value, defs, seen = new Set(), countUses = true) {
  const found = { px: [], nonPx: [], exactMath: mathHardIn(value), tokenUses: 0, sp2Uses: 0 }
  const ALLOWED_FN = new Set(['var', 'calc', 'min', 'max', 'clamp', 'round', 'mod', 'rem', 'abs', 'sign', 'hypot', 'pow', 'sqrt', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'exp', 'log', 'style'])
  const addText = text => {
    found.px.push(...plainPx(text)); found.nonPx.push(...plainNonPx(text))
    for (const f of text.matchAll(/(?<![\w-])([a-zA-Z][a-zA-Z-]*)\(/g)) {
      if (!ALLOWED_FN.has(f[1].toLowerCase())) found.nonPx.push(`${f[1].toLowerCase()}(...)`)
    }
  }
  const merge = sub => {
    found.px.push(...sub.px); found.nonPx.push(...sub.nonPx); found.exactMath.push(...sub.exactMath)
    found.tokenUses += sub.tokenUses; found.sp2Uses += sub.sp2Uses
  }
  let at = 0
  for (const span of varSpans(value)) {
    addText(value.slice(at, span.start))
    if (TOKEN_NAME.test(span.varName)) {
      if (countUses) found.tokenUses++
    } else if (span.varName === '--sp-1') found.nonPx.push('var(--sp-1)')
    else if (span.varName === '--sp-2') {
      if (countUses) found.sp2Uses++
      if (defs.has('--sp-2')) found.nonPx.push('var(--sp-2)')
      if (span.fallback !== null) merge(hardcoded(span.fallback, defs, new Set(seen).add(span.varName), false))
    } else {
      if (/^--[\w-]+$/.test(span.varName) && !defs.has(span.varName)) found.nonPx.push(`var(${span.varName})`)
      if (!/^--[\w-]+$/.test(span.varName)) addText(span.varName)
      const next = new Set(seen)
      next.add(span.varName)
      const defined = defs.has(span.varName)
      if (defined && !seen.has(span.varName)) {
        for (const def of defs.get(span.varName)) merge(hardcoded(def, defs, next, countUses))
      }
      if (span.fallback !== null) merge(hardcoded(span.fallback, defs, next, countUses && !defined))
    }
    at = span.end
  }
  addText(value.slice(at))
  return found
}

function scan(css) {
  const decls = radiusDecls(css)
  const defs = customDefs(css)
  const parts = decls.map(d => ({ d, h: hardcoded(d.value, defs) }))
  const px = parts.flatMap(({ d, h }) => h.px.map(v => ({ ...d, px: v })))
  const nonPx = parts.flatMap(({ d, h }) => h.nonPx.map(v => ({ ...d, px: v })))
  const exactMath = parts.flatMap(({ d, h }) => h.exactMath.map(v => ({ ...d, px: v })))
  return {
    decls,
    px,
    nonPx,
    exact: [...px.filter(d => parseFloat(d.px) === 4), ...exactMath],
    tokenUses: parts.reduce((n, { h }) => n + h.tokenUses, 0),
    sp2Uses: parts.reduce((n, { h }) => n + h.sp2Uses, 0),
  }
}

function decodeEntities(text) {
  return text
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}

function tagAttrs(tag) {
  const attrs = {}
  for (const a of tag.matchAll(/(?<![\w:-])([a-zA-Z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/g)) {
    const key = a[1].toLowerCase()
    if (!(key in attrs)) attrs[key] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '')
  }
  return attrs
}

function mediaApplies(media) {
  const value = (media ?? '').trim().toLowerCase()
  return !value || value.split(',').some(part => /^(all|screen|not\s+(print|speech))$/.test(part.trim()))
}

function htmlTags(html) {
  const bare = html.replace(/<!--[\s\S]*?(?:--!?>|$)/g, '')
  const tags = []
  let rawTag = ''
  let templateDepth = 0
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] !== '<') continue
    let j = i + 1
    let quote = ''
    for (; j < bare.length; j++) {
      const ch = bare[j]
      if (quote) { if (ch === quote) quote = '' }
      else if (ch === '"' || ch === "'") quote = ch
      else if (ch === '>') break
    }
    if (j >= bare.length) break
    const tag = bare.slice(i, j + 1)
    const nameMatch = tag.match(/^<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)/)
    const closing = nameMatch?.[1] === '/'
    const tagName = (nameMatch?.[2] ?? '').toLowerCase()
    const contentStart = j + 1
    i = j
    if (rawTag) {
      if (closing && tagName === rawTag) rawTag = ''
      continue
    }
    if (templateDepth > 0) {
      if (!closing && tagName === 'template') templateDepth++
      else if (closing && tagName === 'template') templateDepth--
      continue
    }
    if (!closing && ['script', 'style', 'textarea', 'title', 'xmp', 'noscript'].includes(tagName)) {
      const closeAt = bare.toLowerCase().indexOf(`</${tagName}`, contentStart)
      tags.push({ tag, tagName, content: closeAt < 0 ? bare.slice(contentStart) : bare.slice(contentStart, closeAt) })
      rawTag = tagName
      continue
    }
    if (!closing && tagName === 'template') { templateDepth = 1; continue }
    if (!closing) tags.push({ tag, tagName, content: '' })
  }
  return tags
}

function stylesheetHrefs(html) {
  const hrefs = []
  for (const { tag, tagName } of htmlTags(html)) {
    if (tagName !== 'link') continue
    const attrs = tagAttrs(tag)
    const relValue = (attrs.rel ?? '').toLowerCase().split(/\s+/)
    if (!relValue.includes('stylesheet') || relValue.includes('alternate')) continue
    if ('disabled' in attrs || 'integrity' in attrs || attrs.title?.trim()) continue
    if (attrs.type && attrs.type.trim().toLowerCase() !== 'text/css') continue
    if (!mediaApplies(attrs.media)) continue
    if (attrs.href?.trim()) hrefs.push(attrs.href.trim().replace(/\\/g, '/'))
  }
  return hrefs
}

function importHrefs(html) {
  const hrefs = []
  for (const { tag, tagName, content } of htmlTags(html)) {
    if (tagName !== 'style') continue
    const attrs = tagAttrs(tag)
    if (attrs.type && attrs.type.trim().toLowerCase() !== 'text/css') continue
    if (attrs.title?.trim()) continue
    if (!mediaApplies(attrs.media)) continue
    let css = decodeEscapes(content.replace(/\/\*[\s\S]*?\*\//g, ' '))
    for (;;) {
      css = css.replace(/^\s+/, '')
      const charset = css.match(/^@charset\s+("[^"]*"|'[^']*')\s*;/i)
      if (charset) { css = css.slice(charset[0].length); continue }
      const imp = css.match(/^@import\s*(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)|"([^"]*)"|'([^']*)')([^;]*);/i)
      if (!imp) break
      const href = (imp[1] ?? imp[2] ?? imp[3] ?? imp[4] ?? imp[5] ?? '').trim()
      if (href && !imp[6].trim()) hrefs.push(href.replace(/\\/g, '/'))
      css = css.slice(imp[0].length)
    }
  }
  return hrefs
}

function baseHref(html) {
  for (const { tag, tagName } of htmlTags(html)) {
    if (tagName !== 'base') continue
    const href = tagAttrs(tag).href
    if (href?.trim()) return href.trim()
  }
  return null
}

function auditHrefs(html) {
  const hrefs = []
  for (const { tag, tagName, content } of htmlTags(html)) {
    if (tagName === 'link') {
      const attrs = tagAttrs(tag)
      const relValue = (attrs.rel ?? '').toLowerCase().split(/\s+/)
      if (!relValue.includes('stylesheet') || 'disabled' in attrs) continue
      if (attrs.href?.trim()) hrefs.push(attrs.href.trim().replace(/\\/g, '/'))
    } else if (tagName === 'style') {
      const css = decodeEscapes(content.replace(/\/\*[\s\S]*?\*\//g, ' '))
      for (const m of css.matchAll(/@import\s*(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)|"([^"]*)"|'([^']*)')/gi)) {
        const href = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim()
        if (href) hrefs.push(href.replace(/\\/g, '/'))
      }
    }
  }
  return hrefs
}

test('#2105 token 前提：kit.css 的 --radius-1 為 4px、--sp-2 為 8px，且全樹（含內嵌樣式）只有這一處定義', () => {
  const defs = customDefs(read('ui/themes/base/kit.css')).get('--radius-1') ?? []
  assert.deepEqual(defs, ['4px'], `kit.css 的 --radius-1 定義應恰一處且為 4px，實測 ${JSON.stringify(defs)}`)
  const rootBlocks = topRootBlocks(read('ui/themes/base/kit.css'))
  for (const [name, value] of [['--radius-1', '4px'], ['--sp-1', '4px'], ['--sp-2', '8px']]) {
    assert.ok(rootBlocks.some(b => new RegExp(`(?<![\\w-])${name}\\s*:\\s*${value}(?![\\w.])`).test(b)), `kit.css 的 ${name} 要定義在頂層無條件、選擇器恰為 :root 的區塊裡`)
  }
  const uiDir = path.join(root, 'ui')
  const cssFiles = fs.readdirSync(uiDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css'))
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 份 CSS，守門可能是空的`); assert.deepEqual(customDefs(read('ui/themes/base/kit.css')).get('--sp-2') ?? [], ['8px'], 'kit.css 的 --sp-2 應恰定義一次且為 8px')
  assert.deepEqual(customDefs(read('ui/themes/base/kit.css')).get('--sp-1') ?? [], ['4px'], 'kit.css 的 --sp-1 應恰定義一次且為 4px（遷移前借用處等值前提）'); assert.ok(!/@import\b/i.test(prepared(read('ui/themes/base/kit.css'))), 'ui/themes/base/kit.css 不准 @import 外部樣式表重定義 token')
  for (const f of cssFiles) {
    if (f === 'themes/base/kit.css') continue
    assert.ok(!customDefs(read(`ui/${f}`)).has('--radius-1'), `ui/${f} 重新定義了 --radius-1，token 值不再逐一相等`)
    assert.ok(!customDefs(read(`ui/${f}`)).has('--sp-2'), `ui/${f} 重新定義了 --sp-2，借用的圓角值不再是 8px`)
    assert.ok(!customDefs(read(`ui/${f}`)).has('--sp-1'), `ui/${f} 重新定義了 --sp-1`)
    assert.ok(!/@import\b/i.test(prepared(read(`ui/${f}`))), `ui/${f} 不准 @import 外部樣式表重定義 token`)
  }
  const htmlFiles = fs.readdirSync(uiDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.html'))
  for (const f of htmlFiles) {
    const html = read(`ui/${f}`)
    for (const { tag, tagName, content } of htmlTags(html)) {
      const inline = tagAttrs(tag).style ?? ''
      for (const css of [tagName === 'style' ? content : '', inline]) {
        if (!css) continue
        assert.ok(!customDefs(css).has('--radius-1'), `ui/${f} 內嵌樣式重新定義了 --radius-1`)
        assert.ok(!customDefs(css).has('--sp-2'), `ui/${f} 內嵌樣式重新定義了 --sp-2`)
        assert.ok(!customDefs(css).has('--sp-1'), `ui/${f} 內嵌樣式重新定義了 --sp-1`)
      }
    }
  }
})

test('#2105 style-settings 圓角：宣告恰 67 條，等於 token 值的寫死 4px 與非 px 長度歸零，token 用處恰 7，剩餘寫死 px 恰 50', () => {
  const found = scan(read('ui/parts/style-settings.css'))
  assert.equal(found.decls.length, 67, `圓角宣告應恰 67 條，實測 ${found.decls.length} 條，新增或刪減要同步更新守門`); assert.deepEqual(found.exact, [], 'border-radius 的 4px 要改 var(--radius-1)')
  assert.deepEqual(found.nonPx, [], 'border-radius 不准用非 px 長度或間距 token --sp-1 繞過圓角 token'); assert.equal(found.tokenUses, 7, `圓角 token 應恰 7 處（遷移前 3 處，4 處 4px 與 1 處 var(--sp-1) 改用），實測 ${found.tokenUses} 處`)
  assert.equal(found.sp2Uses, 1, `借用間距 token --sp-2 的圓角應恰 1 處（8px、無對應圓角 token），實測 ${found.sp2Uses} 處`); assert.equal(found.px.length, 50, `圓角寫死 px 應恰 50 處（遷移前 54 處），實測 ${found.px.length} 處`)
})

test('#2105 圓角掃描規則：等值異寫、廠商前綴、邏輯角、非 px 長度、間距 token、非 token var 備援、自訂變數與 @property 間接寫死、假 var（含標點前綴與非 CSS 空白）都算寫死，只有 var(--radius-1…) 備援免計', () => {
  assert.deepEqual(scan('.a{border-radius:4px;border-top-left-radius:3px}').exact.map(d => d.px), ['4px']); assert.deepEqual(scan('.a{border-radius:var(--radius-1,4px);padding:4px;width:4px}').exact, [])
  assert.deepEqual(scan('.a{border-radius:calc(4px + 1px)}').exact.map(d => d.px), ['4px', 'calc(...)']); assert.equal(scan('.a{border-radius:var(--radius-1)}').tokenUses, 1)
  assert.deepEqual(scan('/* .a{border-radius:4px} */ .b{border-radius:3px}').exact, []); assert.deepEqual(scan('.a{BORDER-RADIUS:4PX;border-bottom-right-radius:4.0px;-moz-border-radius:04px}').exact.map(d => d.px), ['4PX', '4.0px', '04px'])
  assert.deepEqual(scan('.a{border-radius:4e0px .4e1px;border-top-left-radius:400e-2px;border-bottom-left-radius:0.04e2px}').exact.map(d => d.px), ['4e0px', '.4e1px', '400e-2px', '0.04e2px']); assert.deepEqual(scan('.a{border-radius:4.5px}').exact, [])
  assert.deepEqual(scan('.a{border-radius:4.5px}').px.map(d => d.px), ['4.5px']); assert.deepEqual(scan('.a{border-radius:VAR( --radius-1 , 4px )}').exact, [])
  assert.equal(scan('.a{border-radius:VAR( --radius-1 , 4px )}').tokenUses, 1); assert.deepEqual(scan('.a{border-radius:var(--undefined,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--RADIUS-1,4px)}').exact.map(d => d.px), ['4px']); assert.deepEqual(scan('.a{border-radius:var(--radius-10,4px);border-top-left-radius:var(--radius-1x,4px)}').exact.map(d => d.px), ['4px', '4px'])
  assert.equal(scan('.a{border-radius:var(--radius-10)}').tokenUses, 0); assert.deepEqual(scan('.a{border-radius:var(--x,var(--radius-1,4px))}').exact, [])
  assert.deepEqual(scan('.a{--custom:4px;border-radius:var(--custom)}').exact.map(d => d.px), ['4px']); assert.deepEqual(scan('.a{--a:var(--b);--b:4e0px;border-radius:var(--a)}').exact.map(d => d.px), ['4e0px'])
  assert.deepEqual(scan('.a{--custom:var(--radius-1,4px);border-radius:var(--custom)}').exact, []); assert.deepEqual(scan('.a{--a:var(--b);--b:var(--a);border-radius:var(--a)}').exact, [])
  assert.deepEqual(scan('.a{border-radius:xvar(--radius-1,4px);border-top-left-radius:my-var(--radius-1,4px);border-bottom-left-radius:-var(--radius-1,4px)}').exact.map(d => d.px), ['4px', '4px', '4px']); assert.equal(scan('.a{border-radius:xvar(--radius-1)}').tokenUses, 0)
  assert.deepEqual(scan('.a{-webkit-border-radius:4px}').exact.map(d => d.px), ['4px']); assert.deepEqual(scan('.a{-o-border-radius:4px;-ms-border-radius:4px;-khtml-border-radius:4px;-foo-border-radius:4px}').exact.map(d => d.px), ['4px', '4px', '4px', '4px'], '任一廠商前綴的 border-radius 都算圓角宣告')
  assert.deepEqual(scan('.a{-moz-border-radius-topleft:4px;-o-border-top-left-radius:4PX}').exact.map(d => d.px), ['4px', '4PX'], '舊式廠商角落寫法也算圓角宣告'); assert.equal(scan('.a{--my-border-radius:4px}').decls.length, 0, '自訂變數不是圓角宣告'); assert.deepEqual(scan('.a{-foo2-border-radius:4px;-foo-bar-border-radius:4px;border-radius :4px}').exact.map(d => d.px), ['4px', '4px', '4px'], '帶數字或連字號的廠商前綴與冒號前空白都算圓角宣告'); assert.deepEqual(scan('.a{-webkit-border-top-left-radius:4PX;-MOZ-BORDER-TOP-LEFT-RADIUS:4PX}').exact.map(d => d.px), ['4PX', '4PX'])
  assert.deepEqual(scan('.a{border-start-start-radius:4px;border-end-end-radius:4PX}').exact.map(d => d.px), ['4px', '4PX']); assert.deepEqual(scan('.a{border-radius:0.25rem;border-top-left-radius:3pt;border-bottom-left-radius:calc(0.25em)}').nonPx.map(d => d.px), ['0.25rem', '3pt', '0.25em'])
  assert.deepEqual(scan('.a{border-radius:var(--x,0.25rem);border-top-left-radius:var(--radius-1,0.25rem)}').nonPx.map(d => d.px), ['var(--x)', '0.25rem']); assert.deepEqual(scan('.a{--r:0.25rem;border-radius:var(--r)}').nonPx.map(d => d.px), ['0.25rem'])
  assert.deepEqual(scan('.a{border-radius:var(--sp-1)}').nonPx.map(d => d.px), ['var(--sp-1)']); assert.deepEqual(scan('.a{--r:var(--sp-1);border-radius:var(--r)}').nonPx.map(d => d.px), ['var(--sp-1)'])
  assert.deepEqual(scan('.a{border-radius:50%;border-top-left-radius:0}').nonPx, []); assert.deepEqual(scan('@property --r{syntax:"<length>";inherits:false;initial-value:4px} .a{border-radius:var(--r)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:.var(--radius-1,4px);border-top-left-radius:#var(--radius-1,4px);border-bottom-left-radius:!var(--radius-1,4px)}').exact.map(d => d.px), ['4px', '4px', '4px']); assert.equal(scan('.a{border-radius:.var(--radius-1)}').tokenUses, 0)
  assert.deepEqual(scan('.a{border-radius:var(--radius-1\u00a0,4px);border-top-left-radius:var(\u2028--radius-1,4px)}').exact.map(d => d.px), ['4px', '4px']); assert.equal(scan('.a{border-radius:var(--radius-1\u00a0,4px)}').tokenUses, 0)
  assert.deepEqual(scan('.a{&:hover{} border-radius:4px}').exact.map(d => d.px), ['4px']); assert.deepEqual(scan('.a{content:"/*";border-radius:4px} .b{content:"*/"}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{content:";border-radius:4px"}').exact, []); assert.deepEqual(scan('.a{border-radiu\\73:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:calc(8px/2)}').exact.map(d => d.px), ['calc(...)']); assert.deepEqual(scan('.a{border-radius:calc(1px*4);border-top-left-radius:round(3.6px,1px)}').exact.map(d => d.px), ['calc(...)', 'round(...)'])
  assert.deepEqual(scan('.a{border-radius:calc(var(--sp-2)/2)}').exact.map(d => d.px), ['calc(...)']); assert.deepEqual(scan('.a{border-radius:calc(var(--radius-1) + 1px)}').exact.map(d => d.px), ['calc(...)'])
  assert.deepEqual(scan('.a{border-radius:var(--btn-radius)}').nonPx.map(d => d.px), ['var(--btn-radius)']); assert.deepEqual(scan('.a{--r:var(--btn-radius);border-radius:var(--r)}').nonPx.map(d => d.px), ['var(--btn-radius)'])
  assert.deepEqual(scan('.a{border-radius:var(--undefined)}').nonPx.map(d => d.px), ['var(--undefined)']); assert.equal(scan('.a{border-radius:var(--sp-2,var(--radius-1))}').tokenUses, 0)
  assert.equal(scan('.a{border-radius:var(--sp-2,var(--radius-1))}').sp2Uses, 1); assert.deepEqual(scan('.a{border-radius:1cqw;border-top-left-radius:1svmin;border-bottom-left-radius:1vi}').nonPx.map(d => d.px), ['1cqw', '1svmin', '1vi'])
  assert.ok(customDefs(':root{--radius\\2d 1:9px}').has('--radius-1')); assert.ok(customDefs('@property --radius-1{syntax:"<length>";inherits:false;initial-value:9px}').has('--radius-1'))
  assert.ok(customDefs('@property --radius-1{syntax:"*";inherits:false}').has('--radius-1'), '@property 無 initial-value 也要登記'); assert.ok(customDefs('@property --sp-1{syntax:"*";inherits:false}').has('--sp-1'), '@property --sp-1 無 initial-value 也要登記')
  assert.ok(customDefs('@property --sp-2{syntax:"*";inherits:false}').has('--sp-2'), '@property --sp-2 無 initial-value 也要登記'); assert.deepEqual(customDefs('@property --radius-1{syntax:"<length>";inherits:false;initial-value:9px}').get('--radius-1'), ['9px'], '@property 改值也要登記、不能只認 4px'); assert.deepEqual(topRootBlocks('@media print{:root{--radius-1:4px;--sp-1:4px;--sp-2:8px}}'), [], '@media 內的假 :root 不算定義處')
  assert.deepEqual(topRootBlocks('.x :root{--radius-1:4px}'), [], '.x :root 不算定義處'); assert.deepEqual(topRootBlocks(':root[data-skin="modern"]{--radius-1:4px}'), [], '帶屬性的 :root 不算定義處')
  assert.deepEqual(topRootBlocks(':root,.x{--radius-1:4px}'), [], '選擇器清單不算恰為 :root'); assert.deepEqual(topRootBlocks('@layer x{:root{--radius-1:4px}}'), [], '@layer 內的 :root 不算頂層無條件定義處'); assert.equal(topRootBlocks(':root{--radius-1:4px}').length, 1, '頂層恰 :root 要認得')
  assert.equal(topRootBlocks('@media print{.a{color:red}} :root{--radius-1:4px}').length, 1, '條件區塊之後的頂層 :root 要認得'); assert.deepEqual(scan('.a{border-radius:*var(--radius-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.equal(scan('.a{border-radius:(var(--radius-1))}').tokenUses, 0); assert.equal(scan('.a{border-radius:calc(2*var(--radius-1))}').tokenUses, 1)
  assert.equal(scan('.a{border-radius:calc((var(--radius-1)))}').tokenUses, 1); assert.deepEqual(scan('.a{border-radius:abs(var(--sp-1)) var(--radius-1)}').nonPx.map(d => d.px), ['var(--sp-1)'])
  assert.deepEqual(scan('.a{border-radius:hypot(2.4px,3.2px) 0 0}').exact.map(d => d.px), ['hypot(...)']); assert.deepEqual(scan('.a{border-radius:if(style(--x:1): var(--radius-1);else:var(--sp-1))}').nonPx.map(d => d.px), ['if(...)', 'var(--sp-1)'])
  assert.deepEqual(scan('.a{--r:if(style(--x:1): 6px;else:4px);border-radius:var(--r)}').exact.map(d => d.px), ['4px']); assert.deepEqual(scan('.a{--sp-2:4px;border-radius:var(--sp-2)}').nonPx.map(d => d.px), ['var(--sp-2)'])
  assert.deepEqual(scan('.a{border-radius:var(--sp-2,4px)}').exact.map(d => d.px), ['4px']); assert.deepEqual(scan('.a{border-radius:attr(data-r length, var(--radius-1))}').nonPx.map(d => d.px), ['attr(...)'])
  assert.deepEqual(scan('.a{--r9:calc(8px/2);border-radius:var(--r9)}').exact.map(d => d.px), ['calc(...)']); assert.deepEqual(scan('.a{--r9:calc(var(--sp-2)/2);border-radius:var(--r9)}').exact.map(d => d.px), ['calc(...)'])
  assert.deepEqual(scan('@property --r9{syntax:"<length>";inherits:false;initial-value:calc(1px*4)} .a{border-radius:var(--r9)}').exact.map(d => d.px), ['calc(...)']); assert.equal(scan('.a{--r9:var(--sp-2);border-radius:var(--r9) 6px}').sp2Uses, 1)
  assert.equal(scan('.a{--r9:var(--radius-1);border-radius:var(--r9)}').tokenUses, 1); assert.equal(scan('.a{border-radius:var(--sp-2,var(--radius-1))}').tokenUses, 0)
})

test('#2105 載入 style-settings.css 的頁面都有真載入定義 token 的 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = []
  for (const f of pages) {
    const dir = path.posix.dirname(`ui/pages/${f}`)
    const html = read(`ui/pages/${f}`)
    assert.equal(baseHref(html), null, `${f} 有 <base href> 會改樣式表解析基準，守門的路徑判定不再成立`)
    const resolved = [...stylesheetHrefs(html), ...importHrefs(html)]
      .map(href => path.posix.normalize(path.posix.join(dir, href.split(/[?#]/)[0])))
    const auditRaw = auditHrefs(html)
    const auditResolved = auditRaw.map(href => path.posix.normalize(path.posix.join(dir, href.split(/[?#]/)[0])))
    if (auditResolved.includes('ui/parts/style-settings.css')) loading.push({ f, resolved, html, raw: auditRaw, auditResolved })
  }
  assert.deepEqual(loading.map(x => x.f).sort(), ['askpass/askpass.html', 'chat/chat.html', 'list/list.html', 'login/login.html', 'onboard/onboard.html', 'panel/panel.html', 'setup-progress/setup-progress.html', 'toast/toast.html'])
  for (const { f, resolved, raw, auditResolved } of loading) {
    assert.ok(resolved.includes('ui/themes/base/kit.css'), `${f} 用了 var(--radius-1) 卻沒真載入 kit.css`)
    raw.forEach((href, idx) => {
      assert.ok(!/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('//'), `${f} 載入外部樣式表 ${href}，不在 token 重定義掃描範圍`)
      assert.ok(auditResolved[idx].startsWith('ui/') && fs.existsSync(path.join(root, auditResolved[idx])), `${f} 載入 ui 樹外或不存在的樣式表 ${href}（解析為 ${auditResolved[idx]}）`)
    })
  }
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" href="../../themes/base/kit.css">'), ['../../themes/base/kit.css']); assert.deepEqual(stylesheetHrefs('<!-- <link rel="stylesheet" href="kit.css"> -->'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="alternate stylesheet" href="kit.css">'), []); assert.deepEqual(stylesheetHrefs('<link rel="preload" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link href="kit.css">'), []); assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" disabled href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" media="print" href="kit.css">'), []); assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" media="screen, print" href="kit.css">'), ['kit.css'])
  assert.deepEqual(stylesheetHrefs('<script>const s = "<link rel=stylesheet href=kit.css>"</script>'), []); assert.deepEqual(stylesheetHrefs('<noscript><link rel="stylesheet" href="kit.css"></noscript>'), [])
  assert.deepEqual(stylesheetHrefs('<template><link rel="stylesheet" href="kit.css"></template>'), []); assert.deepEqual(stylesheetHrefs('<link rel=stylesheet href=../../themes/base/kit.css/>'), ['../../themes/base/kit.css/'])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" data-href="../../themes/base/kit.css">'), []); assert.deepEqual(stylesheetHrefs('<link data-rel="stylesheet" href="../../themes/base/kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" type="text/plain" href="kit.css">'), []); assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" media="not screen" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" href="other.css" href="kit.css">'), ['other.css']); assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" media="print" media="screen" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<style>/* <link rel="stylesheet" href="kit.css"> */</style>'), []); assert.deepEqual(stylesheetHrefs('<textarea><link rel="stylesheet" href="kit.css"></textarea>'), [])
  assert.deepEqual(stylesheetHrefs('<title><link rel="stylesheet" href="kit.css"></title>'), []); assert.deepEqual(stylesheetHrefs('<div data-x="<link rel=stylesheet href=kit.css>"></div>'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" media="screen and (min-width:99999px)" href="kit.css">'), []); assert.deepEqual(importHrefs('<style>@import "../../parts/style-settings.css";</style>'), ['../../parts/style-settings.css'])
  assert.deepEqual(importHrefs('<style>/* @import "kit.css"; */</style>'), []); assert.deepEqual(importHrefs('<style>.a{color:red} @import "kit.css";</style>'), [])
  assert.deepEqual(importHrefs('<style>@import "kit.css" print;</style>'), []); assert.deepEqual(importHrefs('<style>@import "kit.css" supports(display:bogus);</style>'), [])
  assert.deepEqual(importHrefs('<style>@media screen { @import "kit.css"; }</style>'), []); assert.deepEqual(importHrefs('<style>.a{content:"@import \'kit.css\'"}</style>'), [])
  assert.deepEqual(importHrefs('<style type="text/plain">@import "kit.css";</style>'), []); assert.deepEqual(importHrefs('<style media="print">@import "kit.css";</style>'), [])
  assert.deepEqual(importHrefs('<style>@import"../../parts/style-settings.css";</style>'), ['../../parts/style-settings.css']); assert.deepEqual(importHrefs('<style>@\\69mport "../../parts/style-settings.css";</style>'), ['../../parts/style-settings.css'])
  assert.deepEqual(importHrefs('<style>@import/**/"../../parts/style-settings.css";</style>'), ['../../parts/style-settings.css']); assert.deepEqual(stylesheetHrefs('<template><template></template><link rel="stylesheet" href="kit.css"></template>'), [])
  assert.deepEqual(stylesheetHrefs('<template><link rel="stylesheet" href="kit.css">'), []); assert.deepEqual(stylesheetHrefs('<script>var x=1;<link rel="stylesheet" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" integrity="sha256-AAAA" href="kit.css">'), []); assert.deepEqual(stylesheetHrefs('<link rel="styleshee&#116;" href="../../parts/style&#45;settings.css">'), ['../../parts/style-settings.css'])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" href=" ..\\..\\parts\\style-settings.css ">'), ['../../parts/style-settings.css']); assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" title="b" href="kit.css">'), [])
  assert.deepEqual(importHrefs('<style title="b">@import "kit.css";</style>'), []); assert.equal(baseHref('<base href="../">'), '../')
  assert.equal(baseHref('<link rel="stylesheet" href="kit.css">'), null); assert.deepEqual(auditHrefs('<link rel="stylesheet" title="b" href="../../parts/style-settings.css">'), ['../../parts/style-settings.css'])
  assert.deepEqual(auditHrefs('<style>@import "https://evil.example/x.css" screen;</style>'), ['https://evil.example/x.css']); assert.deepEqual(auditHrefs('<link rel="stylesheet" media="screen and (min-width:1px)" href="https://evil.example/x.css">'), ['https://evil.example/x.css'])
  assert.deepEqual(auditHrefs('<link rel="stylesheet" integrity="sha256-AAAA" href="https://evil.example/x.css">'), ['https://evil.example/x.css']); assert.deepEqual(auditHrefs('<link rel="stylesheet" disabled href="https://evil.example/x.css">'), [])
})
