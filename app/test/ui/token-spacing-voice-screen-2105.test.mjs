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
const stripComments = css => css.replace(/\/\*[\s\S]*?\*\//g, '')

function spacingDecls(css) {
  return [...stripComments(css).matchAll(/(?:^|[;{])\s*((?:padding|margin|scroll-padding|scroll-margin|(?:grid-)?(?:row-|column-)?gap)(?:-[a-z]+)*)\s*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: m[2].trim() }))
}

function propertyInitialValues(css) {
  const bare = stripComments(css)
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
  for (const m of stripComments(css).matchAll(/(?:^|[;{])\s*(--[\w\u0080-\uFFFF-]+)\s*:([^;}]+)/g)) {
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
    ...[...stripComments(css).matchAll(/(?:^|[;{])\s*(--sp-[1-5])\s*:([^;}]+)/g)]
      .map(m => ({ token: m[1], value: m[2].trim() })),
    ...propertyInitialValues(css)
      .filter(d => SP_NAME.test(d.name))
      .map(d => ({ token: d.name, value: d.value })),
  ]
}

function spacingTokenClasses(css) {
  const bare = stripComments(css)
  const classes = new Set()
  for (const rule of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/(?<![\w\u0080-\uFFFF-])[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?:,|\))/.test(rule[2])) continue
    const selector = rule[1].replace(/\[[^\]]*\]/g, '')
    for (const cls of selector.matchAll(/\.([A-Za-z_-][\w-]*)/g)) classes.add(cls[1].toLowerCase())
  }
  return [...classes]
}

function usesClass(text, cls) {
  return new RegExp(`(?<![\\w-])${cls}(?![\\w-])`, 'i').test(text.replaceAll('location.search', 'location'))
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
    exact: px.filter(d => EXACT.has(Math.abs(parseFloat(d.px)))),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/(?<![\w\u0080-\uFFFF-])[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?:,|\))/g) ?? []).length, 0),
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
})

test('#2105 voice-screen 間距：等於 token 值的寫死 px 歸零，token 用處不少於 4，剩餘寫死 px 不多於 8', () => {
  const found = scan(read('ui/parts/voice-screen.css'))
  assert.ok(found.decls.length > 5, `只掃到 ${found.decls.length} 條間距宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 4, `間距 token 只剩 ${found.tokenUses} 處，少於這片遷移的 4 處`)
  assert.ok(found.px.length <= 8, `間距寫死 px 剩 ${found.px.length} 處，高於遷移後的 8 處（遷移前 12 處）`)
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
  assert.equal(usesClass('<div class="voice-screen">', 'voice-screen'), true)
  assert.equal(usesClass("querySelector('.voice-screen')", 'voice-screen'), true)
  assert.equal(usesClass('voice-screen-x x-voice-screen', 'voice-screen'), false)
})

test('#2105 載入 voice-screen 的頁面都有載入定義 token 的 kit.css（toast 還沒載 kit.css 時，toast 目錄含子目錄與所有副檔名的檔都不能用遷移的間距規則）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('parts/voice-screen.css'))
  assert.ok(loading.length >= 1, `只找到 ${loading.length} 個載入 voice-screen.css 的頁面`)
  for (const f of loading) {
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--sp-…) 卻沒載入 kit.css`)
  }
  const spClasses = spacingTokenClasses(read('ui/parts/voice-screen.css'))
  assert.ok(spClasses.length >= 4, `只從 voice-screen.css 導出 ${spClasses.length} 個用到 var(--sp-…) 的 class，守門可能是空的`)
  assert.ok(spClasses.includes('voice-screen'), '導出的 class 清單應含 voice-screen，導出規則可能壞了')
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

test('#2105 toast kit.css 判定：註釋裡的假連結不算載入，子目錄用到 voice-screen 照樣抓，真 link 才跳過 class 掃描', () => {
  const files = [{ file: 'ui/pages/toast/sub/probe.js', text: '<div class="voice-screen">' }]
  const expected = ['ui/pages/toast/sub/probe.js 用到 voice-screen']
  assert.deepEqual(kitlessClassViolations('<!-- themes/base/kit.css -->', files, ['voice-screen']), expected)
  assert.deepEqual(kitlessClassViolations('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->', files, ['voice-screen']), expected)
  assert.equal(loadsKitCss('themes/base/kit.css'), false)
  assert.equal(loadsKitCss('<link data-href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css.evil">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss("<link rel='stylesheet' href='../../themes/base/kit.css'>"), true)
  assert.equal(loadsKitCss('<LINK REL=stylesheet HREF=../../themes/base/kit.css>'), true)
  assert.equal(loadsKitCss('<link rel=stylesheet href=../../themes/base/kit.css/>'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css"/>'), true)
  assert.equal(loadsKitCss('<link rel=stylesheet href=../../themes/base/kit.css />'), true)
  assert.deepEqual(kitlessClassViolations('<link rel="stylesheet" href="../../themes/base/kit.css">', files, ['voice-screen']), [])
})

test('#2105 kit.css 載入判定只有一份：account-card／chat-media／relogin-drawer／voice-screen 四支守門都匯入共用 helper，不自己定義、不用字串包含判定', () => {
  const files = [
    'token-spacing-account-card-2105.test.mjs',
    'token-spacing-chat-media-2105.test.mjs',
    'token-spacing-relogin-drawer-2105.test.mjs',
    'token-spacing-voice-screen-2105.test.mjs',
  ]
  for (const file of files) {
    const text = read(`test/ui/${file}`)
    assert.match(text, /import \{ loadsKitCss \} from '\.\.\/helpers\/kit-css-load\.mjs'/, `${file} 要匯入共用的 loadsKitCss`)
    assert.doesNotMatch(text, /function loadsKitCss\s*\(/, `${file} 不准自己再定義一份 loadsKitCss`)
    assert.doesNotMatch(text, /\.includes\(\s*['"]themes\/base\/kit\.css['"]\s*\)/, `${file} 不准用字串包含判定 kit.css 載入`)
  }
})
