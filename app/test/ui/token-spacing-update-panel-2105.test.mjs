import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const TOKENS = { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' }
const EXACT = new Set(Object.values(TOKENS))

function spacingDecls(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...bare.matchAll(/(?:^|[;{])\s*((?:(?:scroll-)?(?:padding|margin)|gap|row-gap|column-gap|grid-gap|grid-row-gap|grid-column-gap)(?:-[a-z]+)*)\s*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: m[2].trim() }))
}

const SP_NAME = /^--sp-[1-5]$/

function customProps(css) {
  const props = new Map()
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|[;{])\s*(--[\w-]+)\s*:([^;}]+)/g)) {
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
  return [...text.matchAll(/(?<![\w.])((?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)px\b/gi)]
    .map(m => (via ? { px: `${parseFloat(m[1])}px`, via } : { px: `${parseFloat(m[1])}px` }))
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

function spacingTokenClasses(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const classes = new Set()
  for (const rule of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/(?<![\w-])[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?:,|\))/.test(rule[2])) continue
    const selector = rule[1].replace(/\[[^\]]*\]/g, '')
    for (const cls of selector.matchAll(/\.([A-Za-z_-][\w-]*)/g)) classes.add(cls[1])
  }
  return [...classes]
}

function usesClass(text, cls) {
  return new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(text.replaceAll('location.search', 'location'))
}

function scan(css) {
  const decls = spacingDecls(css)
  const props = customProps(css)
  const px = decls.flatMap(d => hardcodedPx(d.value, props).map(v => ({ ...d, ...v })))
  return {
    decls,
    px,
    exact: px.filter(d => EXACT.has(d.px)),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/(?<![\w-])[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?:,|\))/g) ?? []).length, 0),
  }
}

function spDefinitions(css) {
  const definitions = new Map()
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?<![\w-])(--sp-[\w-]+)\s*:\s*([^;}]+)/gi)) {
    if (!definitions.has(m[1])) definitions.set(m[1], [])
    definitions.get(m[1]).push(m[2].trim().toLowerCase())
  }
  return definitions
}

function recursiveFiles(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    return entry.isDirectory() ? recursiveFiles(path.join(dir, entry.name), rel) : [rel]
  }).sort()
}

