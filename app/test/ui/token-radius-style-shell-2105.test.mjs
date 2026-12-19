import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const TOKEN_NAME = /^--radius-1$/

function decodeEscapes(text) {
  return text.replace(/\\([0-9a-fA-F]{1,6}\s?|[\s\S])/g, (m, esc) => {
    if (/^[0-9a-fA-F]/.test(esc)) {
      const code = parseInt(esc, 16)
      return code === 0 || code > 0x10ffff ? '�' : String.fromCodePoint(code)
    }
    return esc
  })
}

function normalizeCss(css) {
  const masked = css.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""')
  return decodeEscapes(masked.replace(/\/\*[\s\S]*?\*\//g, ''))
}

function radiusDecls(css) {
  const bare = normalizeCss(css)
  const decls = [...bare.matchAll(/(?:^|[;{}])\s*((?:-(?:webkit|moz|khtml|o)-)?border(?:-[a-z]+)*-radius(?:-[a-z]+)?)\s*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: m[2].trim() }))
  for (const m of bare.matchAll(/(?:^|[;{}])\s*((?:-webkit-)?clip-path)\s*:([^;}]+)/gi)) {
    const round = m[2].match(/(?<![\w-])round(?![\w-])([\s\S]*)$/i)
    if (round) decls.push({ prop: m[1].toLowerCase(), value: round[1].replace(/\)\s*$/, '').trim() })
  }
  return decls
}

function customDefs(css) {
  const bare = normalizeCss(css)
  const defs = new Map()
  for (const m of bare.matchAll(/(?:^|[;{}])\s*(--[\w-]+)\s*:([^;}]+)/g)) {
    if (!defs.has(m[1])) defs.set(m[1], [])
    defs.get(m[1]).push(m[2].trim())
  }
  for (const m of bare.matchAll(/@property\s+(--[\w-]+)\s*\{([^}]*)\}/gi)) {
    const initial = m[2].match(/(?:^|;)\s*initial-value\s*:([^;}]+)/i)
    if (!initial) continue
    if (!defs.has(m[1])) defs.set(m[1], [])
    defs.get(m[1]).push(initial[1].trim())
  }
  return defs
}

