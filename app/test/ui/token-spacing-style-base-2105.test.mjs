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
  return [...text.matchAll(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?px)\b/gi)]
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

function kitSelectors(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...bare.matchAll(/([^{}]+)\{/g)]
    .map(m => m[1].trim())
    .filter(s => s && !s.startsWith('@'))
    .flatMap(s => s.split(',').map(x => x.trim()))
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
  assert.deepEqual([...spDefinitions(':root{--sp-2:9px}').keys()], ['--sp-2'], '重定義要抓得到')
  assert.deepEqual([...spDefinitions('/* --sp-2:9px */ .a{padding:var(--sp-2)}').keys()], [], '註釋裡的假定義與引用不算')
})

test('#2105 style.css 間距：等於 token 值的寫死 px 歸零，token 用處不少於 87，剩餘寫死 px 不多於 114', () => {
  const found = scan(read('ui/themes/base/style.css'))
  assert.ok(found.decls.length >= 191, `只掃到 ${found.decls.length} 條間距宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 87, `間距 token 只剩 ${found.tokenUses} 處，少於遷移後的 87 處`)
  assert.ok(found.px.length <= 114, `間距寫死 px 剩 ${found.px.length} 處，高於實測的 114 處（舊掃描 112 處，加間接追到的 --usage-in:5px 四處 gap）`)
  assert.deepEqual(found.px.filter(d => d.via).map(d => [d.px, d.via]), [['5px', '--usage-in'], ['5px', '--usage-in'], ['5px', '--usage-in'], ['5px', '--usage-in']], '間接寫死只剩 --usage-in 的 5px（非 token 值）四處')
})

test('#2105 間距掃描規則：只看 padding／margin／gap，只有 var(--sp-1)～var(--sp-5) 的備援值不算寫死，其他 var() 備援、calc() 裡與自訂變數間接寫死的照算，px 大小寫、小數與科學記號寫法正規化後比對', () => {
  assert.deepEqual(scan('.a{padding:8px 10px;margin-top:4px;gap:6px}').exact.map(d => d.px), ['8px', '4px'])
  assert.deepEqual(scan('.a{padding:12PX;margin:4.0px;gap:16.00Px;row-gap:24.000pX}').exact.map(d => d.px), ['12PX', '4.0px', '16.00Px', '24.000pX'])
  assert.deepEqual(scan('.a{padding:12.5px;margin:4.5PX;gap:8.1px}').exact, [])
  assert.deepEqual(scan('.a{padding:1.2e1px;margin:1.6E1PX;gap:.8e1px;row-gap:120e-1px;column-gap:2.4E+1PX}').exact.map(d => d.px), ['1.2e1px', '1.6E1PX', '.8e1px', '120e-1px', '2.4E+1PX'])
  assert.deepEqual(scan('.a{padding:var(--x,2.4e1px);margin:var(--sp-3,1.2e1px)}').exact.map(d => d.px), ['2.4e1px'])
  assert.deepEqual(scan('.a{PADDING:12px;Margin-Top:4PX}').exact.map(d => d.px), ['12px', '4PX'])
  assert.deepEqual(scan('.a{padding:var(--sp-2,8px) var(--sp-3);border:8px solid red;font-size:12px;width:16px}').exact, [])
  assert.deepEqual(scan('.a{padding:VAR( --sp-3 , 12px )}').exact, [])
  assert.deepEqual(scan('.a{padding:var(--x,12px)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{padding:var(--sp-6,12px);margin:var(--sp-22,8px);gap:var(--brand-gap,16px)}').exact.map(d => d.px), ['12px', '8px', '16px'])
  assert.deepEqual(scan('.a{padding:calc(8px + env(safe-area-inset-top,0px)) 10px}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{gap:var(--sp-2);margin:0 var(--sp-3)}').tokenUses, 2)
  assert.equal(scan('.a{gap:VAR(--sp-2,8px);margin:var(--x,12px)}').tokenUses, 1)
  assert.deepEqual(scan('/* .a{padding:8px} */ .b{gap:6px}').exact, [])
  assert.deepEqual(scan('.a{row-gap:8px;column-gap:12px;margin-inline-start:4px}').exact.map(d => d.px), ['8px', '12px', '4px'])
  assert.deepEqual(scan('.a{margin:-8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{grid-gap:8px;grid-row-gap:12px;grid-column-gap:16px;GRID-GAP:4PX}').exact.map(d => d.px), ['8px', '12px', '16px', '4PX'])
  assert.deepEqual(scan(':root{--chat-gap:8px}').exact, [], '只定義、沒被間距宣告用到，不算')
  assert.deepEqual(scan(':root{--chat-gap:8px} .a{padding:var(--chat-gap)}').exact.map(d => [d.px, d.via]), [['8px', '--chat-gap']], '自訂變數間接寫死要追定義')
  assert.deepEqual(scan(':root{--chat-gap:var(--sp-2,8px)} .a{padding:var(--chat-gap)}').exact, [], '基底定義走 token 備援不算寫死')
  assert.deepEqual(scan(':root{--a:var(--b);--b:1.2e1PX} .a{gap:var(--a)}').exact.map(d => [d.px, d.via]), [['1.2e1PX', '--a']], '鏈式定義也要追')
  assert.deepEqual(scan(':root{--a:var(--b);--b:var(--a)} .a{gap:var(--a)}').exact, [], '循環定義不無限追')
  assert.deepEqual(scan(':root{--a:6px} :root[data-skin="modern"]{--a:16px} .a{gap:var(--a)}').exact.map(d => d.px), ['16px'], '皮膚覆寫成 token 值也算寫死')
  assert.deepEqual(scan('.a{padding:var(--x,var(--sp-2,8px))}').exact, [])
  assert.deepEqual(scan('.a{padding:var(--x,var(--y,8px))}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:var(--SP-2,8px)}').exact.map(d => d.px), ['8px'], '自訂變數名分大小寫，--SP-2 不是 token')
  assert.deepEqual(scan('.a{padding:xvar(--sp-2,8px);margin:my-var(--sp-2,8px)}').exact.map(d => d.px), ['8px', '8px'], '名字像 var 的函式不算真 var()')
  assert.equal(scan('.a{padding:xvar(--sp-2);margin:my-var(--sp-3)}').tokenUses, 0, '假 var 裡的 token 不算 token 用處')
  assert.deepEqual(scan('.a{scroll-margin-top:8px;scroll-padding-bottom:12PX}').exact.map(d => d.px), ['8px', '12PX'])
})

test('#2105 載入 style.css 的頁面都有載入定義 token 的 kit.css（toast 也補上了，不再例外）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('themes/base/style.css'))
  assert.ok(loading.length >= 8, `只找到 ${loading.length} 個載入 style.css 的頁面`)
  assert.ok(loading.includes('toast/toast.html'), 'toast 應在載入 style.css 的頁面清單裡，導出規則可能壞了')
  for (const f of loading) {
    assert.ok(read(`ui/pages/${f}`).includes('themes/base/kit.css'), `${f} 用了 var(--sp-…) 卻沒載入 kit.css`)
  }
})

test('#2105 kit.css 選擇器只碰 :root 變數、.m-body 與 asn-／ln- 開頭的 class，toast 補載入不會改到它自己的畫面', () => {
  const selectors = kitSelectors(read('ui/themes/base/kit.css'))
  assert.ok(selectors.length >= 50, `只導出 ${selectors.length} 個 kit.css 選擇器，守門可能是空的`)
  for (const s of selectors) {
    assert.match(s, /^(:root(\[data-skin="(modern|line)"\])?|\.m-body( \.asn-btn\.fixed)?|\.is-stack \.asn-status \.asn-status-retry|\.(asn|ln)-[\w-]+([.:#\s>+~][\s\S]*)?|to)$/, `kit.css 出現範圍外的選擇器：${s}`)
  }
  assert.deepEqual(kitSelectors('.toast{color:red} button{margin:0} .asn-btn{padding:0}').filter(s => !/^(\.(asn|ln)-|to$)/.test(s)), ['.toast', 'button'])
})
