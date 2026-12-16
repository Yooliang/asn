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

function spacingTokenClasses(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const classes = new Set()
  for (const rule of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!rule[2].includes('var(--sp-')) continue
    const selector = rule[1].replace(/\[[^\]]*\]/g, '')
    for (const cls of selector.matchAll(/\.([A-Za-z_-][\w-]*)/g)) classes.add(cls[1])
  }
  return [...classes]
}

function usesClass(text, cls) {
  return new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(text.replaceAll('location.search', 'location'))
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

test('#2105 token 前提：kit.css 的間距變數值與畫面規範第五節一致', () => {
  const kit = read('ui/themes/base/kit.css')
  for (const [name, value] of Object.entries(TOKENS)) {
    assert.match(kit, new RegExp(`${name}:${value}\\b`), `${name} 應為 ${value}`)
  }
})

test('#2105 voice-screen 間距：等於 token 值的寫死 px 歸零，token 用處不少於 4，剩餘寫死 px 不多於 8', () => {
  const found = scan(read('ui/parts/voice-screen.css'))
  assert.ok(found.decls.length > 5, `只掃到 ${found.decls.length} 條間距宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 4, `間距 token 只剩 ${found.tokenUses} 處，少於這片遷移的 4 處`)
  assert.ok(found.px.length <= 8, `間距寫死 px 剩 ${found.px.length} 處，高於遷移後的 8 處（遷移前 12 處）`)
})

test('#2105 間距掃描規則：只看 padding／margin／gap，var() 內的備援值不算寫死，calc() 裡的算', () => {
  assert.deepEqual(scan('.a{padding:8px 10px;margin-top:4px;gap:6px}').exact.map(d => d.px), ['8px', '4px'])
  assert.deepEqual(scan('.a{padding:var(--sp-2,8px) var(--sp-3);border:8px solid red;font-size:12px;width:16px}').exact, [])
  assert.deepEqual(scan('.a{padding:calc(8px + env(safe-area-inset-top,0px)) 10px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:calc(env(safe-area-inset-top,0px) + var(--sp-5)) 20px}').exact, [])
  assert.equal(scan('.a{gap:var(--sp-2);margin:0 var(--sp-3)}').tokenUses, 2)
  assert.deepEqual(scan('/* .a{padding:8px} */ .b{gap:6px}').exact, [])
  assert.deepEqual(scan('.a{row-gap:8px;column-gap:12px;margin-inline-start:4px}').exact.map(d => d.px), ['8px', '12px', '4px'])
  assert.deepEqual(scan('.a{margin:-8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(
    spacingTokenClasses('.a .b{padding:var(--sp-2)} .c{gap:8px} .d,.e{margin:var(--sp-1)} @media (min-width:1px){.f{padding:var(--sp-3)}} /* .g{padding:var(--sp-4)} */'),
    ['a', 'b', 'd', 'e', 'f'],
  )
  assert.equal(usesClass('location.search', 'search'), false)
  assert.equal(usesClass('<div class="voice-screen">', 'voice-screen'), true)
  assert.equal(usesClass("querySelector('.voice-screen')", 'voice-screen'), true)
  assert.equal(usesClass('voice-screen-x x-voice-screen', 'voice-screen'), false)
})

test('#2105 載入 voice-screen 的頁面都有載入定義 token 的 kit.css（toast 例外：它不載入這份、畫面也不用遷移的間距規則）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('parts/voice-screen.css'))
  assert.ok(loading.length >= 2, `只找到 ${loading.length} 個載入 voice-screen.css 的頁面`)
  for (const f of loading) {
    if (f === 'toast/toast.html') continue
    assert.ok(read(`ui/pages/${f}`).includes('themes/base/kit.css'), `${f} 用了 var(--sp-…) 卻沒載入 kit.css`)
  }
  const spClasses = spacingTokenClasses(read('ui/parts/voice-screen.css'))
  assert.ok(spClasses.length >= 4, `只從 voice-screen.css 導出 ${spClasses.length} 個用到 var(--sp-…) 的 class，守門可能是空的`)
  assert.ok(spClasses.includes('voice-screen'), '導出的 class 清單應含 voice-screen，導出規則可能壞了')
  const toastFiles = fs.readdirSync(path.join(root, 'ui/pages/toast'))
    .filter(f => /\.(?:html|js|mjs)$/.test(f))
    .map(f => `ui/pages/toast/${f}`)
  assert.ok(toastFiles.includes('ui/pages/toast/toast.html') && toastFiles.length >= 2, `只找到 ${toastFiles.length} 個 toast 檔`)
  for (const file of toastFiles) {
    const text = read(file)
    for (const cls of spClasses) {
      assert.ok(!usesClass(text, cls), `${file} 用到 ${cls}，要先讓 toast 載入 kit.css`)
    }
  }
})
