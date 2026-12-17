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

function spacingDecls(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...bare.matchAll(/(?:^|[;{])\s*((?:padding|margin|(?:grid-)?(?:row-|column-)?gap)(?:-[a-z]+)*)\s*:([^;}]+)/gi)]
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
    if (!SP_NAME.test(span.name)) {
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
  const decls = spacingDecls(css)
  const defs = customDefs(css)
  const px = decls.flatMap(d => hardcodedPx(d.value, defs).map(v => ({ ...d, px: v })))
  return {
    decls,
    px,
    exact: px.filter(d => EXACT.has(parseFloat(d.px))),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?=[,)])/g) ?? []).length, 0),
  }
}


function spacingTokenClasses(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const classes = new Set()
  for (const rule of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?:,|\))/.test(rule[2])) continue
    const selector = rule[1].replace(/\[[^\]]*\]/g, '')
    for (const cls of selector.matchAll(/\.([A-Za-z_-][\w-]*)/g)) classes.add(cls[1])
  }
  return [...classes]
}

test('#2105 token 前提：kit.css 的間距變數值與畫面規範第五節一致，且全樹只有這一處定義', () => {
  const kit = read('ui/themes/base/kit.css').replace(/\/\*[\s\S]*?\*\//g, '')
  for (const [name, value] of Object.entries(TOKENS)) {
    const defs = [...kit.matchAll(new RegExp(`${name}\\s*:\\s*([^;}]+)`, 'g'))].map(m => m[1].trim())
    assert.deepEqual(defs, [value], `${name} 在 kit.css 應恰定義一次且為 ${value}，掃到 ${JSON.stringify(defs)}`)
  }
  const uiDir = path.join(root, 'ui')
  const cssFiles = fs.readdirSync(uiDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css'))
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 份 CSS，守門可能是空的`)
  for (const f of cssFiles) {
    if (f === 'themes/base/kit.css') continue
    const bare = read(`ui/${f}`).replace(/\/\*[\s\S]*?\*\//g, '')
    assert.ok(!/--sp-[1-5]\s*:/.test(bare), `ui/${f} 重新定義了間距變數，token 值不再逐一相等`)
  }
})

test('#2105 modern 間距：等於 token 值的寫死 px 歸零，token 用處不少於 12，剩餘寫死 px 不多於 26', () => {
  const found = scan(read('ui/themes/modern/modern.css'))
  assert.ok(found.decls.length > 20, `只掃到 ${found.decls.length} 條間距宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 12, `間距 token 只剩 ${found.tokenUses} 處，少於這片遷移的 12 處`)
  assert.ok(found.px.length <= 26, `間距寫死 px 剩 ${found.px.length} 處，高於遷移後的 26 處（遷移前 38 處）`)
})


test('#2105 間距掃描規則：等值異寫、非 token var 備援與自訂變數間接寫死都算寫死，只有 var(--sp-1)～var(--sp-5) 備援免計', () => {
  assert.deepEqual(scan('.a{padding:8px 10px;margin-top:4px;gap:6px}').exact.map(d => d.px), ['8px', '4px'])
  assert.deepEqual(scan('.a{padding:12PX;margin:4.0px;gap:16.00Px;row-gap:24.000pX}').exact.map(d => d.px), ['12PX', '4.0px', '16.00Px', '24.000pX'])
  assert.deepEqual(scan('.a{padding:12.5px;margin:4.5PX;gap:8.1px}').exact, [])
  assert.deepEqual(scan('.a{padding:12e0px;margin:1.2e1px;gap:.12e2px;row-gap:1200e-2px}').exact.map(d => d.px), ['12e0px', '1.2e1px', '.12e2px', '1200e-2px'])
  assert.deepEqual(scan('.a{PADDING:12px;Margin-Top:4PX}').exact.map(d => d.px), ['12px', '4PX'])
  assert.deepEqual(scan('.a{padding:var(--sp-2,8px) var(--sp-3);border:8px solid red;font-size:12px;width:16px}').exact, [])
  assert.deepEqual(scan('.a{padding:VAR( --sp-3 , 12px )}').exact, [])
  assert.deepEqual(scan('.a{padding:var(--x,12px);margin:var(--sp-6,12px);gap:var(--sp-22,12px)}').exact.map(d => d.px), ['12px', '12px', '12px'])
  assert.deepEqual(scan('.a{padding:var(--SP-2,8px)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{--custom:8px;padding:var(--custom)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{--a:4.0px;--b:var(--a);gap:var(--b)}').exact.map(d => d.px), ['4.0px'])
  assert.deepEqual(scan('.a{--custom:var(--sp-2,8px);padding:var(--custom)}').exact, [])
  assert.deepEqual(scan('.a{--a:var(--b);--b:var(--a);padding:var(--a)}').exact, [])
  assert.deepEqual(scan('.a{padding:calc(8px + env(safe-area-inset-top,0px)) 10px}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{gap:var(--sp-2);margin:0 var(--sp-3)}').tokenUses, 2)
  assert.equal(scan('.a{gap:VAR(--sp-2);margin:0 var( --sp-3 , 12px )}').tokenUses, 2)
  assert.deepEqual(scan('/* .a{padding:8px} */ .b{gap:6px}').exact, [])
  assert.deepEqual(scan('.a{row-gap:8px;column-gap:12px;margin-inline-start:4px}').exact.map(d => d.px), ['8px', '12px', '4px'])
  assert.deepEqual(scan('.a{grid-gap:8px;grid-row-gap:12px;grid-column-gap:16px;GRID-GAP:4PX}').exact.map(d => d.px), ['8px', '12px', '16px', '4PX'])
  assert.deepEqual(scan('.a{margin:-8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding-left:clamp(8px,calc((100vw - 600px) / 3),32px)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(
    spacingTokenClasses('.a .b{padding:var(--sp-2)} .c{gap:8px} .d,.e{margin:var(--sp-1)} @media (min-width:1px){.f{padding:var(--sp-3)}} /* .g{padding:var(--sp-4)} */'),
    ['a', 'b', 'd', 'e', 'f'],
  )
  assert.deepEqual(
    spacingTokenClasses('.a{padding:VAR(--sp-3)} .b{margin:var( --sp-3 , 12px )} .c{gap:var(--sp-6)} .d{padding:var(--sp-22)} .e{padding:var(--x)}'),
    ['a', 'b'],
  )
})

test('#2105 載入 modern 的頁面都有載入定義 token 的 kit.css（toast 例外：它的畫面不用這份的間距規則）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('themes/modern/modern.css'))
  assert.ok(loading.length >= 8, `只找到 ${loading.length} 個載入 modern.css 的頁面`)
  for (const f of loading) {
    if (f === 'toast/toast.html') continue
    assert.ok(read(`ui/pages/${f}`).includes('themes/base/kit.css'), `${f} 用了 var(--sp-…) 卻沒載入 kit.css`)
  }
  const spClasses = spacingTokenClasses(read('ui/themes/modern/modern.css'))
  assert.ok(spClasses.length >= 10, `只從 modern.css 導出 ${spClasses.length} 個用到 var(--sp-…) 的 class，守門可能是空的`)
  assert.ok(spClasses.includes('compose-row'), '導出的 class 清單應含 compose-row，導出規則可能壞了')
  for (const file of ['ui/pages/toast/toast.html', 'ui/pages/toast/toast.js']) {
    const text = read(file)
    for (const cls of spClasses) {
      assert.ok(!new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(text), `${file} 用到 ${cls}，要先讓 toast 載入 kit.css`)
    }
  }
})
