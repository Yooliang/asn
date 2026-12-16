import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const bareCss = css => css.replace(/\/\*[\s\S]*?\*\//g, '')

function radiusDecls(css) {
  return [...bareCss(css).matchAll(/(?:^|[;{])\s*((?:--asn-switch-radius|--asn-radius|(?:-webkit-|-moz-)?border(?:-[a-z]+)*-radius))\s*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1], value: m[2].trim() }))
}

function withoutRadiusVarFallbacks(value) {
  let out = ''
  let rest = value
  for (;;) {
    const m = /(?<![\w-])[Vv][Aa][Rr]\(\s*--radius-1(?![\w-])/.exec(rest)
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
  return [...withoutRadiusVarFallbacks(value).matchAll(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?px)\b/gi)].map(m => m[1])
}

function scan(css) {
  const decls = radiusDecls(css)
  const px = decls.flatMap(d => hardcodedPx(d.value).map(v => ({ ...d, px: v })))
  return {
    decls,
    px,
    exact: px.filter(d => parseFloat(d.px) === 4),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/(?<![\w-])[Vv][Aa][Rr]\(\s*--radius-1\s*(?:,|\))/g) ?? []).length, 0),
  }
}

function radiusTokenClasses(css) {
  const classes = new Set()
  for (const rule of bareCss(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/(?<![\w-])var\(\s*--asn-(?:switch-)?radius\s*(?:,|\))/i.test(rule[2])) continue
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
  for (const tag of bare.matchAll(/<link\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attrs = {}
    for (const a of tag[0].matchAll(/(?<![\w:-])(href|rel)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+))/gi)) {
      attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4]
    }
    if (!/(?:^|\s)stylesheet(?:\s|$)/i.test(attrs.rel ?? '')) continue
    if (/^(?:[^/]+\/)*themes\/base\/kit\.css(?:[?#].*)?$/i.test((attrs.href ?? '').trim())) return true
  }
  return false
}

function kitlessClassViolations(html, files, classes) {
  if (loadsKitCss(html)) return []
  return files.flatMap(({ file, text }) => classes.filter(cls => usesClass(text, cls)).map(cls => `${file} 用到 ${cls}`))
}

test('#2105 token 前提：kit.css 去註釋後 --radius-1 恰定義 1 處、值為 4px', () => {
  const defs = [...bareCss(read('ui/themes/base/kit.css')).matchAll(/--radius-1\s*:\s*([^;}]+)/g)].map(m => m[1].trim())
  assert.deepEqual(defs, ['4px'])
  const fake = '/* --radius-1:9px; */ :root{--radius-1:4px}'
  assert.deepEqual([...bareCss(fake).matchAll(/--radius-1\s*:\s*([^;}]+)/g)].map(m => m[1].trim()), ['4px'])
})