function tagAttr(tag, name) {
  const found = tag.match(new RegExp(`(?<![-\\w])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
  return found ? (found[1] ?? found[2] ?? found[3]) : null
}

function loadsStylesheet(html, suffix) {
  const bare = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
  for (const tag of bare.matchAll(/<link\b[^>]*>/gi)) {
    const rel = tagAttr(tag[0], 'rel')
    const href = tagAttr(tag[0], 'href')
    if (!rel || !href) continue
    if (!rel.toLowerCase().split(/\s+/).includes('stylesheet')) continue
    const clean = href.split(/[?#]/)[0]
    if (clean === suffix || clean.endsWith(`/${suffix}`)) return true
  }
  return false
}

function relativeImports(text) {
  return [...text.matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)['"`](\.[^'"`]*)['"`]/g)].map(m => m[1])
}

function resolveImport(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec.split(/[?#]/)[0])
  const candidates = [base, `${base}.mjs`, `${base}.js`, path.join(base, 'index.mjs'), path.join(base, 'index.js')]
  return candidates.find(c => fs.existsSync(c) && fs.statSync(c).isFile()) ?? null
}

function isGeneratedVendor(file) {
  return file.startsWith(path.join(root, 'ui/vendor') + path.sep)
}

function transitiveImports(entryFiles) {
  const seen = new Set()
  const queue = [...entryFiles]
  while (queue.length) {
    const file = queue.shift()
    if (seen.has(file)) continue
    seen.add(file)
    if (!/\.(?:js|mjs)$/.test(file)) continue
    for (const spec of relativeImports(fs.readFileSync(file, 'utf8'))) {
      const target = path.resolve(path.dirname(file), spec.split(/[?#]/)[0])
      if (isGeneratedVendor(target)) continue
      const resolved = resolveImport(file, spec)
      assert.ok(resolved, `${path.relative(root, file)} import ${spec} 解析不到檔案，傳遞掃描不完整`)
      if (!seen.has(resolved)) queue.push(resolved)
    }
  }
  return [...seen]
}

test('#2105 token 前提：kit.css 的間距變數恰定義一次、值與畫面規範第五節一致，全樹其他 CSS 不重定義', () => {
  const definitions = spDefinitions(read('ui/themes/base/kit.css'))
  assert.deepEqual([...definitions.keys()].sort(), Object.keys(TOKENS).sort(), 'kit.css 的 --sp-* 只能是畫面規範第五節那五個')
  for (const [name, value] of Object.entries(TOKENS)) {
    assert.deepEqual(definitions.get(name), [value], `${name} 應恰定義一次且為 ${value}`)
  }
  const others = recursiveFiles(path.join(root, 'ui')).filter(f => f.endsWith('.css')).map(f => `ui/${f}`).filter(f => f !== 'ui/themes/base/kit.css')
  assert.ok(others.length >= 20, `只掃到 ${others.length} 支其他 CSS，守門可能是空的`)
  for (const f of others) {
    assert.deepEqual([...spDefinitions(read(f)).keys()], [], `${f} 不准重定義 --sp-*，token 只在 kit.css 定義`)
  }
  assert.deepEqual([...spDefinitions(':root[data-skin="line"]{--sp-2:99px}').keys()], ['--sp-2'], '重定義要抓得到')
  assert.deepEqual([...spDefinitions('/* --sp-2:9px */ .a{padding:var(--sp-2)}').keys()], [], '註釋裡的假定義與引用不算')
})

test('#2105 update-panel 間距：等於 token 值的寫死 px 歸零，token 用處不少於 6，剩餘寫死 px 不多於 9', () => {
  const found = scan(read('ui/parts/update-panel.css'))
  assert.ok(found.decls.length >= 15, `只掃到 ${found.decls.length} 條間距宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 6, `間距 token 只剩 ${found.tokenUses} 處，少於這片遷移的 6 處`)
  assert.ok(found.px.length <= 9, `間距寫死 px 剩 ${found.px.length} 處，高於遷移後的 9 處（遷移前 15 處）`)
})

test('#2105 間距掃描規則：只看 padding／margin／gap（含 grid-gap 類與 scroll-padding／scroll-margin），只有 var(--sp-1)～var(--sp-5) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，大小寫與科學記號正規化後比對，自訂變數間接寫死追定義、class 導出只認真 token', () => {
  assert.deepEqual(scan('.a{padding:8px 10px;margin-top:4px;gap:6px}').exact.map(d => d.px), ['8px', '4px'])
  assert.deepEqual(scan('.a{padding:var(--sp-2,8px) var(--sp-3);border:8px solid red;font-size:12px;width:16px}').exact, [])
  assert.deepEqual(scan('.a{padding:calc(8px + env(safe-area-inset-top,0px)) 10px}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{gap:var(--sp-2);margin:0 var(--sp-3)}').tokenUses, 2)
  assert.deepEqual(scan('/* .a{padding:8px} */ .b{gap:6px}').exact, [])
  assert.deepEqual(scan('.a{row-gap:8px;column-gap:12px;margin-inline-start:4px}').exact.map(d => d.px), ['8px', '12px', '4px'])
  assert.deepEqual(scan('.a{margin:-8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(
    spacingTokenClasses('.a .b{padding:var(--sp-2)} .c{gap:8px} .d,.e{margin:var(--sp-1)} @media (min-width:1px){.f{padding:var(--sp-3)}} /* .g{padding:var(--sp-4)} */'),
    ['a', 'b', 'd', 'e', 'f'],
  )
  assert.equal(usesClass('location.search', 'search'), false)
  assert.equal(usesClass('<div class="asn-update-log">', 'asn-update-log'), true)
  assert.equal(usesClass("querySelector('.asn-update-log')", 'asn-update-log'), true)
  assert.equal(usesClass('asn-update-log-x x-asn-update-log', 'asn-update-log'), false)
  const normalized = scan('.a{PADDING:8.0PX;Margin-Top:08px;GAP:8PX}')
  assert.deepEqual(normalized.exact.map(d => d.px), ['8px', '8px', '8px'])
  assert.deepEqual(normalized.exact.map(d => d.prop), ['padding', 'margin-top', 'gap'])
  assert.deepEqual(scan('.a{padding:08.50px .5px}').px.map(d => d.px), ['8.5px', '0.5px'])
  assert.deepEqual(scan('.a{grid-gap:8px;grid-row-gap:12PX;grid-column-gap:4.0px;GRID-GAP:16px}').exact.map(d => d.px), ['8px', '12px', '4px', '16px'])
  assert.deepEqual(scan('.probe2105{scroll-padding:8px;scroll-margin-top:12px}').exact.map(d => d.px), ['8px', '12px'])
  assert.deepEqual(scan('.a{scroll-padding-inline-start:4px;scroll-margin-block-end:16PX;SCROLL-PADDING:24px}').exact.map(d => d.px), ['4px', '16px', '24px'])
  assert.deepEqual(scan('.a{scroll-padding:var(--sp-2);scroll-margin:var(--x,8px)}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{scroll-padding:var(--sp-2)}').tokenUses, 1)
  assert.deepEqual(scan('.a{padding:12e0px;margin:1.2e1px;gap:.12e2px;row-gap:1200e-2px;column-gap:12E+0PX}').exact.map(d => d.px), ['12px', '12px', '12px', '12px', '12px'])
  assert.deepEqual(scan('.a{padding:12.5e0px;margin:125e-1px}').exact, [])
  assert.deepEqual(scan('.a{padding:var(--x,12px);margin:var(--sp-6,8px);gap:var(--sp-22,4px)}').exact.map(d => d.px), ['12px', '8px', '4px'])
  assert.deepEqual(scan('.a{padding:VAR( --sp-3 , 12e0px );margin:var(--sp-2,calc(8px + 4px))}').exact, [])
  assert.deepEqual(scan('.a{padding:var(--x,var(--sp-2,8px))}').exact, [])
  assert.equal(scan('.a{gap:VAR(--sp-2,8px);margin:var(--x,12px)}').tokenUses, 1)
  assert.deepEqual(scan('.a{--pad:8px;padding:var(--pad)}').exact.map(d => [d.px, d.via]), [['8px', '--pad']])
  assert.deepEqual(scan('.a{--a:var(--b);--b:1.2e1px;gap:var(--a)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{--a:var(--b);--b:var(--a);padding:var(--a)}').exact, [])
  assert.deepEqual(scan('.a{--custom:var(--sp-2,8px);padding:var(--custom)}').exact, [])
  assert.deepEqual(scan('.a{--pad:8px;width:var(--pad)}').exact, [])
  assert.deepEqual(scan('.a{--pad:8px}').exact, [])
  assert.deepEqual(scan('.a{padding:xvar(--sp-2,12px);margin:my-var(--sp-3,4px)}').exact.map(d => d.px), ['12px', '4px'])
  assert.equal(scan('.a{padding:xvar(--sp-2,12px)}').tokenUses, 0)
  assert.deepEqual(scan('.a{padding:var(--SP-2,8px)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(
    spacingTokenClasses('.a{padding:VAR(--sp-3)} .b{margin:var( --sp-3 , 12px )} .c{gap:var(--sp-6)} .d{padding:var(--sp-22)} .e{padding:xvar(--sp-2)} .f{padding:var(--x)}'),
    ['a', 'b'],
  )
  assert.equal(loadsStylesheet('<link rel="stylesheet" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true)
  assert.equal(loadsStylesheet("<LINK HREF='../../themes/base/kit.css' REL='stylesheet'>", 'themes/base/kit.css'), true)
  assert.equal(loadsStylesheet('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->', 'themes/base/kit.css'), false)
  assert.equal(loadsStylesheet('<!-- themes/base/kit.css -->', 'themes/base/kit.css'), false)
  assert.equal(loadsStylesheet('<link rel="preload" href="../../themes/base/kit.css">', 'themes/base/kit.css'), false)
  assert.equal(loadsStylesheet('<link rel="stylesheet" href="../../themes/base/kit.css.bak">', 'themes/base/kit.css'), false)
  assert.equal(loadsStylesheet('<link rel="stylesheet" data-href="../../themes/base/kit.css">', 'themes/base/kit.css'), false)
  assert.equal(loadsStylesheet('<script>const s = \'<link rel="stylesheet" href="../../themes/base/kit.css">\'</script>', 'themes/base/kit.css'), false)
  assert.deepEqual(
    relativeImports("import a from './a.mjs'\nimport './b.js'\nexport { c } from '../c.mjs'\nconst d = import('./d.mjs')\nimport e from 'vue'"),
    ['./a.mjs', './b.js', '../c.mjs', './d.mjs'],
  )
  assert.equal(isGeneratedVendor(path.join(root, 'ui/vendor/dicebear.mjs')), true)
  assert.equal(isGeneratedVendor(path.join(root, 'ui/vendorx/dicebear.mjs')), false)
  assert.equal(isGeneratedVendor(path.join(root, 'ui/lib/avatar/avatar.mjs')), false)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-2105-'))
  try {
    fs.mkdirSync(path.join(tmp, 'sub/deep'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'a.css'), '')
    fs.writeFileSync(path.join(tmp, 'sub/b.css'), '')
    fs.writeFileSync(path.join(tmp, 'sub/deep/c.txt'), '')
    assert.deepEqual(recursiveFiles(tmp), ['a.css', 'sub/b.css', 'sub/deep/c.txt'])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('#2105 載入 update-panel 的頁面都有載入定義 token 的 kit.css（toast 不載入這份、畫面也不用遷移的間距規則）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = recursiveFiles(pagesDir).filter(f => f.endsWith('.html'))
  const loading = pages.filter(f => loadsStylesheet(read(`ui/pages/${f}`), 'parts/update-panel.css'))
  assert.ok(loading.length >= 3, `只找到 ${loading.length} 個載入 update-panel.css 的頁面`)
  for (const f of loading) {
    assert.ok(loadsStylesheet(read(`ui/pages/${f}`), 'themes/base/kit.css'), `${f} 用了 var(--sp-…) 卻沒載入 kit.css`)
  }
  const spClasses = spacingTokenClasses(read('ui/parts/update-panel.css'))
  assert.ok(spClasses.length >= 4, `只從 update-panel.css 導出 ${spClasses.length} 個用到 var(--sp-…) 的 class，守門可能是空的`)
  assert.ok(spClasses.includes('asn-update-log'), '導出的 class 清單應含 asn-update-log，導出規則可能壞了')
  const toastDir = path.join(root, 'ui/pages/toast')
  const toastFiles = recursiveFiles(toastDir).map(f => `ui/pages/toast/${f}`)
  assert.ok(toastFiles.includes('ui/pages/toast/toast.html') && toastFiles.includes('ui/pages/toast/toast.js'), `toast 入口檔不齊：${toastFiles.join('、')}`)
  const entries = toastFiles.filter(f => /\.(?:js|mjs)$/.test(f)).map(f => path.join(root, f))
  const reached = transitiveImports(entries)
  assert.ok(reached.length >= 10, `toast 傳遞 import 只掃到 ${reached.length} 個檔，守門可能是空的`)
  assert.ok(reached.some(f => !f.startsWith(toastDir)), 'toast 傳遞 import 沒有掃到 toast 目錄外的模組')
  const scanned = new Set([...toastFiles.map(f => path.join(root, f)), ...reached])
  for (const file of scanned) {
    const text = fs.readFileSync(file, 'utf8')
    for (const cls of spClasses) {
      assert.ok(!usesClass(text, cls), `${path.relative(root, file)} 用到 ${cls}，要先讓 toast 載入 kit.css`)
    }
  }
})
