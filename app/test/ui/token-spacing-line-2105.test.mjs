import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const TOKENS = { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' }
const EXACT = new Set(Object.values(TOKENS).map(v => parseFloat(v)))
const SP_NAME = /^--sp-[1-5]$/
const stripComments = css => css.replace(/\/\*[\s\S]*?\*\//g, '')

function spacingDecls(css) {
  return [...stripComments(css).matchAll(/(?:^|[;{])\s*((?:(?:scroll-)?(?:padding|margin)|(?:grid-)?(?:row-|column-)?gap)(?:-[a-z]+)*)\s*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: m[2].trim() }))
}

function customProps(css) {
  const props = new Map()
  for (const m of stripComments(css).matchAll(/(?:^|[;{])\s*(--[\w-]+)\s*:([^;}]+)/g)) {
    if (!props.has(m[1])) props.set(m[1], [])
    props.get(m[1]).push(m[2].trim())
  }
  return props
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

function plainPx(text, via) {
  return [...text.matchAll(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?px)\b/gi)]
    .map(m => (via ? { px: m[1], via } : { px: m[1] }))
}

function hardcodedPx(value, defs, seen = new Set(), via = null) {
  const found = []
  let at = 0
  for (const span of varSpans(value)) {
    found.push(...plainPx(value.slice(at, span.start), via))
    if (!SP_NAME.test(span.name)) {
      const innerVia = via ?? (/^--[\w-]+$/.test(span.name) ? span.name : null)
      if (!/^--[\w-]+$/.test(span.name)) found.push(...plainPx(span.name, via))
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

function spacingTokenClasses(css) {
  const bare = stripComments(css)
  const classes = new Set()
  for (const rule of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/(?<![\w-])var\(--sp-/i.test(rule[2])) continue
    const selector = rule[1].replace(/\[[^\]]*\]/g, '')
    for (const cls of selector.matchAll(/\.([A-Za-z_-][\w-]*)/g)) classes.add(cls[1])
  }
  return [...classes]
}

function usesClass(text, cls) {
  return new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(text.replaceAll('location.search', 'location'))
}

function stylesheetHrefs(html) {
  const bare = html
    .replace(/<!--[\s\S]*?(?:--!?>|$)/g, '')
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

function loadsKitCss(html) {
  return stylesheetHrefs(html).some(href => /^(?:[^?#]*\/)?themes\/base\/kit\.css(?:[?#][^]*)?$/.test(href.trim()))
}

function kitlessClassViolations(html, files, classes) {
  if (loadsKitCss(html)) return []
  return files.flatMap(({ file, text }) => classes.filter(cls => usesClass(text, cls)).map(cls => `${file} 用到 ${cls}`))
}

function scan(css) {
  const decls = spacingDecls(css)
  const props = customProps(css)
  const px = decls.flatMap(d => hardcodedPx(d.value, props).map(v => ({ ...d, ...v })))
  return {
    decls,
    px,
    exact: px.filter(d => EXACT.has(parseFloat(d.px))),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/(?<![\w-])[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?:,|\))/g) ?? []).length, 0),
  }
}

function spDefinitions(css) {
  const definitions = new Map()
  for (const m of stripComments(css).matchAll(/(?<![\w-])(--sp-[\w-]+)\s*:\s*([^;}]+)/gi)) {
    if (!definitions.has(m[1])) definitions.set(m[1], [])
    definitions.get(m[1]).push(m[2].trim().toLowerCase())
  }
  return definitions
}

function cssFiles(dirAbs, baseRel) {
  const out = []
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = `${baseRel}/${entry.name}`
    if (entry.isDirectory()) out.push(...cssFiles(path.join(dirAbs, entry.name), rel))
    else if (entry.name.endsWith('.css')) out.push(rel)
  }
  return out
}

test('#2105 token 前提：kit.css 的間距變數恰定義一次、值與畫面規範第五節一致，全樹其他 CSS 不重定義', () => {
  const definitions = spDefinitions(read('ui/themes/base/kit.css'))
  assert.deepEqual([...definitions.keys()].sort(), Object.keys(TOKENS).sort(), 'kit.css 的 --sp-* 只能是畫面規範第五節那五個')
  for (const [name, value] of Object.entries(TOKENS)) {
    assert.deepEqual(definitions.get(name), [value], `${name} 應恰定義一次且為 ${value}`)
  }
  const others = cssFiles(path.join(root, 'ui'), 'ui').filter(f => f !== 'ui/themes/base/kit.css')
  assert.ok(others.length >= 20, `只掃到 ${others.length} 支其他 CSS，守門可能是空的`)
  for (const f of others) {
    assert.deepEqual([...spDefinitions(read(f)).keys()], [], `${f} 不准重定義 --sp-*，token 只在 kit.css 定義`)
  }
  assert.deepEqual([...spDefinitions(':root[data-skin="line"]{--sp-2:99px}').keys()], ['--sp-2'], '皮膚覆寫 --sp-* 要抓得到')
  assert.deepEqual([...spDefinitions('/* --sp-2:9px */ .a{padding:var(--sp-2)}').keys()], [], '註釋裡的假定義與引用不算')
})

test('#2105 line 間距：等於 token 值的寫死 px 歸零，token 用處不少於 34，剩餘寫死 px 不多於 65', () => {
  const found = scan(read('ui/themes/line/line.css'))
  assert.ok(found.decls.length > 50, `只掃到 ${found.decls.length} 條間距宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 34, `間距 token 只剩 ${found.tokenUses} 處，少於這片遷移的 34 處`)
  assert.ok(found.px.length <= 65, `間距寫死 px 剩 ${found.px.length} 處，高於遷移後的 65 處（遷移前 99 處）`)
  assert.deepEqual(found.px.filter(d => d.via), [], 'line.css 間距不准經自訂變數間接寫死 px')
})

test('#2105 間距掃描規則：只看 padding／margin／gap／scroll-padding／scroll-margin，只有 var(--sp-1)～var(--sp-5) 的備援值不算寫死，其他 var() 備援、calc() 裡與自訂變數間接寫死的照算，px 大小寫、小數與科學記號寫法正規化後比對', () => {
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
  assert.deepEqual(scan('.a{grid-gap:8px;grid-row-gap:12px;grid-column-gap:4px;GRID-GAP:16PX}').exact.map(d => d.px), ['8px', '12px', '4px', '16PX'])
  assert.deepEqual(scan('.a{margin:-8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:xvar(--sp-2,8px);margin:my-var(--sp-2,8px)}').exact.map(d => d.px), ['8px', '8px'], '名字像 var 的函式不算真 var()，備援不豁免')
  assert.equal(scan('.a{gap:xvar(--sp-1);padding:my-var(--sp-3)}').tokenUses, 0, '假 var 裡的 token 不算 token 用處')
  assert.deepEqual(scan(':root{--zq:8px}').exact, [], '只定義、沒被間距宣告用到，不算')
  assert.deepEqual(scan('.x{--zq:8px;padding:var(--zq)}').exact.map(d => [d.px, d.via]), [['8px', '--zq']], '自訂變數間接寫死要追定義')
  assert.deepEqual(scan(':root{--zq:var(--sp-2,8px)} .a{padding:var(--zq)}').exact, [], '定義走 token 備援不算寫死')
  assert.deepEqual(scan(':root{--a:var(--b);--b:1.2e1PX} .a{gap:var(--a)}').exact.map(d => [d.px, d.via]), [['1.2e1PX', '--a']], '鏈式定義也要追')
  assert.deepEqual(scan(':root{--a:var(--b);--b:var(--a)} .a{gap:var(--a)}').exact, [], '循環定義不無限追')
  assert.deepEqual(scan(':root{--a:6px} :root[data-skin="line"]{--a:16px} .a{gap:var(--a)}').exact.map(d => d.px), ['16px'], '多定義全掃，皮膚覆寫成 token 值也算寫死')
  assert.deepEqual(scan('.a{padding:var(--x,var(--y,8px))}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:var(--SP-2,8px)}').exact.map(d => d.px), ['8px'], '自訂變數名分大小寫，--SP-2 不是 token')
  assert.deepEqual(scan('.a{scroll-padding:8px;scroll-margin-top:12PX;scroll-padding-inline-start:4px;scroll-margin-block:16px;SCROLL-PADDING-BOTTOM:24px}').exact.map(d => d.px), ['8px', '12PX', '4px', '16px', '24px'], 'scroll-padding／scroll-margin 含邏輯屬性照算間距')
  assert.deepEqual(
    spacingTokenClasses('.a .b{padding:var(--sp-2)} .c{gap:8px} .d,.e{margin:var(--sp-1)} @media (min-width:1px){.f{padding:var(--sp-3)}} /* .g{padding:var(--sp-4)} */'),
    ['a', 'b', 'd', 'e', 'f'],
  )
  assert.equal(usesClass('location.search', 'search'), false)
  assert.equal(usesClass('<div class="compose-row">', 'compose-row'), true)
  assert.equal(usesClass("querySelector('.compose-row')", 'compose-row'), true)
  assert.equal(usesClass('compose-row-x x-compose-row', 'compose-row'), false)
})

test('#2105 載入 line.css 的頁面都有載入定義 token 的 kit.css（toast 還沒載 kit.css 時，toast 目錄含子目錄與所有副檔名的檔都不能用遷移的間距規則）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('themes/line/line.css'))
  assert.ok(loading.length >= 9, `只找到 ${loading.length} 個載入 line.css 的頁面`)
  for (const f of loading.filter(f => f !== 'toast/toast.html')) {
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--sp-…) 卻沒載入 kit.css`)
  }
  const spClasses = spacingTokenClasses(read('ui/themes/line/line.css'))
  assert.ok(spClasses.length >= 20, `只從 line.css 導出 ${spClasses.length} 個用到 var(--sp-…) 的 class，守門可能是空的`)
  assert.ok(spClasses.includes('compose-row') && spClasses.includes('buddy') && spClasses.includes('empty-list'), '導出的 class 清單應含 compose-row、buddy 與 empty-list，導出規則可能壞了')
  const toastDir = path.join(root, 'ui/pages/toast')
  const toastFiles = fs.readdirSync(toastDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => fs.statSync(path.join(toastDir, f)).isFile())
    .map(f => `ui/pages/toast/${f}`)
  assert.ok(toastFiles.includes('ui/pages/toast/toast.html') && toastFiles.length >= 2, `只找到 ${toastFiles.length} 個 toast 檔`)
  const violations = kitlessClassViolations(
    read('ui/pages/toast/toast.html'),
    toastFiles.map(file => ({ file, text: read(file) })),
    spClasses,
  )
  assert.deepEqual(violations, [], 'toast 還沒載入 kit.css，要先讓 toast 載入 kit.css 才能用遷移的間距規則')
})

test('#2105 toast kit.css 判定：註釋裡的假連結不算載入，子目錄用到 compose-row 照樣抓，真 link 才跳過 class 掃描', () => {
  const files = [{ file: 'ui/pages/toast/sub/probe.js', text: '<div class="compose-row">' }]
  const expected = ['ui/pages/toast/sub/probe.js 用到 compose-row']
  assert.deepEqual(kitlessClassViolations('<!-- themes/base/kit.css -->', files, ['compose-row']), expected)
  assert.deepEqual(kitlessClassViolations('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->', files, ['compose-row']), expected)
  assert.equal(loadsKitCss('themes/base/kit.css'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" data-href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css.evil">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss("<link rel='stylesheet' href='../../themes/base/kit.css'>"), true)
  assert.equal(loadsKitCss('<LINK REL=stylesheet HREF=../../themes/base/kit.css>'), true)
  assert.equal(loadsKitCss('<link href="../../themes/base/kit.css">'), false, '沒 rel=stylesheet 不算載入')
  assert.equal(loadsKitCss('<link rel="icon" href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="alternate stylesheet" href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" disabled href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" type="text/plain" href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" type="text/css" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss('<link rel="stylesheet" media="print" href="../../themes/base/kit.css">'), false, 'media=print 不算畫面載入')
  assert.equal(loadsKitCss('<link rel="stylesheet" media="screen" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss('<link rel="stylesheet" media="not screen" href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link data-rel="stylesheet" href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<script>const s = "<link rel=stylesheet href=../../themes/base/kit.css>"</script>'), false)
  assert.equal(loadsKitCss('<template><link rel="stylesheet" href="../../themes/base/kit.css"></template>'), false)
  assert.equal(loadsKitCss('<noscript><link rel="stylesheet" href="../../themes/base/kit.css"></noscript>'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="other.css" href="../../themes/base/kit.css">'), false, '重複屬性以第一個為準')
  assert.equal(loadsKitCss('<link rel="stylesheet" media="print" media="screen" href="../../themes/base/kit.css">'), false)
  assert.deepEqual(kitlessClassViolations('<link rel="stylesheet" media="print" href="../../themes/base/kit.css">', files, ['compose-row']), expected)
  assert.deepEqual(kitlessClassViolations('<link rel="stylesheet" href="../../themes/base/kit.css">', files, ['compose-row']), [])
})
