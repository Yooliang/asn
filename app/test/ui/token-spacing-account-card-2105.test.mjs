import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const TOKENS = { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' }
const EXACT = new Set(Object.values(TOKENS))

function spacingDecls(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...bare.matchAll(/(?:^|[;{])\s*((?:padding|margin|gap|row-gap|column-gap)(?:-[a-z]+)*)\s*:([^;}]+)/g)]
    .map(m => ({ prop: m[1], value: m[2].trim() }))
}

function hardcodedPx(value) {
  const withoutVars = value.replace(/var\([^)]*\)/g, 'var()')
  return [...withoutVars.matchAll(/(?<![\w.])(\d+(?:\.\d+)?px)\b/g)].map(m => m[1])
}

function scan(css) {
  const decls = spacingDecls(css)
  const px = decls.flatMap(d => hardcodedPx(d.value).map(v => ({ ...d, px: v })))
  return {
    decls,
    px,
    exact: px.filter(d => EXACT.has(d.px)),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/var\(--sp-[1-5]\)/g) ?? []).length, 0),
  }
}

test('#2105 token 前提：kit.css 的間距變數值與畫面規範第五節一致，且全樹只有這一處定義', () => {
  const kit = read('ui/themes/base/kit.css')
  for (const [name, value] of Object.entries(TOKENS)) {
    assert.match(kit, new RegExp(`${name}:${value}\\b`), `${name} 應為 ${value}`)
  }
  const uiDir = path.join(root, 'ui')
  const cssFiles = fs.readdirSync(uiDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css'))
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 份 CSS，守門可能是空的`)
  for (const f of cssFiles) {
    if (f === 'themes/base/kit.css') continue
    assert.ok(!/--sp-[1-5]\s*:/.test(read(`ui/${f}`)), `ui/${f} 重新定義了間距變數，token 值不再逐一相等`)
  }
})

test('#2105 account-card 間距：等於 token 值的寫死 px 歸零，token 用處不少於 25，剩餘寫死 px 不多於 12', () => {
  const found = scan(read('ui/parts/account-card.css'))
  assert.ok(found.decls.length >= 36, `只掃到 ${found.decls.length} 條間距宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 25, `間距 token 只剩 ${found.tokenUses} 處，少於遷移後的 25 處（遷移前 23 處）`)
  assert.ok(found.px.length <= 12, `間距寫死 px 剩 ${found.px.length} 處，高於遷移後的 12 處（遷移前 14 處）`)
})

test('#2105 間距掃描規則：只看 padding／margin／gap，var() 內的備援值不算寫死，calc() 裡的算', () => {
  assert.deepEqual(scan('.a{padding:1px 8px;margin-top:4px;gap:6px}').exact.map(d => d.px), ['8px', '4px'])
  assert.deepEqual(scan('.a{padding:var(--sp-2,8px) var(--sp-3);border:8px solid red;font-size:12px;width:16px}').exact, [])
  assert.deepEqual(scan('.a{padding:calc(8px + env(safe-area-inset-top,0px)) 10px}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{gap:var(--sp-2);margin:0 var(--sp-3)}').tokenUses, 2)
  assert.deepEqual(scan('/* .a{padding:8px} */ .b{gap:6px}').exact, [])
  assert.deepEqual(scan('.a{row-gap:8px;column-gap:12px;margin-inline-start:4px}').exact.map(d => d.px), ['8px', '12px', '4px'])
  assert.deepEqual(scan('.a{margin:-8px}').exact.map(d => d.px), ['8px'])
})

test('#2105 載入 account-card 的頁面都有載入定義 token 的 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('parts/account-card.css'))
  assert.ok(loading.length >= 3, `只找到 ${loading.length} 個載入 account-card.css 的頁面`)
  for (const f of loading) {
    assert.ok(read(`ui/pages/${f}`).includes('themes/base/kit.css'), `${f} 用了 var(--sp-…) 卻沒載入 kit.css`)
  }
})
