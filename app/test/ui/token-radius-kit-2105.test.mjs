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
  return [...withoutRadiusVarFallbacks(value).matchAll(/(?<![\w.])(\d+(?:\.\d+)?px)\b/gi)].map(m => m[1])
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

test('#2105 token 前提：kit.css 的 --radius-1 為 4px', () => {
  assert.match(read('ui/themes/base/kit.css'), /--radius-1:4px\b/)
})

test('#2105 kit 圓角：等於 token 值的寫死 4px 歸零，token 用處不少於 5，剩餘寫死 px 不多於 1', () => {
  const found = scan(read('ui/themes/base/kit.css'))
  assert.ok(found.decls.length > 5, `只掃到 ${found.decls.length} 條圓角宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'border-radius 的 4px 要改 var(--radius-1)')
  assert.ok(found.tokenUses >= 5, `圓角 token 只剩 ${found.tokenUses} 處，少於遷移後的 5 處（遷移前 3 處）`)
  assert.ok(found.px.length <= 1, `圓角寫死 px 剩 ${found.px.length} 處，高於遷移後的 1 處（遷移前 3 處）`)
})

test('#2105 圓角掃描規則：只看 border-radius 與四角長寫，只有 var(--radius-1) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，px 大小寫與小數寫法正規化後比對', () => {
  assert.deepEqual(scan('.a{border-radius:4px 6px;border-top-left-radius:4px}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scan('.a{border-radius:4PX;border-bottom-right-radius:4.0px}').exact.map(d => d.px), ['4PX', '4.0px'])
  assert.deepEqual(scan('.a{border-radius:4.5px}').exact, [])
  assert.deepEqual(scan('.a{BORDER-RADIUS:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-1,4px);border:4px solid red;padding:4px;gap:4px;grid-gap:4px}').exact, [])
  assert.deepEqual(scan('.a{border-radius:VAR( --radius-1 , 4px )}').exact, [])
  assert.deepEqual(scan('.a{border-radius:var(--radius-1,calc(4px + 2px))}').exact, [])
  assert.deepEqual(scan('.a{border-radius:var(--x,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-2,4px);border-top-right-radius:var(--brand-radius,4.0PX)}').exact.map(d => d.px), ['4px', '4.0PX'])
  assert.deepEqual(scan('.a{border-radius:var(--x,var(--radius-1,4px))}').exact, [])
  assert.deepEqual(scan('.a{border-radius:calc(4px + 1px)}').exact.map(d => d.px), ['4px'])
  assert.equal(scan('.a{border-radius:var(--radius-1);border-top-left-radius:VAR(--radius-1,4px)}').tokenUses, 2)
  assert.deepEqual(scan('/* .a{border-radius:4px} */ .b{border-radius:6px}').exact, [])
})
