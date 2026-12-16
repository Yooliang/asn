import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const TOKENS = { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' }
const EXACT = new Set(Object.values(TOKENS).map(v => parseFloat(v)))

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

function inlineSpacing(text) {
  const found = []
  for (const style of text.matchAll(/(?<![:\w-])style="([^"]*)"/gi)) {
    for (const decl of style[1].split(';')) {
      const m = decl.match(/^\s*((?:padding|margin|gap|row-gap|column-gap|grid-gap|grid-row-gap|grid-column-gap)(?:-[a-z]+)*)\s*:\s*(.+?)\s*$/i)
      if (!m) continue
      const px = [...withoutSpVarFallbacks(m[2]).matchAll(/(?<![\w.])(\d+(?:\.\d+)?px)\b/gi)].map(x => x[1])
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

test('#2105 token 前提：kit.css 的間距變數值與畫面規範第五節一致', () => {
  const kit = read('ui/themes/base/kit.css')
  for (const [name, value] of Object.entries(TOKENS)) {
    assert.match(kit, new RegExp(`${name}:${value}\\b`), `${name} 應為 ${value}`)
  }
})

test('#2105 open-wait 內嵌間距：等於 token 值的寫死 px 歸零，token 用處不少於 2', () => {
  const src = read('ui/lib/term/open-wait-pane.mjs')
  const found = inlineSpacing(src)
  assert.ok(found.length >= 2, `只掃到 ${found.length} 條內嵌間距宣告，守門可能是空的`)
  assert.deepEqual(found.flatMap(d => d.exact), [], '內嵌 style 的 padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  const tokenUses = found.reduce((n, d) => n + (d.value.match(/[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?:,|\))/g) ?? []).length, 0)
  assert.ok(tokenUses >= 2, `內嵌間距 token 只剩 ${tokenUses} 處，少於這片遷移的 2 處`)
})

test('#2105 內嵌間距掃描規則：只看 style 屬性的 padding／margin／gap，var() 備援不算，calc() 裡的算', () => {
  assert.deepEqual(inlineSpacing('<a style="padding: 4px 12px; color: red">').flatMap(d => d.exact), ['4px', '12px'])
  assert.deepEqual(inlineSpacing('<a style="padding: var(--sp-1, 4px) var(--sp-3); border: 8px solid red; font-size: 12px">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a style="margin-top: calc(8px + 1px)">').flatMap(d => d.exact), ['8px'])
  assert.deepEqual(inlineSpacing('<a :style="{ padding: \'4px\' }">'), [])
  assert.deepEqual(inlineSpacing('<a style="margin-left: auto; gap: 6px">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a STYLE="PADDING: 12PX; Margin-Top: 4.0px; grid-gap: 16.00Px; grid-row-gap: 24.000pX; grid-column-gap: 8px">').flatMap(d => d.exact), ['12PX', '4.0px', '16.00Px', '24.000pX', '8px'])
  assert.deepEqual(inlineSpacing('<a style="padding: 12.5px; margin: 4.5PX">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a style="padding: VAR( --sp-3 , 12px )">').flatMap(d => d.exact), [])
  assert.deepEqual(inlineSpacing('<a style="padding: var(--x, 12px)">').flatMap(d => d.exact), ['12px'])
  assert.deepEqual(inlineSpacing('<a style="padding: var(--sp-6, 12px); margin: var(--sp-22, 8px)">').flatMap(d => d.exact), ['12px', '8px'])
  assert.deepEqual(inlineSpacing('<a style="padding: var(--x, var(--sp-2, 8px))">').flatMap(d => d.exact), [])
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