function varSpans(value) {
  const spans = []
  const re = /var\(/gi
  let m
  while ((m = re.exec(value)) !== null) {
    if (m.index > 0 && /[\w-]/.test(value[m.index - 1])) continue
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

const LENGTH_UNIT = 'px|rem|em|pt|pc|in|cm|mm|q|vw|vh|vmin|vmax|svw|svh|svmin|svmax|lvw|lvh|lvmin|lvmax|dvw|dvh|dvmin|dvmax|cqw|cqh|cqi|cqb|cqmin|cqmax|vb|vi|ch|ex|cap|ic|lh|rlh'
function plainLengths(text) {
  return [...text.matchAll(new RegExp(`(?<![\\w.])((?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:e[+-]?\\d+)?(?:${LENGTH_UNIT}))\\b`, 'gi'))].map(m => m[1])
}

function hardcodedLengths(value, defs, seen = new Set()) {
  const found = []
  let at = 0
  for (const span of varSpans(value)) {
    found.push(...plainLengths(value.slice(at, span.start)))
    if (!TOKEN_NAME.test(span.name)) {
      if (!/^--[\w-]+$/.test(span.name)) found.push(...plainLengths(span.name))
      const next = new Set(seen)
      next.add(span.name)
      if (defs.has(span.name) && !seen.has(span.name)) {
        for (const def of defs.get(span.name)) found.push(...hardcodedLengths(def, defs, next))
      }
      if (span.fallback !== null) found.push(...hardcodedLengths(span.fallback, defs, next))
    }
    at = span.end
  }
  found.push(...plainLengths(value.slice(at)))
  return found
}

function calcEqualsToken(rawValue) {
  let value = rawValue
  for (const span of varSpans(rawValue)) {
    if (TOKEN_NAME.test(span.name)) value = value.slice(0, span.start) + ' '.repeat(span.end - span.start) + value.slice(span.end)
  }
  const hits = []
  const re = /(?<![\w-])calc\(/gi
  let m
  while ((m = re.exec(value)) !== null) {
    let depth = 1
    let i = m.index + 5
    for (; i < value.length && depth > 0; i++) {
      if (value[i] === '(') depth++
      else if (value[i] === ')') depth--
    }
    const inner = value.slice(m.index + 5, depth === 0 ? i - 1 : value.length)
    re.lastIndex = i
    if (!/px/i.test(inner) || !/^[\d\s.+\-*/()pxeE]+$/i.test(inner)) continue
    if (plainLengths(inner).some(v => /px$/i.test(v) && parseFloat(v) === 4)) continue
    const tokens = inner.replace(/px/gi, '').match(/\d+(?:\.\d+)?(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?|[+\-*/()]/gi)
    if (!tokens) continue
    let at = 0
    const parseExpr = () => {
      let v = parseTerm()
      while (tokens[at] === '+' || tokens[at] === '-') {
        const op = tokens[at++]
        const rhs = parseTerm()
        v = op === '+' ? v + rhs : v - rhs
      }
      return v
    }
    const parseTerm = () => {
      let v = parseFactor()
      while (tokens[at] === '*' || tokens[at] === '/') {
        const op = tokens[at++]
        const rhs = parseFactor()
        v = op === '*' ? v * rhs : v / rhs
      }
      return v
    }
    const parseFactor = () => {
      const t = tokens[at++]
      if (t === '(') {
        const v = parseExpr()
        if (tokens[at] === ')') at++
        return v
      }
      if (t === '-') return -parseFactor()
      if (t === '+') return parseFactor()
      return parseFloat(t)
    }
    const result = parseExpr()
    if (at === tokens.length && Math.abs(result - 4) < 1e-9) hits.push('calc=4px')
  }
  return hits
}

function scan(css, externalDefs = new Map()) {
  const decls = radiusDecls(css)
  const defs = customDefs(css)
  for (const [name, values] of externalDefs) {
    if (!defs.has(name)) defs.set(name, [])
    defs.get(name).push(...values)
  }
  const lengths = decls.flatMap(d => [...hardcodedLengths(d.value, defs), ...calcEqualsToken(d.value)].map(v => ({ ...d, px: v })))
  const px = lengths.filter(d => /px$/i.test(d.px))
  return {
    decls,
    lengths,
    px,
    nonPx: lengths.filter(d => !/px$/i.test(d.px)),
    exact: px.filter(d => parseFloat(d.px) === 4 || d.px === 'calc=4px'),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/(?<![\w-])[Vv][Aa][Rr]\(\s*--radius-1\s*(?=[,)])/g) ?? []).length, 0),
  }
}

test('#2105 token 前提：kit.css 的 --radius-1 為 4px，且全樹只有這一處定義', () => {
  const kit = normalizeCss(read('ui/themes/base/kit.css'))
  const defs = [...kit.matchAll(/--radius-1\s*:\s*([^;}]+)/g)].map(m => m[1].trim())
  assert.deepEqual(defs, ['4px'], `kit.css 的 --radius-1 定義應恰一處且為 4px，實測 ${JSON.stringify(defs)}`)
  let kitNoMedia = kit
  for (let at = kitNoMedia.search(/@media\b/i); at >= 0; at = kitNoMedia.search(/@media\b/i)) {
    const open = kitNoMedia.indexOf('{', at)
    if (open < 0) break
    let depth = 1
    let i = open + 1
    for (; i < kitNoMedia.length && depth > 0; i++) {
      if (kitNoMedia[i] === '{') depth++
      else if (kitNoMedia[i] === '}') depth--
    }
    kitNoMedia = kitNoMedia.slice(0, at) + kitNoMedia.slice(i)
  }
  const rootBlocks = [...kitNoMedia.matchAll(/:root\s*\{([^}]*)\}/g)].map(m => m[1])
  assert.ok(rootBlocks.some(b => /(?<![\w-])--radius-1\s*:\s*4px(?![\w.])/.test(b)), 'kit.css 的 --radius-1 要定義在 @media 外的 :root 裡')
  const uiDir = path.join(root, 'ui')
  const uiFiles = fs.readdirSync(uiDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
  const cssFiles = uiFiles.filter(f => f.endsWith('.css'))
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 份 CSS，守門可能是空的`)
  for (const f of cssFiles) {
    if (f === 'themes/base/kit.css') continue
    const bare = normalizeCss(read(`ui/${f}`))
    assert.ok(!/--radius-1\s*:/.test(bare) && !/@property\s+--radius-1(?![\w-])/.test(bare), `ui/${f} 重新定義了 --radius-1，token 值不再逐一相等`)
  }
  const htmlFiles = uiFiles.filter(f => f.endsWith('.html'))
  assert.ok(htmlFiles.length >= 8, `只掃到 ${htmlFiles.length} 份頁面，守門可能是空的`)
  for (const f of htmlFiles) {
    const bare = decodeEscapes(read(`ui/${f}`))
    assert.ok(!/--radius-1\s*:/.test(bare) && !/@property\s+--radius-1(?![\w-])/.test(bare), `ui/${f} 重新定義了 --radius-1，token 值不再逐一相等`)
  }
})

test('#2105 style-shell 圓角：等於 token 值的寫死 4px 歸零，宣告恰 52 條、token 恰 6 處、剩餘寫死 px 恰 37 處、非 px 長度 0 處', () => {
  const externalDefs = new Map()
  for (const f of fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(x => String(x).split(path.sep).join('/')).filter(x => x.endsWith('.css') && x !== 'parts/style-shell.css')) {
    for (const [name, values] of customDefs(read(`ui/${f}`))) {
      if (!externalDefs.has(name)) externalDefs.set(name, [])
      externalDefs.get(name).push(...values)
    }
  }
  assert.ok(externalDefs.size >= 10, `只收集到 ${externalDefs.size} 個外部變數定義，間接掃描可能是空的`)
  const found = scan(read('ui/parts/style-shell.css'), externalDefs)
  assert.equal(found.decls.length, 52, `圓角宣告應恰 52 條，實測 ${found.decls.length} 條，多一條少一條都要同步改這裡的釘值`)
  assert.deepEqual(found.exact, [], 'border-radius 的 4px 要改 var(--radius-1)')
  assert.equal(found.tokenUses, 6, `圓角 token 應恰 6 處，實測 ${found.tokenUses} 處（遷移前 0 處）`)
  assert.equal(found.px.length, 37, `圓角寫死 px 應恰 37 處，實測 ${found.px.length} 處（遷移前 43 處）`)
  assert.deepEqual(found.nonPx, [], '圓角不准用 rem／em／pt 等非 px 長度繞過 token，百分比除外')
})

test('#2105 圓角掃描規則：等值異寫與非 token var 備援都算寫死，只有 var(--radius-1…) 備援免計', () => {
  assert.deepEqual(scan('.a{border-radius:4px;border-top-left-radius:3px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-1,4px);padding:4px;width:4px}').exact, [])
  assert.deepEqual(scan('.a{border-radius:calc(4px + 1px)}').exact.map(d => d.px), ['4px'])
  assert.equal(scan('.a{border-radius:var(--radius-1)}').tokenUses, 1)
  assert.deepEqual(scan('/* .a{border-radius:4px} */ .b{border-radius:3px}').exact, [])
  assert.deepEqual(scan('.a{BORDER-RADIUS:4PX;border-bottom-right-radius:4.0px;-moz-border-radius:04px}').exact.map(d => d.px), ['4PX', '4.0px', '04px'])
  assert.deepEqual(scan('.a{border-radius:4e0px .4e1px}').exact.map(d => d.px), ['4e0px', '.4e1px'])
  assert.deepEqual(scan('.a{border-radius:VAR( --radius-1 , 4px )}').exact, [])
  assert.equal(scan('.a{border-radius:VAR( --radius-1 , 4px )}').tokenUses, 1)
  assert.deepEqual(scan('.a{border-radius:var(--undefined,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--RADIUS-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-10,4px)}').exact.map(d => d.px), ['4px'])
  assert.equal(scan('.a{border-radius:var(--radius-10)}').tokenUses, 0)
  assert.deepEqual(scan('.a{--custom:4px;border-radius:var(--custom)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{--custom:var(--radius-1,4px);border-radius:var(--custom)}').exact, [])
  assert.deepEqual(scan('.a{--a:var(--b);--b:var(--a);border-radius:var(--a)}').exact, [])
  assert.equal(scan('.a{border-radius:xvar(--radius-1)}').tokenUses, 0)
  assert.deepEqual(scan('.a{-webkit-border-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{-webkit-border-top-left-radius:4PX}').exact.map(d => d.px), ['4PX'])
  assert.deepEqual(scan('.a{border-radius:4px 3px;border-top-left-radius:4px}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scan('.a{border-radius:4PX;border-bottom-right-radius:4.0px;border-start-start-radius:4.00Px}').exact.map(d => d.px), ['4PX', '4.0px', '4.00Px'])
  assert.deepEqual(scan('.a{border-radius:4.5px;border-top-right-radius:3.9PX}').exact, [])
  assert.deepEqual(scan('.a{border-radius:4.5e0px}').px.map(d => d.px), ['4.5e0px'])
  assert.deepEqual(scan('.a{border-radius:4e0px;border-top-left-radius:.4e1px;border-bottom-left-radius:400e-2px;border-bottom-right-radius:0.04e2px}').exact.map(d => d.px), ['4e0px', '.4e1px', '400e-2px', '0.04e2px'])
  assert.deepEqual(scan('.a{border-radius:4E+0PX}').exact.map(d => d.px), ['4E+0PX'])
  assert.deepEqual(scan('.a{-moz-border-radius:04px;-MOZ-BORDER-TOP-LEFT-RADIUS:4PX}').exact.map(d => d.px), ['04px', '4PX'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-2,4px);border-top-left-radius:var(--radius-11,4px);border-bottom-left-radius:var(--brand-radius,4px)}').exact.map(d => d.px), ['4px', '4px', '4px'])
  assert.deepEqual(scan('.a{border-radius:var(--x,calc(4px))}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--x,var(--radius-1,4px))}').exact, [])
  assert.deepEqual(scan('.a{border-radius:calc(var(--radius-1) + 1px)}').exact, [])
  assert.deepEqual(scan('.a{border-radius:var(--radius-1,calc(2px + 2px))}').exact, [])
  assert.equal(scan('.a{border-radius:var(--radius-1);border-top-left-radius:VAR(--radius-1,4px)}').tokenUses, 2)
  assert.deepEqual(scan('.a{border-radius:xvar(--radius-1,4px);-webkit-border-radius:my-var(--radius-1,4px);border-top-left-radius:-var(--radius-1,4px)}').exact.map(d => d.px), ['4px', '4px', '4px'])
  assert.deepEqual(scan('.a{--custom:4.0PX;border-top-left-radius:var(--custom)}').exact.map(d => d.px), ['4.0PX'])
  assert.deepEqual(scan('.a{--a:var(--b);--b:4e0px;border-radius:var(--a)}').exact.map(d => d.px), ['4e0px'])
  assert.deepEqual(scan('.a{border-radius:var(--x,4e0px);border-top-left-radius:calc(4e0px);border-bottom-left-radius:var(--radius-1,4e0px)}').exact.map(d => d.px), ['4e0px', '4e0px'])
  assert.deepEqual(scan('.a{border-radius:.25rem;border-top-left-radius:3pt;border-bottom-left-radius:1.058mm;border-bottom-right-radius:.25em}').nonPx.map(d => d.px), ['.25rem', '3pt', '1.058mm', '.25em'])
  assert.deepEqual(scan('.a{border-radius:50%;border-top-left-radius:60% 22%}').nonPx, [])
  assert.deepEqual(scan('.a{--r:.25rem;border-radius:var(--r)}').nonPx.map(d => d.px), ['.25rem'])
  assert.deepEqual(scan('@property --r{syntax:"<length>";inherits:false;initial-value:4px} .a{border-radius:var(--r)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('@property --r{syntax:"<length>";inherits:false;initial-value:.25rem} .a{border-radius:var(--r)}').nonPx.map(d => d.px), ['.25rem'])
  assert.deepEqual(scan('.a{clip-path:inset(0 round 4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{-webkit-clip-path:inset(0 round .25rem)}').nonPx.map(d => d.px), ['.25rem'])
  assert.deepEqual(scan('.a{clip-path:inset(0 round var(--radius-1))}').exact, [])
  assert.equal(scan('.a{clip-path:inset(0 round var(--radius-1))}').tokenUses, 1)
  assert.deepEqual(scan('.a{clip-path:circle(50%)}').decls, [])
  assert.deepEqual(scan('.a{border-start-start-radius:4px;border-end-end-radius:4PX}').exact.map(d => d.px), ['4px', '4PX'])
  assert.deepEqual(scan('.a{&:hover{color:red}border-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radiu\\73:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{content:"/*";border-radius:4px;--x:"*/"}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{clip-path:inset(0 r\\6fund 4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{-moz-border-radius-topleft:4px;-khtml-border-radius:4px}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scan('.a{border-radius:4p\\78}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:calc(2px + 2px);border-top-left-radius:calc(4 * 1px);border-bottom-left-radius:calc(8px / 2)}').exact.map(d => d.px), ['calc=4px', 'calc=4px', 'calc=4px'])
  assert.deepEqual(scan('.a{border-radius:calc(2px + 3px)}').exact, [])
  assert.deepEqual(scan('.a{border-radius:1cqw;border-top-left-radius:1svmin;border-bottom-left-radius:1dvmax}').nonPx.map(d => d.px), ['1cqw', '1svmin', '1dvmax'])
  assert.deepEqual(scan('.a{border-radius:var(--r)}', new Map([['--r', ['4px']]])).exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{--\\72:4px;border-radius:var(--r)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('@property --\\72{syntax:"<length>";initial-value:4px} .a{border-radius:var(--r)}').exact.map(d => d.px), ['4px'])
})

test('#2105 載入 style-shell 的頁面都有以 link href 真載入定義 token 的 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('style-shell.css'))
  assert.ok(loading.length >= 8, `只找到 ${loading.length} 個載入 style-shell.css 的頁面`)
  for (const f of loading) {
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--radius-1) 卻沒以 link href 載入 kit.css`)
  }
  assert.equal(loadsKitCss('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->'), false)
  assert.equal(loadsKitCss('themes/base/kit.css'), false)
  assert.equal(loadsKitCss('<link data-href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css.evil">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss("<link rel='stylesheet' href='../../themes/base/kit.css'>"), true)
  assert.equal(loadsKitCss('<LINK REL=stylesheet HREF=../../themes/base/kit.css>'), true)
  assert.equal(loadsKitCss('<link rel=stylesheet href=../../themes/base/kit.css/>'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css"/>'), true)
  assert.equal(loadsKitCss('<link rel=stylesheet href=../../themes/base/kit.css />'), true)
})
