import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const TOKENS = { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' }
const EXACT = new Set(Object.values(TOKENS).map(v => parseFloat(v)))

function spacingDecls(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...bare.matchAll(/(?:^|[;{])\s*((?:padding|margin|gap|row-gap|column-gap|grid-gap|grid-row-gap|grid-column-gap|scroll-padding|scroll-margin)(?:-[a-z]+)*)\s*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1], value: m[2].trim() }))
}

function withoutSpVarFallbacks(value) {
  let out = ''
  let rest = value
  for (;;) {
    const m = /[Vv][Aa][Rr]\(\s*--sp-[1-5](?![\w-])/.exec(rest)
    if (!m) return out + rest
    let depth = 0
    let end = -1
    for (let i = m.index + m[0].indexOf('('); i < rest.length; i++) {
      if (rest[i] === '(') depth++
      else if (rest[i] === ')' && --depth === 0) { end = i; break }
    }
    if (end === -1) return out + rest
    out += `${rest.slice(0, m.index)}var()`
    rest = rest.slice(end + 1)
  }
}

function hardcodedPx(value) {
  const withoutSpVars = withoutSpVarFallbacks(value)
  return [...withoutSpVars.matchAll(/(?<![\w.])([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?px)\b/gi)].map(m => m[1])
}

function scan(css) {
  const decls = spacingDecls(css)
  const px = decls.flatMap(d => hardcodedPx(d.value).map(v => ({ ...d, px: v })))
  return {
    decls,
    px,
    exact: px.filter(d => EXACT.has(Math.abs(parseFloat(d.px)))),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?:,|\))/g) ?? []).length, 0),
  }
}

test('#2105 token 前提：kit.css 的間距變數值與畫面規範第五節一致', () => {
  const kit = read('ui/themes/base/kit.css')
  for (const [name, value] of Object.entries(TOKENS)) {
    assert.match(kit, new RegExp(`${name}:${value}\\b`), `${name} 應為 ${value}`)
  }
})

test('#2105 group 間距：等於 token 值的寫死 px 歸零，token 用處不少於 38，剩餘寫死 px 不多於 63', () => {
  const found = scan(read('ui/themes/base/group.css'))
  assert.ok(found.decls.length > 50, `只掃到 ${found.decls.length} 條間距宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 38, `間距 token 只剩 ${found.tokenUses} 處，少於這片遷移的 38 處`)
  assert.ok(found.px.length <= 63, `間距寫死 px 剩 ${found.px.length} 處，高於遷移後的 63 處（遷移前 101 處）`)
})

test('#2105 間距掃描規則：只看 padding／margin／gap（含 grid-gap 類），只有 var(--sp-1)～var(--sp-5) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，屬性名與 px 大小寫、小數與科學記號正規化後比對', () => {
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
})

test('#2105 載入 group.css 的頁面都有載入定義 token 的 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('themes/base/group.css'))
  assert.ok(loading.length >= 3, `只找到 ${loading.length} 個載入 group.css 的頁面`)
  for (const f of loading) {
    assert.ok(read(`ui/pages/${f}`).includes('themes/base/kit.css'), `${f} 用了 var(--sp-…) 卻沒載入 kit.css`)
  }
})
