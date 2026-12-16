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
const stripComments = css => css.replace(/\/\*[\s\S]*?\*\//g, '')

function spacingDecls(css) {
  return [...stripComments(css).matchAll(/(?:^|[;{])\s*((?:padding|margin|(?:grid-)?(?:row-|column-)?gap)(?:-[a-z]+)*)\s*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: m[2].trim() }))
}

function customProps(css) {
  const props = new Map()
  for (const m of stripComments(css).matchAll(/(?:^|[;{])\s*(--[\w-]+)\s*:([^;}]+)/g)) {
    if (!props.has(m[1])) props.set(m[1], [])
    props.get(m[1]).push(m[2].trim())
  }
  return props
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

function plainPx(text, via) {
  return [...text.matchAll(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?px)\b/gi)]
    .map(m => (via ? { px: m[1], via } : { px: m[1] }))
}

function hardcodedPx(value, defs, seen = new Set(), via = null) {
  const found = []
  let at = 0
  for (const span of varSpans(value)) {
    found.push(...plainPx(value.slice(at, span.start), via))
    if (!SP_NAME.test(span.name)) {
      const innerVia = via ?? (/^--[\w-]+$/.test(span.name) ? span.name : null)
      if (!/^--[\w-]+$/.test(span.name)) found.push(...plainPx(span.name, via))
      const next = new Set(seen)
      next.add(span.name)
      if (defs.has(span.name) && !seen.has(span.name)) {
        for (const def of defs.get(span.name)) found.push(...hardcodedPx(def, defs, next, innerVia))
      }
      if (span.fallback !== null) found.push(...hardcodedPx(span.fallback, defs, next, via))
    }
    at = span.end
  }
  found.push(...plainPx(value.slice(at), via))
  return found
}

function scan(css) {
  const decls = spacingDecls(css)
  const props = customProps(css)
  const px = decls.flatMap(d => hardcodedPx(d.value, props).map(v => ({ ...d, ...v })))
  return {
    decls,
    px,
    exact: px.filter(d => EXACT.has(parseFloat(d.px))),
    tokenUses: decls.reduce((n, d) => n + [...d.value.matchAll(/[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*[,)]/g)].length, 0),
  }
}

function spacingTokenClasses(css) {
  const bare = stripComments(css)
  const classes = new Set()
  for (const rule of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?:,|\))/.test(rule[2])) continue
    const selector = rule[1].replace(/\[[^\]]*\]/g, '')
    for (const cls of selector.matchAll(/\.([A-Za-z_-][\w-]*)/g)) classes.add(cls[1])
  }
  return [...classes]
}

function usesClass(text, cls) {
  return new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(text.replaceAll('location.search', 'location'))
}


test('#2105 token 前提：kit.css 的間距變數值與畫面規範第五節一致', () => {
  const kit = read('ui/themes/base/kit.css')
  for (const [name, value] of Object.entries(TOKENS)) {
    assert.match(kit, new RegExp(`${name}:${value}\\b`), `${name} 應為 ${value}`)
  }
})

test('#2105 ask-box 間距：等於 token 值的寫死 px 歸零，token 用處不少於 7，剩餘寫死 px 不多於 14', () => {
  const found = scan(read('ui/parts/ask-box.css'))
  assert.ok(found.decls.length > 10, `只掃到 ${found.decls.length} 條間距宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 7, `間距 token 只剩 ${found.tokenUses} 處，少於這片遷移的 7 處`)
  assert.ok(found.px.length <= 14, `間距寫死 px 剩 ${found.px.length} 處，高於遷移後的 14 處（遷移前 21 處）`)
})

test('#2105 間距掃描規則：等值異寫、非 token var 備援與自訂變數間接寫死都算寫死，只有 var(--sp-1)～var(--sp-5) 備援免計', () => {
  assert.deepEqual(scan('.a{padding:8px 10px;margin-top:4px;gap:6px}').exact.map(d => d.px), ['8px', '4px'])
  assert.deepEqual(scan('.a{padding:var(--sp-2,8px) var(--sp-3);border-left:4px solid red;font-size:12px;width:16px}').exact, [])
  assert.deepEqual(scan('.a{padding:calc(8px + env(safe-area-inset-top,0px)) 10px}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{gap:var(--sp-2);margin:0 var(--sp-3)}').tokenUses, 2)
  assert.deepEqual(scan('/* .a{padding:8px} */ .b{gap:6px}').exact, [])
  assert.deepEqual(scan('.a{row-gap:8px;column-gap:12px;margin-inline-start:4px}').exact.map(d => d.px), ['8px', '12px', '4px'])
  assert.deepEqual(scan('.a{margin:-8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:8PX 12.0px;margin:1.2e1px;gap:.4e1px}').exact.map(d => d.px), ['8PX', '12.0px', '1.2e1px', '.4e1px'])
  assert.deepEqual(scan('.a{padding:var(--x,12px);margin:var(--sp-6,8px);gap:var(--SP-2,4px)}').exact.map(d => d.px), ['12px', '8px', '4px'])
  assert.deepEqual(scan('.a{--pad:12px;padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{--pad:var(--pad2);--pad2:1.6e1px;padding:var(--pad)}').exact.map(d => d.px), ['1.6e1px'])
  assert.deepEqual(scan('.a{--pad:var(--pad);padding:var(--pad,6px)}').exact, [])
  assert.deepEqual(scan('.a{grid-gap:16px;grid-row-gap:8px;grid-column-gap:24px}').exact.map(d => d.px), ['16px', '8px', '24px'])
  assert.equal(scan('.a{padding:VAR( --sp-2 , 8px );margin:var(--sp-6);gap:var(--sp-22)}').tokenUses, 1)
  assert.deepEqual(
    spacingTokenClasses('.a .b{padding:var(--sp-2)} .c{gap:8px} .d,.e{margin:var(--sp-1)} .g{padding:var(--sp-6)} @media (min-width:1px){.f{padding:var(--sp-3)}} /* .h{padding:var(--sp-4)} */'),
    ['a', 'b', 'd', 'e', 'f'],
  )
  assert.equal(usesClass('location.search', 'search'), false)
  assert.equal(usesClass('<div class="m-perm-warn">', 'm-perm-warn'), true)
  assert.equal(usesClass("querySelector('.m-perm-warn')", 'm-perm-warn'), true)
  assert.equal(usesClass('m-perm-warn-h x-m-perm-warn', 'm-perm-warn'), false)
})

test('#2105 載入 ask-box 的頁面都有載入定義 token 的 kit.css（toast 例外：它不載入這份、畫面也不用遷移的間距規則）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('parts/ask-box.css'))
  assert.ok(loading.length >= 3, `只找到 ${loading.length} 個載入 ask-box.css 的頁面`)
  for (const f of loading) {
    if (f === 'toast/toast.html') continue
    assert.ok(read(`ui/pages/${f}`).includes('themes/base/kit.css'), `${f} 用了 var(--sp-…) 卻沒載入 kit.css`)
  }
  const spClasses = spacingTokenClasses(read('ui/parts/ask-box.css'))
  assert.ok(spClasses.length >= 3, `只從 ask-box.css 導出 ${spClasses.length} 個用到 var(--sp-…) 的 class，守門可能是空的`)
  assert.ok(spClasses.includes('m-perm-warn'), '導出的 class 清單應含 m-perm-warn，導出規則可能壞了')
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
