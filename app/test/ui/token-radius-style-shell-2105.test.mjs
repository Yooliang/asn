import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const TOKEN_NAME = /^--radius-1$/

function radiusDecls(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...bare.matchAll(/(?:^|[;{])\s*((?:-webkit-|-moz-)?border(?:-[a-z]+)*-radius)\s*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: m[2].trim() }))
}

function customDefs(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const defs = new Map()
  for (const m of bare.matchAll(/(?:^|[;{])\s*(--[\w-]+)\s*:([^;}]+)/g)) {
    if (!defs.has(m[1])) defs.set(m[1], [])
    defs.get(m[1]).push(m[2].trim())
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

function plainPx(text) {
  return [...text.matchAll(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?px)\b/gi)].map(m => m[1])
}

function hardcodedPx(value, defs, seen = new Set()) {
  const found = []
  let at = 0
  for (const span of varSpans(value)) {
    found.push(...plainPx(value.slice(at, span.start)))
    if (!TOKEN_NAME.test(span.name)) {
      if (!/^--[\w-]+$/.test(span.name)) found.push(...plainPx(span.name))
      const next = new Set(seen)
      next.add(span.name)
      if (defs.has(span.name) && !seen.has(span.name)) {
        for (const def of defs.get(span.name)) found.push(...hardcodedPx(def, defs, next))
      }
      if (span.fallback !== null) found.push(...hardcodedPx(span.fallback, defs, next))
    }
    at = span.end
  }
  found.push(...plainPx(value.slice(at)))
  return found
}

function scan(css) {
  const decls = radiusDecls(css)
  const defs = customDefs(css)
  const px = decls.flatMap(d => hardcodedPx(d.value, defs).map(v => ({ ...d, px: v })))
  return {
    decls,
    px,
    exact: px.filter(d => parseFloat(d.px) === 4),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/(?<![\w-])[Vv][Aa][Rr]\(\s*--radius-1\s*(?=[,)])/g) ?? []).length, 0),
  }
}

function stylesheetHrefs(html) {
  const bare = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template\s*>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, '')
  const hrefs = []
  for (const tag of bare.matchAll(/<link\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attrs = {}
    for (const a of tag[0].matchAll(/(?<![\w:-])([a-zA-Z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/g)) {
      if (a[1].toLowerCase() === 'link') continue
      if (!(a[1].toLowerCase() in attrs)) attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? ''
    }
    const relValue = (attrs.rel ?? '').toLowerCase().split(/\s+/)
    if (!relValue.includes('stylesheet') || relValue.includes('alternate')) continue
    if ('disabled' in attrs) continue
    if (attrs.type && attrs.type.trim().toLowerCase() !== 'text/css') continue
    const media = (attrs.media ?? '').trim().toLowerCase()
    if (media && !/(^|,)\s*(all|screen)\b/.test(media) && !/^not\s+(print|speech)\b/.test(media)) continue
    if (attrs.href) hrefs.push(attrs.href)
  }
  return hrefs
}

test('#2105 token 前提：kit.css 的 --radius-1 為 4px，且全樹只有這一處定義', () => {
  const kit = read('ui/themes/base/kit.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const defs = [...kit.matchAll(/--radius-1\s*:\s*([^;}]+)/g)].map(m => m[1].trim())
  assert.deepEqual(defs, ['4px'], `kit.css 的 --radius-1 定義應恰一處且為 4px，實測 ${JSON.stringify(defs)}`)
  const rootBlocks = [...kit.matchAll(/:root\s*\{([^}]*)\}/g)].map(m => m[1])
  assert.ok(rootBlocks.some(b => /(?<![\w-])--radius-1\s*:\s*4px(?![\w.])/.test(b)), 'kit.css 的 --radius-1 要定義在 :root 裡')
  const uiDir = path.join(root, 'ui')
  const cssFiles = fs.readdirSync(uiDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css'))
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 份 CSS，守門可能是空的`)
  for (const f of cssFiles) {
    if (f === 'themes/base/kit.css') continue
    const bare = read(`ui/${f}`).replace(/\/\*[\s\S]*?\*\//g, '')
    assert.ok(!/--radius-1\s*:/.test(bare), `ui/${f} 重新定義了 --radius-1，token 值不再逐一相等`)
  }
})

test('#2105 style-shell 圓角：等於 token 值的寫死 4px 歸零，token 用處不少於 6，剩餘寫死 px 不多於 37', () => {
  const found = scan(read('ui/parts/style-shell.css'))
  assert.ok(found.decls.length >= 50, `只掃到 ${found.decls.length} 條圓角宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'border-radius 的 4px 要改 var(--radius-1)')
  assert.ok(found.tokenUses >= 6, `圓角 token 只剩 ${found.tokenUses} 處，少於遷移後的 6 處（遷移前 0 處）`)
  assert.ok(found.px.length <= 37, `圓角寫死 px 剩 ${found.px.length} 處，高於遷移後的 37 處（遷移前 43 處）`)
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
})

test('#2105 載入 style-shell 的頁面都有真載入定義 token 的 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = []
  for (const f of pages) {
    const dir = path.posix.dirname(`ui/pages/${f}`)
    const resolved = stylesheetHrefs(read(`ui/pages/${f}`))
      .map(href => path.posix.normalize(path.posix.join(dir, href.split(/[?#]/)[0])))
    if (resolved.includes('ui/parts/style-shell.css')) loading.push({ f, resolved })
  }
  assert.ok(loading.length >= 8,`只找到 ${loading.length} 個載入 style-shell.css 的頁面`)
  for (const { f, resolved } of loading) {
    assert.ok(resolved.includes('ui/themes/base/kit.css'), `${f} 用了 var(--radius-1) 卻沒真載入 kit.css`)
  }
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" href="../../themes/base/kit.css">'), ['../../themes/base/kit.css'])
  assert.deepEqual(stylesheetHrefs('<!-- <link rel="stylesheet" href="kit.css"> -->'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="alternate stylesheet" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" media="print" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<script>const s = "<link rel=stylesheet href=kit.css>"</script>'), [])
  assert.deepEqual(stylesheetHrefs('<link rel=stylesheet href=../../themes/base/kit.css/>'), ['../../themes/base/kit.css/'])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" data-href="../../themes/base/kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link data-rel="stylesheet" href="../../themes/base/kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" type="text/plain" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" media="not screen" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" href="other.css" href="kit.css">'), ['other.css'])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" media="print" media="screen" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<noscript><link rel="stylesheet" href="kit.css"></noscript>'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="preload" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" disabled href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" disabled="false" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<template><link rel="stylesheet" href="kit.css"></template>'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" media="screen, print" href="kit.css">'), ['kit.css'])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" type="text/css" href="kit.css">'), ['kit.css'])
})
