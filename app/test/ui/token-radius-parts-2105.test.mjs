import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const RADIUS_VAR = /(?<![\w-])[Vv][Aa][Rr]\(\s*--radius-1(?![\w-])/

function radiusDecls(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...bare.matchAll(/(?:^|[;{])\s*((?:-webkit-)?border(?:-[a-z]+)*-radius|--asn-(?:switch-)?radius)\s*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: m[2].trim() }))
}

function withoutRadiusVarFallbacks(value) {
  let out = ''
  let rest = value
  for (;;) {
    const m = RADIUS_VAR.exec(rest)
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
    tokenUses: decls.reduce((n, d) => n + (d.value.match(new RegExp(RADIUS_VAR.source + String.raw`\s*(?:,|\))`, 'g')) ?? []).length, 0),
  }
}

function loadsKitCss(html) {
  const bare = html.replace(/<!--[\s\S]*?(?:--!?>|$)/g, '')
  for (const tag of bare.matchAll(/<link\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attrs = {}
    for (const a of tag[0].matchAll(/(?<![\w:-])([a-zA-Z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/g)) {
      if (a[1].toLowerCase() === 'link') continue
      attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? ''
    }
    if (!/^(?:[^/]+\/)*themes\/base\/kit\.css(?:[?#].*)?$/.test((attrs.href ?? '').trim())) continue
    if ((attrs.rel ?? '').trim().toLowerCase() !== 'stylesheet') continue
    if ('disabled' in attrs) continue
    const media = (attrs.media ?? '').trim().toLowerCase()
    if (media && !/(^|,)\s*(all|screen)\b/.test(media) && !/^not\s+(print|speech)\b/.test(media)) continue
    if (attrs.type && attrs.type.trim().toLowerCase() !== 'text/css') continue
    return true
  }
  return false
}

test('#2105 token 前提：kit.css 去註釋後 --radius-1 定義恰 1 處、值為 4px', () => {
  const bare = read('ui/themes/base/kit.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const defs = [...bare.matchAll(/(?<![\w-])--radius-1\s*:\s*([^;}]+)/g)].map(m => m[1].trim())
  assert.deepEqual(defs, ['4px'])
  assert.deepEqual([...'/* --radius-1:9px */ :root{--radius-1:4px}'.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?<![\w-])--radius-1\s*:\s*([^;}]+)/g)].map(m => m[1].trim()), ['4px'], '註釋裡的假定義不算')
})

test('#2105 parts 圓角：等於 token 值的寫死 px 歸零，token 用處不少於 2，modern／line 的 999px 覆寫照舊', () => {
  const css = read('ui/parts/parts.css')
  const found = scan(css)
  assert.ok(found.decls.length >= 5, `只掃到 ${found.decls.length} 條圓角宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'border-radius 與 --asn-radius／--asn-switch-radius 裡 4px 要改 var(--radius-1,4px)')
  assert.ok(found.tokenUses >= 2, `圓角 token 只剩 ${found.tokenUses} 處，少於這片遷移後的 2 處`)
  assert.equal((css.match(/--asn-switch-radius:999px/g) ?? []).length, 2, 'modern／line 開關膠囊覆寫要在')
  assert.ok(css.includes('--asn-switch-knob-radius:3px'), '旋鈕 3px 不是 token 值，照舊')
})

test('#2105 圓角掃描規則：科學記號與大小寫正規化、-webkit- 前綴照掃、只有真 var(--radius-1) 備援豁免', () => {
  assert.deepEqual(scan('.a{border-radius:4px;-webkit-border-radius:4px;border-top-left-radius:8px}').exact.map(d => d.prop), ['border-radius', '-webkit-border-radius'])
  assert.deepEqual(scan('.a{border-radius:4e0px;-webkit-border-radius:40e-1px;border-bottom-right-radius:.4e1px;BORDER-RADIUS:4E0PX}').exact.map(d => d.px), ['4e0px', '40e-1px', '.4e1px', '4E0PX'])
  assert.deepEqual(scan('.a{border-radius:4.5px;margin:4px;padding:4px;font-size:4px}').exact, [])
  assert.deepEqual(scan('.a{border-radius:var(--radius-1,4px);-webkit-border-radius:VAR( --radius-1 , 4e0px )}').exact, [])
  assert.equal(scan('.a{border-radius:VAR( --radius-1 , 4px )}').tokenUses, 1)
  assert.deepEqual(scan('.a{border-radius:var(--x,4px);-webkit-border-radius:calc(4px)}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scan('.a{border-radius:xvar(--radius-1,4px);-webkit-border-radius:my-var(--radius-1,4px);border-top-left-radius:-var(--radius-1,4px)}').exact.map(d => d.px), ['4px', '4px', '4px'])
  assert.equal(scan('.a{border-radius:xvar(--radius-1,4px)}').tokenUses, 0)
  assert.deepEqual(scan('.a{border-radius:var(--radius-10,4px);-webkit-border-radius:var(--radius-1x,4px)}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scan('/* .a{border-radius:4px} */ .b{border-radius:8px}').exact, [])
  assert.deepEqual(scan(':root{--asn-switch-radius:4px;--asn-radius:var(--radius-1,4px)}').exact.map(d => d.prop), ['--asn-switch-radius'])
})

test('#2105 載入 parts.css 的頁面都有真 link rel=stylesheet 載入定義 token 的 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('parts/parts.css'))
  assert.deepEqual(loading.sort(), ['list/list.html', 'm/m.html'])
  for (const f of loading) {
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--radius-1) 卻沒真載入 kit.css`)
  }
})

test('#2105 kit.css 真連結判定：註釋假連結、非 stylesheet、disabled、print 都不算', () => {
  assert.equal(loadsKitCss('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss("<LINK HREF='../../themes/base/kit.css' REL='stylesheet'>"), true)
  assert.equal(loadsKitCss('<link rel=stylesheet href=../../themes/base/kit.css>'), true)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css"/>'), true)
  assert.equal(loadsKitCss('<link rel="alternate stylesheet" href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="preload" href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" disabled href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" disabled="false" href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" media="print" href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" media="screen, print" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss('<link rel="stylesheet" type="text/plain" href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" data-href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css.evil">'), false)
  assert.equal(loadsKitCss('themes/base/kit.css'), false)
})
