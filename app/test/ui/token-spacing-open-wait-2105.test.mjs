import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const TOKENS = { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' }
const EXACT = new Set(Object.values(TOKENS).map(v => parseFloat(v)))
const SP_NAME = /^--sp-[1-5]$/

function inlineDefs(text) {
  const defs = new Map()
  for (const style of text.matchAll(/(?<![:\w-])style="([^"]*)"/gi)) {
    for (const decl of style[1].split(';')) {
      const m = decl.match(/^\s*(--[\w-]+)\s*:\s*(.+?)\s*$/)
      if (!m) continue
      if (!defs.has(m[1])) defs.set(m[1], [])
      defs.get(m[1]).push(m[2])
    }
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
    if (!SP_NAME.test(span.name)) {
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

function inlineSpacing(text) {
  const defs = inlineDefs(text)
  const found = []
  for (const style of text.matchAll(/(?<![:\w-])style="([^"]*)"/gi)) {
    for (const decl of style[1].split(';')) {
      const m = decl.match(/^\s*((?:padding|margin|gap|row-gap|column-gap|grid-gap|grid-row-gap|grid-column-gap)(?:-[a-z]+)*)\s*:\s*(.+?)\s*$/i)
      if (!m) continue
      const px = hardcodedPx(m[2], defs)
      found.push({ prop: m[1], value: m[2], px, exact: px.filter(v => EXACT.has(parseFloat(v))) })
    }
  }
  return found
}

function walk(rel) {
  return fs.readdirSync(path.join(root, rel), { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => /\.(?:mjs|js|html)$/.test(f))
    .map(f => `${rel}/${f}`)
}

test('#2105 token 前提：kit.css 的間距變數值與畫面規範第五節一致，且全樹只有這一處定義', () => {
  const kit = read('ui/themes/base/kit.css').replace(/\/\*[\s\S]*?\*\//g, '')
  for (const [name, value] of Object.entries(TOKENS)) {
    const defs = [...kit.matchAll(new RegExp(`${name}\\s*:\\s*([^;}]+)`, 'g'))].map(m => m[1].trim())
    assert.deepEqual(defs, [value], `${name} 在 kit.css 應恰定義一次且為 ${value}，掃到 ${JSON.stringify(defs)}`)
  }
  const uiDir = path.join(root, 'ui')
  const cssFiles = fs.readdirSync(uiDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css'))
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 份 CSS，守門可能是空的`)
  for (const f of cssFiles) {
    if (f === 'themes/base/kit.css') continue
    const bare = read(`ui/${f}`).replace(/\/\*[\s\S]*?\*\//g, '')
    assert.ok(!/--sp-[1-5]\s*:/.test(bare), `ui/${f} 重新定義了間距變數，token 值不再逐一相等`)
  }
})

test('#2105 open-wait 內嵌間距：等於 token 值的寫死 px 歸零，token 用處不少於 2', () => {
  const src = read('ui/lib/term/open-wait-pane.mjs')
  const found = inlineSpacing(src)
  assert.ok(found.length >= 2, `只掃到 ${found.length} 條內嵌間距宣告，守門可能是空的`)
  assert.deepEqual(found.flatMap(d => d.exact), [], '內嵌 style 的 padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  const tokenUses = found.reduce((n, d) => n + (d.value.match(/[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?=[,)])/g) ?? []).length, 0)
  assert.ok(tokenUses >= 2, `內嵌間距 token 只剩 ${tokenUses} 處，少於這片遷移的 2 處`)
})

test('#2105 內嵌間距掃描規則：只看 style 屬性的 padding／margin／gap，等值異寫、非 token var 備援與自訂變數間接寫死都算寫死，只有 var(--sp-1)～var(--sp-5) 備援免計', () => {
  assert.deepEqual(inlineSpacing('<a style="padding: 4px 12px; color: red">').flatMap(d => d.exact), ['4px', '12px'])
  assert.deepEqual(inlineSpacing('<a style="padding: var(--sp-1, 4px) var(--sp-3); border: 8px solid red; font-size: 12px">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a style="margin-top: calc(8px + 1px)">').flatMap(d => d.exact), ['8px'])
  assert.deepEqual(inlineSpacing('<a :style="{ padding: \'4px\' }">'), [])
  assert.deepEqual(inlineSpacing('<a style="margin-left: auto; gap: 6px">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a STYLE="PADDING: 12PX; Margin-Top: 4.0px; grid-gap: 16.00Px; grid-row-gap: 24.000pX; grid-column-gap: 8px">').flatMap(d => d.exact), ['12PX', '4.0px', '16.00Px', '24.000pX', '8px'])
  assert.deepEqual(inlineSpacing('<a style="padding: 12.5px; margin: 4.5PX">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a style="padding: 12e0px; margin: 1.2e1px; gap: .12e2px; row-gap: 1200e-2px; column-gap: 8E0PX; grid-gap: 08px">').flatMap(d => d.exact), ['12e0px', '1.2e1px', '.12e2px', '1200e-2px', '8E0PX', '08px'])
  assert.deepEqual(inlineSpacing('<a style="padding: 6e0px 6.0px">').flatMap(d => d.px), ['6e0px', '6.0px'])
  assert.deepEqual(inlineSpacing('<a style="padding: 6e0px 6.0px">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a style="margin: -8px">').flatMap(d => d.exact), ['8px'])
  assert.deepEqual(inlineSpacing('<a style="padding: VAR( --sp-3 , 12px )">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a style="padding: var(--x, 12px)">').flatMap(d => d.exact), ['12px'])
  assert.deepEqual(inlineSpacing('<a style="padding: var(--sp-6, 12px); margin: var(--sp-22, 8px)">').flatMap(d => d.exact), ['12px', '8px'])
  assert.deepEqual(inlineSpacing('<a style="padding: var(--SP-2, 8px)">').flatMap(d => d.exact), ['8px'])
  assert.deepEqual(inlineSpacing('<a style="padding: var(--x, var(--sp-2, 8px))">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a style="padding: var(--x, var(--also-undefined, 8px))">').flatMap(d => d.exact), ['8px'])
  assert.deepEqual(inlineSpacing('<a style="--custom: 12px; padding: var(--custom)">').flatMap(d => d.exact), ['12px'])
  assert.deepEqual(inlineSpacing('<a style="--custom: 12PX; margin: calc(var(--custom))">').flatMap(d => d.exact), ['12PX'])
  assert.deepEqual(inlineSpacing('<a style="--a: 4.0px; --b: var(--a); gap: var(--b)">').flatMap(d => d.exact), ['4.0px'])
  assert.deepEqual(inlineSpacing('<a style="--custom: var(--undefined, 8px); padding: var(--custom)">').flatMap(d => d.exact), ['8px'])
  assert.deepEqual(inlineSpacing('<a style="--custom: var(--sp-2, 8px); padding: var(--custom)">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a style="--custom: var(--sp-2); padding: var(--custom)">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a style="--custom: 8px; border: var(--custom) solid red; width: var(--custom)">'), [])
  assert.deepEqual(inlineSpacing('<a style="--custom: 8px; padding: var(--sp-2, var(--custom))">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a style="--custom: 8px; padding: var(--undefined, var(--custom))">').flatMap(d => d.exact), ['8px'])
  assert.deepEqual(inlineSpacing('<a style="--a: var(--b); --b: var(--a); padding: var(--a)">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a style="--custom: 6px; padding: var(--custom)">').flatMap(d => d.px), ['6px'])
  assert.deepEqual(inlineSpacing('<a style="--custom: 6px; padding: var(--custom)">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a style="--custom: 1.2e1px"></a><b style="padding: var(--custom)">').flatMap(d => d.exact), ['1.2e1px'])
})

test('#2105 全 lib 與 pages 內嵌間距：等於 token 值的寫死 px 歸零', () => {
  const files = [...walk('ui/lib'), ...walk('ui/pages')]
  assert.ok(files.length >= 100, `只掃到 ${files.length} 個檔，守門可能是空的`)
  const bad = []
  let decls = 0
  for (const file of files) {
    const found = inlineSpacing(read(file))
    decls += found.length
    for (const d of found) if (d.exact.length) bad.push(`${file} ${d.prop}: ${d.value}`)
  }
  assert.ok(decls >= 2, `只掃到 ${decls} 條內嵌間距宣告，守門可能是空的`)
  assert.deepEqual(bad, [], '內嵌 style 間距的 exact token 值要改 var(--sp-1)～var(--sp-5)')
})

test('#2105 用到 open-wait 的頁面都有載入定義 token 的 kit.css（toast 不用這支）', () => {
  for (const page of ['ui/pages/list/list.html', 'ui/pages/m/m.html', 'ui/pages/chat/chat.html']) {
    assert.ok(read(page).includes('themes/base/kit.css'), `${page} 用了 var(--sp-…) 卻沒載入 kit.css`)
  }
  const toastFiles = walk('ui/pages/toast')
  assert.ok(toastFiles.length >= 2, `只找到 ${toastFiles.length} 個 toast 檔`)
  for (const file of toastFiles) {
    assert.ok(!/OpenWaitPane|open-wait-pane|chatpane/.test(read(file)), `${file} 用到 open-wait，要先讓 toast 載入 kit.css`)
  }
})
