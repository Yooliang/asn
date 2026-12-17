import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const MOBILE_FS = { '--fs-1': '12px', '--fs-2': '14px', '--fs-3': '16px', '--fs-4': '18px' }
const EXACT = new Set(Object.values(MOBILE_FS).map(v => parseFloat(v)))

function declsOf(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...bare.matchAll(/(?:^|[;{])\s*(font-size|font|(?:padding|margin|gap|row-gap|column-gap|grid-gap|grid-row-gap|grid-column-gap)(?:-[a-z]+)*)\s*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: m[2].trim() }))
}

function withoutTokenVarFallbacks(value) {
  let out = ''
  let rest = value
  for (;;) {
    const m = /[Vv][Aa][Rr]\(\s*--(?:fs-[1-4]|sp-[1-5])(?![\w-])/.exec(rest)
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
  return [...withoutTokenVarFallbacks(value).matchAll(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?px)\b/gi)].map(m => m[1])
}

function scan(css) {
  const decls = declsOf(css)
  const font = decls.filter(d => d.prop === 'font-size' || d.prop === 'font')
  const spacing = decls.filter(d => d.prop !== 'font-size' && d.prop !== 'font')
  const px = font.flatMap(d => hardcodedPx(d.value).map(v => ({ ...d, px: v })))
  const spacingPx = spacing.flatMap(d => hardcodedPx(d.value).map(v => ({ ...d, px: v })))
  return {
    decls,
    font,
    spacing,
    px,
    spacingPx,
    exact: px.filter(d => EXACT.has(parseFloat(d.px))),
    tokenUses: font.reduce((n, d) => n + (d.value.match(/[Vv][Aa][Rr]\(\s*--fs-[1-4]\s*(?:,|\))/g) ?? []).length, 0),
  }
}

test('#2105 token 前提：kit.css 的 .m-body 字級變數與畫面規範第五節一致，且全樹只有 kit.css 定義字級變數', () => {
  const kit = read('ui/themes/base/kit.css')
  const mBody = kit.match(/\.m-body\{([^}]*)\}/)
  assert.ok(mBody, 'kit.css 找不到 .m-body 字級定義')
  for (const [name, value] of Object.entries(MOBILE_FS)) {
    assert.match(mBody[1], new RegExp(`${name}:${value}\\b`), `.m-body 的 ${name} 應為 ${value}`)
  }
  const uiDir = path.join(root, 'ui')
  const cssFiles = fs.readdirSync(uiDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css'))
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 份 CSS，守門可能是空的`)
  for (const f of cssFiles) {
    if (f === 'themes/base/kit.css') continue
    assert.ok(!/--fs-[1-4]\s*:/.test(read(`ui/${f}`)), `ui/${f} 重新定義了字級變數，token 值不再逐一相等`)
  }
})

test('#2105 mobile-page 字級：寫死 px 歸零，body.m-body 用 var(--fs-3)（手機 16px），間距與 font 簡寫寫死 px 也歸零', () => {
  const css = read('ui/themes/base/mobile-page.css')
  const found = scan(css)
  assert.ok(found.decls.length >= 2, `只掃到 ${found.decls.length} 條字級／間距宣告，守門可能是空的`)
  assert.equal(found.font.length, 1, `mobile-page.css 應只有 1 條 font-size／font，掃到 ${found.font.length} 條`)
  assert.deepEqual(found.px, [], 'font-size／font 裡寫死 px 要改 var(--fs-1)～var(--fs-4)（畫面規範第五節）')
  assert.deepEqual(found.spacingPx, [], '間距宣告（padding／margin／gap／grid-gap 等）裡寫死 px 要改間距 token，不准只解析不擋')
  assert.equal(found.tokenUses, 1, `字級 token 用處應為 1，掃到 ${found.tokenUses}`)
  assert.match(css, /body\.m-body\{font-size:var\(--fs-3\);/, 'body.m-body 字級應為 var(--fs-3)，在 .m-body 下等於改前的 16px')
})

test('#2105 字級掃描規則：大小寫、小數、科學記號與開頭小數正規化，只有 var(--fs-1)～var(--fs-4) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，font 簡寫與間距宣告含 grid-gap 的 px 一併擋', () => {
  assert.deepEqual(scan('.a{font-size:16px}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scan('.a{FONT-SIZE:16PX}').exact.map(d => d.px), ['16PX'])
  assert.deepEqual(scan('.a{font-size:16.0px}').exact.map(d => d.px), ['16.0px'])
  assert.deepEqual(scan('.a{font-size:16.5px}').exact, [])
  assert.deepEqual(scan('.a{font-size:var(--fs-3,16px)}').exact, [])
  assert.deepEqual(scan('.a{font-size:VAR( --fs-3 , 16px )}').exact, [])
  assert.deepEqual(scan('.a{font-size:var(--x,16px)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scan('.a{font-size:var(--fs-5,16px)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scan('.a{font-size:calc(16px)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scan('/* .a{font-size:16px} */ .b{font-size:var(--fs-3)}').exact, [])
  assert.equal(scan('.a{font-size:VAR(--fs-3,16px)}').tokenUses, 1)
  assert.deepEqual(scan('.a{font-size:1.6e1px}').exact.map(d => d.px), ['1.6e1px'])
  assert.deepEqual(scan('.a{font-size:16e0px}').exact.map(d => d.px), ['16e0px'])
  assert.deepEqual(scan('.a{font-size:.16e2px}').exact.map(d => d.px), ['.16e2px'])
  assert.deepEqual(scan('.a{font-size:1.60e+1px}').exact.map(d => d.px), ['1.60e+1px'])
  assert.deepEqual(scan('.a{font-size:.5px}').px.map(d => d.px), ['.5px'])
  assert.deepEqual(scan('.a{font-size:.5px}').exact, [])
  assert.deepEqual(scan('.a{font:16px/1.5 sans-serif}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scan('.a{FONT:italic bold 1.6e1px/1.5 sans-serif}').exact.map(d => d.px), ['1.6e1px'])
  assert.deepEqual(scan('.a{font:var(--fs-3,16px)/1.5 sans-serif}').px, [])
  assert.deepEqual(declsOf('.a{font-family:sans-serif;font-weight:700}'), [])
  assert.deepEqual(
    declsOf('.a{grid-gap:8px;grid-row-gap:4px;grid-column-gap:12px;gap:16px}').map(d => d.prop),
    ['grid-gap', 'grid-row-gap', 'grid-column-gap', 'gap'],
  )
  assert.deepEqual(scan('.a{grid-gap:8px}').spacingPx.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{margin:8px}').spacingPx.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{margin-top:.5e1px;padding:var(--sp-2,8px)}').spacingPx.map(d => d.px), ['.5e1px'])
  assert.deepEqual(scan('.a{margin:0;gap:var(--sp-2)}').spacingPx, [])
})

test('#2105 載入 mobile-page 的頁面都有載入定義 token 的 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('themes/base/mobile-page.css'))
  assert.ok(loading.length >= 1, `只找到 ${loading.length} 個載入 mobile-page.css 的頁面`)
  for (const f of loading) {
    assert.ok(read(`ui/pages/${f}`).includes('themes/base/kit.css'), `${f} 用了 var(--fs-…) 卻沒載入 kit.css`)
  }
})
