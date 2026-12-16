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
  return [...bare.matchAll(/(?:^|[;{])\s*((?:padding|margin|(?:grid-)?(?:row-|column-)?gap)(?:-[a-z]+)*)\s*:([^;}]+)/gi)]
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
  return [...withoutSpVars.matchAll(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?px)\b/gi)].map(m => m[1])
}

function scan(css) {
  const decls = spacingDecls(css)
  const px = decls.flatMap(d => hardcodedPx(d.value).map(v => ({ ...d, px: v })))
  return {
    decls,
    px,
    exact: px.filter(d => EXACT.has(parseFloat(d.px))),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?:,|\))/g) ?? []).length, 0),
  }
}

function kitSelectors(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...bare.matchAll(/([^{}]+)\{/g)]
    .map(m => m[1].trim())
    .filter(s => s && !s.startsWith('@'))
    .flatMap(s => s.split(',').map(x => x.trim()))
}

test('#2105 token 前提：kit.css 的間距變數值與畫面規範第五節一致', () => {
  const kit = read('ui/themes/base/kit.css')
  for (const [name, value] of Object.entries(TOKENS)) {
    assert.match(kit, new RegExp(`${name}:${value}\\b`), `${name} 應為 ${value}`)
  }
})

test('#2105 style.css 間距：等於 token 值的寫死 px 歸零，token 用處不少於 91，剩餘寫死 px 不多於 112', () => {
  const found = scan(read('ui/themes/base/style.css'))
  assert.ok(found.decls.length >= 199, `只掃到 ${found.decls.length} 條間距宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 91, `間距 token 只剩 ${found.tokenUses} 處，少於遷移後的 91 處`)
  assert.ok(found.px.length <= 112, `間距寫死 px 剩 ${found.px.length} 處，高於遷移後的 112 處（遷移前 198 處）`)
})

test('#2105 間距掃描規則：只看 padding／margin／gap，只有 var(--sp-1)～var(--sp-5) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，px 大小寫、小數與科學記號寫法正規化後比對', () => {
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
  assert.deepEqual(scan(':root{--chat-gap:8px}').exact, [])
})

test('#2105 載入 style.css 的頁面都有載入定義 token 的 kit.css（toast 也補上了，不再例外）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('themes/base/style.css'))
  assert.ok(loading.length >= 9, `只找到 ${loading.length} 個載入 style.css 的頁面`)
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
