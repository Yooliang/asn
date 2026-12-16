import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const TOKEN_NAME = /^--(?:radius-1|btn-radius)$/

function radiusDecls(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...bare.matchAll(/(?:^|[;{])\s*((?:-moz-)?border(?:-[a-z]+)*-radius)\s*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: m[2].trim() }))
}

function customDefs(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const defs = new Map()
  for (const m of bare.matchAll(/(?:^|[;{])\s*(--[\w-]+)\s*:([^;}]+)/g)) {
    if (!defs.has(m[1])) defs.set(m[1], [])
    defs.get(m[1]).push(m[2].trim())
  }
  return defs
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

function plainPx(text) {
  return [...text.matchAll(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?px)\b/gi)].map(m => m[1])
}

function hardcodedPx(value, defs, seen = new Set()) {
  const found = []
  let at = 0
  for (const span of varSpans(value)) {
    found.push(...plainPx(value.slice(at, span.start)))
    if (!TOKEN_NAME.test(span.name)) {
      if (!/^--[\w-]+$/.test(span.name)) found.push(...plainPx(span.name))
      const next = new Set(seen)
      next.add(span.name)
      if (defs.has(span.name) && !seen.has(span.name)) {
        for (const def of defs.get(span.name)) found.push(...hardcodedPx(def, defs, next))
      }
      if (span.fallback !== null) found.push(...hardcodedPx(span.fallback, defs, next))
    }
    at = span.end
  }
  found.push(...plainPx(value.slice(at)))
  return found
}

function scan(css) {
  const decls = radiusDecls(css)
  const defs = customDefs(css)
  const px = decls.flatMap(d => hardcodedPx(d.value, defs).map(v => ({ ...d, px: v })))
  return {
    decls,
    px,
    exact: px.filter(d => parseFloat(d.px) === 4),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/[Vv][Aa][Rr]\(\s*--radius-1\s*(?=[,)])/g) ?? []).length, 0),
  }
}

test('#2105 token 前提：kit.css 的 --radius-1 為 4px 且全樹只有這一處定義，--btn-radius 有別處覆寫所以算語意 token', () => {
  const kit = read('ui/themes/base/kit.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const defs = [...kit.matchAll(/--radius-1\s*:\s*([^;}]+)/g)].map(m => m[1].trim())
  assert.deepEqual(defs, ['4px'], `kit.css 的 --radius-1 定義應恰一處且為 4px，實測 ${JSON.stringify(defs)}`)
  const uiDir = path.join(root, 'ui')
  const cssFiles = fs.readdirSync(uiDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css'))
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 份 CSS，守門可能是空的`)
  for (const f of cssFiles) {
    if (f === 'themes/base/kit.css') continue
    const bare = read(`ui/${f}`).replace(/\/\*[\s\S]*?\*\//g, '')
    assert.ok(!/--radius-1\s*:/.test(bare), `ui/${f} 重新定義了 --radius-1，token 值不再逐一相等`)
  }
  assert.match(read('ui/themes/base/mobile.css'), /--btn-radius:8px\b/)
  assert.match(read('ui/themes/shared/skin-common.css'), /--btn-radius:10px\b/)
})

test('#2105 kit 圓角：等於 token 值的寫死 4px 歸零，token 用處不少於 5，剩餘寫死 px 不多於 2', () => {
  const found = scan(read('ui/themes/base/kit.css'))
  assert.ok(found.decls.length > 5, `只掃到 ${found.decls.length} 條圓角宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'border-radius 的 4px 要改 var(--radius-1)')
  assert.ok(found.tokenUses >= 5, `圓角 token 只剩 ${found.tokenUses} 處，少於遷移後的 5 處（遷移前 3 處）`)
  assert.ok(found.px.length <= 2, `圓角寫死 px 剩 ${found.px.length} 處，高於實測的 2 處（hover-tip 直接寫 6px、segmented 用 var(--sp-2) 追到定義 8px）`)
})

test('#2105 圓角掃描規則：等值異寫、非 token var 備援與自訂變數間接寫死都算寫死，只有 var(--radius-1) 與 var(--btn-radius) 備援免計', () => {
  assert.deepEqual(scan('.a{border-radius:4px 6px;border-top-left-radius:4px}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scan('.a{border-radius:4PX;border-bottom-right-radius:4.0px}').exact.map(d => d.px), ['4PX', '4.0px'])
  assert.deepEqual(scan('.a{border-radius:4e0px .4e1px;-moz-border-radius:04px}').exact.map(d => d.px), ['4e0px', '.4e1px', '04px'])
  assert.deepEqual(scan('.a{border-radius:4.5px}').exact, [])
  assert.deepEqual(scan('.a{BORDER-RADIUS:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-1,4px);border:4px solid red;padding:4px;gap:4px;grid-gap:4px}').exact, [])
  assert.deepEqual(scan('.a{border-radius:var(--btn-radius,4px)}').exact, [])
  assert.deepEqual(scan('.a{border-radius:VAR( --radius-1 , 4px )}').exact, [])
  assert.deepEqual(scan('.a{border-radius:var(--radius-1,calc(4px + 2px))}').exact, [])
  assert.deepEqual(scan('.a{border-radius:var(--x,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-2,4px);border-top-right-radius:var(--brand-radius,4.0PX)}').exact.map(d => d.px), ['4px', '4.0PX'])
  assert.deepEqual(scan('.a{border-radius:var(--RADIUS-1,4px);border-top-left-radius:var(--radius-10,4px)}').exact.map(d => d.px), ['4px', '4px'])
  assert.equal(scan('.a{border-radius:var(--radius-10)}').tokenUses, 0)
  assert.deepEqual(scan('.a{border-radius:var(--x,var(--radius-1,4px))}').exact, [])
  assert.deepEqual(scan('.a{--custom:4px;border-radius:var(--custom)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{--custom:var(--radius-1,4px);border-radius:var(--custom)}').exact, [])
  assert.deepEqual(scan('.a{--a:var(--b);--b:var(--a);border-radius:var(--a)}').exact, [])
  assert.deepEqual(scan('.a{border-radius:calc(4px + 1px)}').exact.map(d => d.px), ['4px'])
  assert.equal(scan('.a{border-radius:var(--radius-1);border-top-left-radius:VAR(--radius-1,4px)}').tokenUses, 2)
  assert.deepEqual(scan('/* .a{border-radius:4px} */ .b{border-radius:6px}').exact, [])
})
