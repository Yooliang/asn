import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')

function radiusDecls(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...bare.matchAll(/(?:^|[;{])\s*(border(?:-[a-z]+)*-radius)\s*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1], value: m[2].trim() }))
}

function withoutRadiusVarFallbacks(value) {
  let out = ''
  let rest = value
  for (;;) {
    const m = /[Vv][Aa][Rr]\(\s*--radius-1(?![\w-])/.exec(rest)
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
  const withoutRadiusVars = withoutRadiusVarFallbacks(value)
  return [...withoutRadiusVars.matchAll(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?px)\b/gi)].map(m => m[1])
}

function radiusTokenClasses(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const classes = new Set()
  for (const rule of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const uses = radiusDecls(`{${rule[2]}}`)
      .reduce((n, d) => n + (d.value.match(/[Vv][Aa][Rr]\(\s*--radius-1\s*(?:,|\))/g) ?? []).length, 0)
    if (!uses) continue
    const selector = rule[1].replace(/\[[^\]]*\]/g, '')
    for (const cls of selector.matchAll(/\.([A-Za-z_-][\w-]*)/g)) classes.add(cls[1])
  }
  return [...classes]
}

function usesClass(text, cls) {
  return new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(text.replaceAll('location.search', 'location'))
}

function loadsKitCss(html) {
  const bare = html.replace(/<!--[\s\S]*?(?:--!?>|$)/g, '')
  return /<link\b(?:[^>"']|"[^"]*"|'[^']*')*?(?<![\w:-])href\s*=\s*(?:"(?:[^"]*\/)?themes\/base\/kit\.css(?:[?#][^"]*)?\s*"|'(?:[^']*\/)?themes\/base\/kit\.css(?:[?#][^']*)?\s*'|(?:[^\s"'`=<>]*\/)?themes\/base\/kit\.css(?:[?#][^\s"'`=<>]*)?(?=[\s/>]))/i.test(bare)
}

function kitlessClassViolations(html, files, classes) {
  if (loadsKitCss(html)) return []
  return files.flatMap(({ file, text }) => classes.filter(cls => usesClass(text, cls)).map(cls => `${file} 用到 ${cls}`))
}

function scan(css) {
  const decls = radiusDecls(css)
  const px = decls.flatMap(d => hardcodedPx(d.value).map(v => ({ ...d, px: v })))
  return {
    decls,
    px,
    exact: px.filter(d => parseFloat(d.px) === 4),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/[Vv][Aa][Rr]\(\s*--radius-1\s*(?:,|\))/g) ?? []).length, 0),
  }
}

test('#2105 token 前提：kit.css 的 :root 定義 --radius-1 為 4px', () => {
  const kit = read('ui/themes/base/kit.css')
  assert.match(kit, /:root\{[^}]*--radius-1:4px\b/, '--radius-1 應在 :root 定義為 4px')
})

