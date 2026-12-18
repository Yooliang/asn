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
  return [...stripComments(css).matchAll(/(?:^|[;{])\s*((?:padding|margin|scroll-padding|scroll-margin|(?:grid-)?(?:row-|column-)?gap)(?:-[a-z]+)*)\s*:([^;}]+)/gi)]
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
  return [...text.matchAll(/(?<![\w.])([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?px)\b/gi)]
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

function spDefinitions(css) {
  return [...stripComments(css).matchAll(/(?:^|[;{])\s*(--sp-[1-5])\s*:([^;}]+)/g)]
    .map(m => ({ token: m[1], value: m[2].trim() }))
}

function scan(css) {
  const decls = spacingDecls(css)
  const props = customProps(css)
  const px = decls.flatMap(d => hardcodedPx(d.value, props).map(v => ({ ...d, ...v })))
  return {
    decls,
    px,
    exact: px.filter(d => EXACT.has(Math.abs(parseFloat(d.px)))),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/(?<![\w-])[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?:,|\))/g) ?? []).length, 0),
  }
}

function spacingTokenClasses(css) {
  const bare = stripComments(css)
  const classes = new Set()
  for (const rule of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/(?<![\w-])[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?:,|\))/.test(rule[2])) continue
    const selector = rule[1].replace(/\[[^\]]*\]/g, '')
    for (const cls of selector.matchAll(/\.([A-Za-z_-][\w-]*)/g)) classes.add(cls[1])
  }
  return [...classes]
}


test('#2105 token 前提：kit.css 的間距變數值與畫面規範第五節一致', () => {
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
})

test('#2105 style-settings 間距：等於 token 值的寫死 px 歸零，token 用處不少於 188，剩餘寫死 px 不多於 142', () => {
  const found = scan(read('ui/parts/style-settings.css'))
  assert.ok(found.decls.length > 300, `只掃到 ${found.decls.length} 條間距宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 188, `間距 token 只剩 ${found.tokenUses} 處，少於 188 處（#4366 貼上確認換共用確認框後；遷移後 194 處；#4341 刪雲端配對抽屜的死樣式又少 4 處）`)
  assert.ok(found.px.length <= 142, `間距寫死 px 剩 ${found.px.length} 處，高於遷移後的 142 處（遷移前 275 處）`)
})

test('#2105 間距掃描規則：只看 padding／margin／gap（含 grid-gap 類與 scroll 間距），只有 var(--sp-1)～var(--sp-5) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，屬性名與 px 大小寫、小數與科學記號正規化後比對，自訂變數間接寫死追定義、假 var 不豁免', () => {
  assert.deepEqual(scan('.a{padding:8px 10px;margin-top:4px;gap:6px}').exact.map(d => d.px), ['8px', '4px'])
  assert.deepEqual(scan('.a{padding:12PX;margin:4.0px;gap:16.00Px;row-gap:24.000pX}').exact.map(d => d.px), ['12PX', '4.0px', '16.00Px', '24.000pX'])
  assert.deepEqual(scan('.a{PADDING:12px;Margin-Top:4PX;GRID-GAP:8px;Grid-Row-Gap:16px;grid-column-gap:24px}').exact.map(d => d.px), ['12px', '4PX', '8px', '16px', '24px'])
  assert.deepEqual(scan('.a{padding:4e0px;margin:1.2e1px;gap:8E0PX;row-gap:.8e1px;column-gap:2.4e+1px;grid-gap:16e-0px}').exact.map(d => d.px), ['4e0px', '1.2e1px', '8E0PX', '.8e1px', '2.4e+1px', '16e-0px'])
  assert.deepEqual(scan('.a{padding:12.5px;margin:4.5PX;gap:8.1px;row-gap:1.25e1px}').exact, [])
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
  assert.deepEqual(scan('.a{margin:-8px;padding:+12px}').exact.map(d => d.px), ['-8px', '+12px'])
  assert.deepEqual(scan('.a{scroll-margin-top:8px;scroll-padding-bottom:12PX}').exact.map(d => d.px), ['8px', '12PX'])
  assert.deepEqual(scan('.a{--pad:12px;padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{--pad:var(--pad2);--pad2:1.6e1px;padding:var(--pad)}').exact.map(d => d.px), ['1.6e1px'])
  assert.deepEqual(scan('.a{--pad:6px}.b{--pad:8px;padding:var(--pad)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{--pad:var(--pad);padding:var(--pad,6px)}').exact, [])
  assert.deepEqual(scan('.a{padding:xvar(--sp-2,12px);margin:my-var(--sp-3,8px)}').exact.map(d => d.px), ['12px', '8px'])
  assert.equal(scan('.a{padding:xvar(--sp-2);margin:my-var(--sp-3)}').tokenUses, 0)
  assert.deepEqual(
    spacingTokenClasses('.a .b{padding:var(--sp-2)} .c{gap:8px} .d,.e{margin:var(--sp-1)} @media (min-width:1px){.f{padding:var(--sp-3)}} /* .g{padding:var(--sp-4)} */'),
    ['a', 'b', 'd', 'e', 'f'],
  )
  assert.deepEqual(spacingTokenClasses('.g{padding:var(--sp-6)} .h{padding:xvar(--sp-2)} .i{padding:var(--SP-3)} .j{padding:var(--sp-22)} .k{padding:VAR( --sp-2 )}'), ['k'])
})


test('#2105 載入 style-settings 的頁面都有載入定義 token 的 kit.css（toast 例外：它的畫面不用這份的間距規則）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('parts/style-settings.css'))
  assert.ok(loading.length >= 8, `只找到 ${loading.length} 個載入 style-settings.css 的頁面`)
  for (const f of loading) {
    if (f === 'toast/toast.html') continue
    assert.ok(read(`ui/pages/${f}`).includes('themes/base/kit.css'), `${f} 用了 var(--sp-…) 卻沒載入 kit.css`)
  }
  const spClasses = spacingTokenClasses(read('ui/parts/style-settings.css'))
  assert.ok(spClasses.length >= 100, `只從 style-settings.css 導出 ${spClasses.length} 個用到 var(--sp-…) 的 class，守門可能是空的`)
  assert.ok(spClasses.includes('launch-cwds'), '導出的 class 清單應含 launch-cwds，導出規則可能壞了')
  const toastFiles = fs.readdirSync(path.join(root, 'ui/pages/toast'), { recursive: true })
    .filter(f => /\.(html|js|mjs)$/.test(String(f)))
    .map(f => `ui/pages/toast/${String(f).split(path.sep).join('/')}`)
  assert.ok(toastFiles.length >= 2, `只找到 ${toastFiles.length} 個 toast 檔案`)
  for (const file of toastFiles) {
    const text = read(file)
    for (const cls of spClasses) {
      assert.ok(!new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(text), `${file} 用到 ${cls}，要先讓 toast 載入 kit.css`)
    }
  }
})