test('#2105 parts 圓角：等於 token 值的寫死 px 歸零，token 用處不少於 2，剩餘寫死 px 不多於 3', () => {
  const found = scan(read('ui/parts/parts.css'))
  assert.ok(found.decls.length >= 5, `只掃到 ${found.decls.length} 條圓角宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], '圓角 4px 要改 var(--radius-1)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 2, `圓角 token 只剩 ${found.tokenUses} 處，少於遷移後的 2 處`)
  assert.ok(found.px.length <= 3, `圓角寫死 px 剩 ${found.px.length} 處，高於遷移後的 3 處（遷移前 4 處）`)
  const switchDefs = found.decls.filter(d => d.prop === '--asn-switch-radius').map(d => d.value)
  assert.deepEqual(switchDefs, ['var(--radius-1)', '999px', '999px'], '預設走 token，modern／line 的 999px 覆寫照舊')
})

test('#2105 圓角掃描規則：只看圓角宣告，只有 var(--radius-1) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，大小寫、小數、科學記號與 -webkit- 前綴都掃', () => {
  assert.deepEqual(scan('.a{border-radius:4px;-webkit-border-radius:4PX;-moz-border-radius:4.0px}').exact.map(d => d.px), ['4px', '4PX', '4.0px'])
  assert.deepEqual(scan('.a{border-radius:4e0px;-webkit-border-radius:40e-1px;border-top-left-radius:.4e1px}').exact.map(d => d.px), ['4e0px', '40e-1px', '.4e1px'])
  assert.deepEqual(scan('.a{border-radius:4E+0PX;-webkit-border-radius:400e-2px}').exact.map(d => d.px), ['4E+0PX', '400e-2px'])
  assert.deepEqual(scan('.a{border-radius:3px;-webkit-border-radius:999px}').exact, [])
  assert.deepEqual(scan('.a{border-radius:var(--radius-1,4px);-webkit-border-radius:VAR( --radius-1 , 4e0px )}').exact, [])
  assert.deepEqual(scan('.a{border-radius:var(--x,4px);-webkit-border-radius:calc(4px)}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-2,4px);-webkit-border-radius:var(--radius-1x,4px)}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scan('.a{border-radius:xvar(--radius-1,4px);-webkit-border-radius:my-var(--radius-1,4px)}').exact.map(d => d.px), ['4px', '4px'])
  assert.equal(scan('.a{border-radius:xvar(--radius-1);-webkit-border-radius:var(--radius-1)}').tokenUses, 1)
  assert.deepEqual(scan('.a{padding:4px;font-size:4px;width:4px}').exact, [])
  assert.deepEqual(scan('/* .a{border-radius:4px} */ .b{border-radius:3px}').exact, [])
  assert.deepEqual(radiusTokenClasses('.a{border-radius:var(--asn-radius)} .b{border-radius:var(--asn-switch-radius)} .c{border-radius:4px}'), ['a', 'b'])
  assert.equal(usesClass('location.search', 'search'), false)
  assert.equal(usesClass('<div class="asn-toggle-track">', 'asn-toggle-track'), true)
  assert.equal(usesClass('asn-toggle-track-x x-asn-toggle-track', 'asn-toggle-track'), false)
})

test('#2105 載入 parts.css 的頁面都有以真 link rel stylesheet 載入定義 token 的 kit.css（toast 還沒載 kit.css 時，toast 目錄含子目錄的檔都不能用遷移的圓角規則）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('parts/parts.css'))
  assert.ok(loading.length >= 2, `只找到 ${loading.length} 個載入 parts.css 的頁面`)
  for (const f of loading) {
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--radius-1) 卻沒載入 kit.css`)
  }
  const classes = radiusTokenClasses(read('ui/parts/parts.css'))
  assert.ok(classes.includes('asn-toggle-track') && classes.includes('asn-card'), `導出的 class 清單不完整：${classes}`)
  const toastDir = path.join(root, 'ui/pages/toast')
  const toastFiles = fs.readdirSync(toastDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => fs.statSync(path.join(toastDir, f)).isFile())
    .map(f => `ui/pages/toast/${f}`)
  assert.ok(toastFiles.includes('ui/pages/toast/toast.html') && toastFiles.length >= 2, `只找到 ${toastFiles.length} 個 toast 檔`)
  const violations = kitlessClassViolations(
    read('ui/pages/toast/toast.html'),
    toastFiles.map(file => ({ file, text: read(file) })),
    classes,
  )
  assert.deepEqual(violations, [], 'toast 還沒載入 kit.css，要先讓 toast 載入 kit.css 才能用遷移的圓角規則')
})

test('#2105 toast kit.css 判定：註釋假連結、data-href、kit.css.evil、沒有 rel stylesheet 都不算載入，真 link 才跳過 class 掃描', () => {
  const files = [{ file: 'ui/pages/toast/sub/probe.js', text: '<div class="asn-toggle-track">' }]
  const expected = ['ui/pages/toast/sub/probe.js 用到 asn-toggle-track']
  assert.deepEqual(kitlessClassViolations('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->', files, ['asn-toggle-track']), expected)
  assert.equal(loadsKitCss('themes/base/kit.css'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" data-href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css.evil">'), false)
  assert.equal(loadsKitCss('<link href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="preload" href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss("<link href='../../themes/base/kit.css' rel='stylesheet'>"), true)
  assert.equal(loadsKitCss('<LINK REL=stylesheet HREF=../../themes/base/kit.css>'), true)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css"/>'), true)
  assert.deepEqual(kitlessClassViolations('<link rel="stylesheet" href="../../themes/base/kit.css">', files, ['asn-toggle-track']), [])
})