test('#2105 style-chat-media 圓角：等於 --radius-1 的寫死 4px 歸零，token 用處不少於 8，剩餘寫死 px 不多於 11', () => {
  const found = scan(read('ui/parts/style-chat-media.css'))
  assert.ok(found.decls.length >= 23, `只掃到 ${found.decls.length} 條圓角宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'border-radius 裡的 4px 要改 var(--radius-1)')
  assert.ok(found.tokenUses >= 8, `圓角 token 只剩 ${found.tokenUses} 處，少於這片遷移的 8 處`)
  assert.ok(found.px.length <= 11, `圓角寫死 px 剩 ${found.px.length} 處，高於遷移後的 11 處（遷移前 19 處）`)
})

test('#2105 圓角掃描規則：只看 border-radius 與四角長寫，只有 var(--radius-1) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，px 大小寫、小數與科學記號寫法正規化後比對', () => {
  assert.deepEqual(scan('.a{border-radius:4px 3px;border-top-left-radius:4px}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scan('.a{border-radius:4PX;border-bottom-right-radius:4.0px;border-start-start-radius:4.00Px}').exact.map(d => d.px), ['4PX', '4.0px', '4.00Px'])
  assert.deepEqual(scan('.a{border-radius:4.5px;border-top-right-radius:3.9PX}').exact, [])
  assert.deepEqual(scan('.a{border-radius:4e0px;border-top-left-radius:.4e1px;border-bottom-left-radius:400e-2px;border-bottom-right-radius:0.04e2px}').exact.map(d => d.px), ['4e0px', '.4e1px', '400e-2px', '0.04e2px'])
  assert.deepEqual(scan('.a{border-radius:4E+0PX}').exact.map(d => d.px), ['4E+0PX'])
  assert.deepEqual(scan('.a{border-radius:var(--x,4e0px);border-top-left-radius:calc(4e0px);border-bottom-left-radius:var(--radius-1,4e0px)}').exact.map(d => d.px), ['4e0px', '4e0px'])
  assert.deepEqual(scan('.a{border-radius:4.5e0px}').exact, [])
  assert.deepEqual(scan('.a{border-radius:4.5e0px}').px.map(d => d.px), ['4.5e0px'])
  assert.deepEqual(scan('.a{BORDER-RADIUS:4px;Border-Top-Left-Radius:4PX}').exact.map(d => d.px), ['4px', '4PX'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-1,4px);border:4px solid red;padding:4px;width:4px}').exact, [])
  assert.deepEqual(scan('.a{border-radius:VAR( --radius-1 , 4px )}').exact, [])
  assert.deepEqual(scan('.a{border-radius:var(--radius-1,calc(2px + 2px))}').exact, [])
  assert.deepEqual(scan('.a{border-radius:var(--x,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--x,4.0PX)}').exact.map(d => d.px), ['4.0PX'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-2,4px);border-top-left-radius:var(--radius-11,4px);border-bottom-left-radius:var(--brand-radius,4px)}').exact.map(d => d.px), ['4px', '4px', '4px'])
  assert.deepEqual(scan('.a{border-radius:var(--x,calc(4px))}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--x,var(--radius-1,4px))}').exact, [])
  assert.deepEqual(scan('.a{border-radius:calc(4px + 1px) 3px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:calc(var(--radius-1) + 1px)}').exact, [])
  assert.equal(scan('.a{border-radius:var(--radius-1);border-top-left-radius:var(--radius-1,4px)}').tokenUses, 2)
  assert.equal(scan('.a{border-radius:VAR(--radius-1,4px);border-top-left-radius:var(--x,4px)}').tokenUses, 1)
  assert.deepEqual(scan('/* .a{border-radius:4px} */ .b{border-radius:3px}').exact, [])
  assert.deepEqual(
    radiusTokenClasses('.a .b{border-radius:var(--radius-1)} .c{border-radius:4px} .d,.e{border-top-left-radius:var(--radius-1)} .f{padding:var(--radius-1)} @media (min-width:1px){.g{border-radius:VAR(--radius-1,4px)}} /* .h{border-radius:var(--radius-1)} */'),
    ['a', 'b', 'd', 'e', 'g'],
  )
  assert.equal(usesClass('location.search', 'search'), false)
  assert.equal(usesClass('<div class="filecard">', 'filecard'), true)
  assert.equal(usesClass("querySelector('.filecard')", 'filecard'), true)
  assert.equal(usesClass('filecard-x x-filecard', 'filecard'), false)
})

test('#2105 載入 style-chat-media 的頁面除 toast 外都有載入定義 token 的 kit.css（toast 還沒載 kit.css 時，toast 目錄含子目錄與所有副檔名的檔都不能用遷移的圓角規則）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('parts/style-chat-media.css'))
  assert.ok(loading.length >= 9, `只找到 ${loading.length} 個載入 style-chat-media.css 的頁面`)
  assert.ok(loading.includes('toast/toast.html'), '載入清單應含 toast/toast.html，toast 例外才守得住')
  for (const f of loading) {
    if (f === 'toast/toast.html') continue
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--radius-1) 卻沒載入 kit.css`)
  }
  const radiusClasses = radiusTokenClasses(read('ui/parts/style-chat-media.css'))
  assert.ok(radiusClasses.length >= 9, `只從 style-chat-media.css 導出 ${radiusClasses.length} 個用到 var(--radius-1) 的 class，守門可能是空的`)
  for (const cls of ['photo', 'att-acts', 'pv-body', 'doc-paper', 'filecard', 'an-msg', 'settings', 'set-code', 'connect-card']) {
    assert.ok(radiusClasses.includes(cls), `導出的 class 清單應含 ${cls}，導出規則可能壞了`)
  }
  const toastDir = path.join(root, 'ui/pages/toast')
  const toastFiles = fs.readdirSync(toastDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => fs.statSync(path.join(toastDir, f)).isFile())
    .map(f => `ui/pages/toast/${f}`)
  assert.ok(toastFiles.includes('ui/pages/toast/toast.html') && toastFiles.length >= 2, `只找到 ${toastFiles.length} 個 toast 檔`)
  const violations = kitlessClassViolations(
    read('ui/pages/toast/toast.html'),
    toastFiles.map(file => ({ file, text: read(file) })),
    radiusClasses,
  )
  assert.deepEqual(violations, [], 'toast 還沒載入 kit.css，要先讓 toast 載入 kit.css 才能用遷移的圓角規則')
})

test('#2105 toast kit.css 判定：註釋裡的假連結不算載入，子目錄用到 filecard 照樣抓，真 link 才跳過 class 掃描', () => {
  const files = [{ file: 'ui/pages/toast/sub/probe.js', text: '<div class="filecard">' }]
  const expected = ['ui/pages/toast/sub/probe.js 用到 filecard']
  assert.deepEqual(kitlessClassViolations('<!-- themes/base/kit.css -->', files, ['filecard']), expected)
  assert.deepEqual(kitlessClassViolations('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->', files, ['filecard']), expected)
  assert.equal(loadsKitCss('themes/base/kit.css'), false)
  assert.equal(loadsKitCss('<link data-href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css.evil">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss("<link href='../../themes/base/kit.css'>"), true)
  assert.equal(loadsKitCss('<LINK HREF=../../themes/base/kit.css>'), true)
  assert.deepEqual(kitlessClassViolations('<link rel="stylesheet" href="../../themes/base/kit.css">', files, ['filecard']), [])
})
