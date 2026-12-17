import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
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
  const classes = new Set()
  for (const rule of stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/[Vv][Aa][Rr]\(\s*--sp-[1-5]\s*(?:,|\))/.test(rule[2])) continue
    const selector = rule[1].replace(/\[[^\]]*\]/g, '')
    for (const cls of selector.matchAll(/\.([A-Za-z_-][\w-]*)/g)) classes.add(cls[1])
  }
  return [...classes]
}

function usesClass(text, cls) {
  return new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(text.replaceAll('location.search', 'location'))
}

function tokenProblems(kitCss, knownCss) {
  const problems = []
  const definitions = new Map()
  for (const m of stripComments(kitCss).matchAll(/(--sp-[\w-]+)\s*:\s*([^;}]+)/gi)) {
    if (!definitions.has(m[1])) definitions.set(m[1], [])
    definitions.get(m[1]).push(m[2].trim().toLowerCase())
  }
  for (const [name, values] of definitions) {
    if (values.length !== 1) problems.push(`${name} 定義了 ${values.length} 次，應恰好 1 次`)
    if (!(name in TOKENS)) problems.push(`${name} 不在畫面規範第五節的間距變數清單`)
  }
  for (const [name, value] of Object.entries(TOKENS)) {
    const values = definitions.get(name) ?? []
    if (values.length === 1 && values[0] !== value) problems.push(`${name} 是 ${values[0]}，應為 ${value}`)
    if (values.length === 0) problems.push(`${name} 沒有定義，應為 ${value}`)
  }
  const refs = [...stripComments(knownCss).matchAll(/var\(\s*(--sp-[\w-]+)/gi)].map(m => m[1])
  for (const ref of new Set(refs)) {
    if (!definitions.has(ref)) problems.push(`known-peers.css 用到未定義的 ${ref}`)
  }
  return problems
}

function walkFiles(dirAbs, baseRel) {
  const out = []
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const dirName = entry.name
    if (dirName === 'vendor') continue
    const rel = `${baseRel}/${dirName}`
    if (entry.isDirectory()) out.push(...walkFiles(path.join(dirAbs, dirName), rel))
    else if (/\.(?:html|js|mjs)$/.test(dirName)) out.push(rel)
  }
  return out
}

function cssRef(text, name) {
  const escaped = name.replaceAll('.', '\\.')
  return new RegExp(`(?:["'\`][^"'\`\\n]*${escaped}\\b|href\\s*=\\s*[^\\s>]*${escaped}\\b)`).test(text)
}

function importRefs(text) {
  const refs = []
  for (const m of text.matchAll(/\bimport\s+(?:[^'"]*?\sfrom\s*)?['"]([^'"]+)['"]/g)) refs.push(m[1])
  for (const m of text.matchAll(/\bexport\s+[^'"]*?\sfrom\s*['"]([^'"]+)['"]/g)) refs.push(m[1])
  for (const m of text.matchAll(/\bimport\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g)) refs.push(m[1])
  for (const m of text.matchAll(/<script[^>]+src=["']([^"']+)["']/g)) refs.push(m[1])
  return refs
}

function resolveRef(fromRel, spec) {
  if (spec.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(spec)) return null
  const parts = [...path.posix.dirname(fromRel).split('/'), ...spec.split('/')]
  const normalized = []
  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (part === '..') normalized.pop()
    else normalized.push(part)
  }
  return normalized.join('/')
}

function pageGraph(pageRel, files) {
  const seen = new Set([pageRel])
  const queue = [pageRel]
  while (queue.length) {
    const current = queue.shift()
    for (const spec of importRefs(files.get(current) ?? '')) {
      const resolved = resolveRef(current, spec)
      if (!resolved) continue
      const target = [resolved, `${resolved}.mjs`, `${resolved}.js`, `${resolved}/index.mjs`].find(c => files.has(c))
      if (target && !seen.has(target)) {
        seen.add(target)
        queue.push(target)
      }
    }
  }
  return seen
}

function pageDirFiles(pageRel, files) {
  const dir = `${path.posix.dirname(pageRel)}/`
  return [...files.keys()].filter(f => f.startsWith(dir))
}

function exceptionViolations(pageRel, files, spClasses) {
  const scanned = new Set([...pageDirFiles(pageRel, files), ...pageGraph(pageRel, files)])
  const violations = []
  for (const file of [...scanned].sort()) {
    const text = files.get(file) ?? ''
    for (const cls of spClasses) {
      if (usesClass(text, cls)) violations.push(`${pageRel} 沒載入 kit.css，${file} 卻用到 ${cls}`)
    }
    const importsKnownPeers = importRefs(text).some(spec => resolveRef(file, spec) === 'ui/parts/known-peers.mjs')
    if (file === 'ui/parts/known-peers.mjs' || importsKnownPeers) {
      violations.push(`${pageRel} 沒載入 kit.css，${file} 卻用到 known-peers.mjs`)
    }
  }
  return violations
}

function loadingProblems(files, spClasses) {
  const pages = [...files.keys()].filter(f => f.startsWith('ui/pages/') && f.endsWith('.html')).sort()
  const graphs = new Map(pages.map(page => [page, pageGraph(page, files)]))
  const loadsKit = page => [...graphs.get(page)].some(f => cssRef(files.get(f) ?? '', 'kit.css'))
  const problems = []
  const referencing = [...files.keys()].filter(f => cssRef(files.get(f), 'known-peers.css')).sort()
  for (const file of referencing) {
    const owners = pages.filter(page => page === file || graphs.get(page).has(file) || pageDirFiles(page, files).includes(file))
    if (!owners.length) problems.push(`${file} 參照 known-peers.css，卻找不到載入它的頁面，無法確認同頁有 kit.css`)
    for (const page of owners) {
      if (!loadsKit(page)) problems.push(...exceptionViolations(page, files, spClasses))
    }
  }
  for (const page of pages) {
    if (!loadsKit(page)) problems.push(...exceptionViolations(page, files, spClasses))
  }
  return [...new Set(problems)].sort()
}

test('#2105 token 前提：kit.css 去註釋後每個 --sp-* 恰定義一次且值相等，known-peers.css 的 var(--sp-*) 都是已定義的', () => {
  assert.deepEqual(tokenProblems(read('ui/themes/base/kit.css'), read('ui/parts/known-peers.css')), [])
  const kit = ':root{--sp-1:4px;--sp-2:8px;--sp-3:12px;--sp-4:16px;--sp-5:24px}'
  assert.deepEqual(tokenProblems(kit, '.a{gap:var(--sp-2)}'), [])
  assert.deepEqual(tokenProblems(`/* --sp-2:99px */ ${kit}`, '.a{gap:var(--sp-2)}'), [])
  assert.ok(tokenProblems(`${kit} .x{--sp-2:8px}`, '.a{gap:var(--sp-2)}').some(p => p.includes('--sp-2 定義了 2 次')))
  assert.ok(tokenProblems(kit.replace('--sp-2:8px', '--sp-2:9px'), '.a{gap:var(--sp-2)}').some(p => p.includes('--sp-2 是 9px')))
  assert.ok(tokenProblems(kit, '.a{gap:var(--sp-9)}').some(p => p.includes('未定義的 --sp-9')))
  assert.ok(tokenProblems(kit, '/* .a{gap:var(--sp-9)} */ .b{gap:var(--sp-2)}').length === 0)
})

test('#2105 known-peers 間距：等於 token 值的寫死 px 歸零，token 用處不少於 2，剩餘寫死 px 不多於 0', () => {
  const found = scan(read('ui/parts/known-peers.css'))
  assert.ok(found.decls.length >= 2, `只掃到 ${found.decls.length} 條間距宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 2, `間距 token 只剩 ${found.tokenUses} 處，少於這片遷移的 2 處`)
  assert.ok(found.px.length <= 0, `間距寫死 px 剩 ${found.px.length} 處，高於遷移後的 0 處（遷移前 2 處）`)
})

test('#2105 間距掃描規則：等值異寫、非 token var 備援與自訂變數間接寫死都算寫死，只有 var(--sp-1)～var(--sp-5) 備援免計', () => {
  assert.deepEqual(scan('.a{padding:8px 10px;margin-top:4px;gap:6px}').exact.map(d => d.px), ['8px', '4px'])
  assert.deepEqual(scan('.a{PADDING:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{Padding:8PX}').exact.map(d => d.px), ['8PX'])
  assert.deepEqual(scan('.a{--pad:8px;padding:var(--pad)}').exact.map(d => [d.px, d.via]), [['8px', '--pad']])
  assert.deepEqual(scan('.a{--pad:8px 12px;padding:var(--pad)}').exact.map(d => d.px), ['8px', '12px'])
  assert.deepEqual(scan('.a{--a:var(--b);--b:8px;padding:var(--a)}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{--pad:10px;padding:var(--pad)}').px.length, 1)
  assert.deepEqual(scan('.a{--pad:8px;width:var(--pad)}').exact, [])
  assert.deepEqual(scan('.a{--pad:8px}').exact, [])
  assert.deepEqual(scan('.a{padding:var(--sp-2,8px) var(--sp-3);border:8px solid red;font-size:12px;width:16px}').exact, [])
  assert.deepEqual(scan('.a{padding:12PX;margin:4.0px;gap:16.00Px;row-gap:24.000pX}').exact.map(d => d.px), ['12PX', '4.0px', '16.00Px', '24.000pX'])
  assert.deepEqual(scan('.a{padding:12.5px;margin:4.5PX;gap:8.1px}').exact, [])
  assert.deepEqual(scan('.a{padding:12e0px;margin:1.2e1px;gap:.12e2px;row-gap:1200e-2px}').exact.map(d => d.px), ['12e0px', '1.2e1px', '.12e2px', '1200e-2px'])
  assert.deepEqual(scan('.a{padding:VAR( --sp-3 , 12px )}').exact, [])
  assert.deepEqual(scan('.a{padding:var(--x,12px);margin:var(--sp-6,12px);gap:var(--sp-22,12px)}').exact.map(d => d.px), ['12px', '12px', '12px'])
  assert.deepEqual(scan('.a{padding:var(--SP-2,8px)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{--custom:var(--sp-2,8px);padding:var(--custom)}').exact, [])
  assert.deepEqual(scan('.a{--a:var(--b);--b:var(--a);padding:var(--a)}').exact, [])
  assert.deepEqual(scan('.a{--a:4.0px;--b:var(--a);gap:var(--b)}').exact.map(d => d.px), ['4.0px'])
  assert.deepEqual(scan('.a{grid-gap:8px;grid-row-gap:12px;grid-column-gap:16px;GRID-GAP:4PX}').exact.map(d => d.px), ['8px', '12px', '16px', '4PX'])
  assert.deepEqual(scan('.a{padding:calc(8px + env(safe-area-inset-top,0px)) 10px}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{gap:var(--sp-2);margin:0 var(--sp-3)}').tokenUses, 2)
  assert.equal(scan('.a{gap:VAR(--sp-2);margin:0 var( --sp-3 , 12px )}').tokenUses, 2)
  assert.deepEqual(scan('/* .a{padding:8px} */ .b{gap:6px}').exact, [])
  assert.deepEqual(scan('.a{row-gap:8px;column-gap:12px;margin-inline-start:4px}').exact.map(d => d.px), ['8px', '12px', '4px'])
  assert.deepEqual(scan('.a{margin:-8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(
    spacingTokenClasses('.a .b{padding:var(--sp-2)} .c{gap:8px} .d,.e{margin:var(--sp-1)} @media (min-width:1px){.f{padding:var(--sp-3)}} /* .g{padding:var(--sp-4)} */'),
    ['a', 'b', 'd', 'e', 'f'],
  )
  assert.deepEqual(
    spacingTokenClasses('.a{padding:VAR(--sp-3)} .b{margin:var( --sp-3 , 12px )} .c{gap:var(--sp-6)} .d{padding:var(--sp-22)} .e{padding:var(--x)}'),
    ['a', 'b'],
  )
  assert.equal(usesClass('location.search', 'search'), false)
  assert.equal(usesClass('<div class="m-fps-row">', 'm-fps-row'), true)
  assert.equal(usesClass("querySelector('.m-fps-row')", 'm-fps-row'), true)
  assert.equal(usesClass('m-fps-row-x x-m-fps-row', 'm-fps-row'), false)
})

test('#2105 載入掃描規則：遞迴含子目錄，JS 注入 link 也算，沒載 kit 的頁面由掃描導出並查目錄與 import 圖', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-known-peers-2105-'))
  try {
    fs.mkdirSync(path.join(dir, 'toast', 'sub', 'deep'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'vendor'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'toast', 'toast.html'), '<div></div>')
    fs.writeFileSync(path.join(dir, 'toast', 'sub', 'deep', 'x.mjs'), "const cls = 'm-fps-row'")
    fs.writeFileSync(path.join(dir, 'vendor', 'lib.js'), "const cls = 'm-fps-row'")
    assert.deepEqual(walkFiles(dir, 'ui/pages'), ['ui/pages/toast/sub/deep/x.mjs', 'ui/pages/toast/toast.html'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  assert.equal(cssRef('<link rel="stylesheet" href="../../parts/known-peers.css">', 'known-peers.css'), true)
  assert.equal(cssRef("link.href = '../../parts/known-peers.css'", 'known-peers.css'), true)
  assert.equal(cssRef('// known-peers.css', 'known-peers.css'), false)
  const spClasses = ['m-fps-row', 'm-fps-spin']
  const clean = new Map([
    ['ui/pages/a/a.html', '<link href="../../parts/known-peers.css"><link href="../../themes/base/kit.css"><script type="module" src="a.js"></script>'],
    ['ui/pages/a/a.js', "import '../../lib/inject.mjs'\nimport { x } from '../../parts/known-peers.mjs'\nconst cls = 'm-fps-row'"],
    ['ui/pages/b/b.html', '<link href="../../parts/known-peers.css">'],
    ['ui/pages/c/c.html', '<div></div>'],
    ['ui/pages/d/d.html', '<script type="module" src="d.js"></script>'],
    ['ui/pages/d/d.js', "link.href = '../../themes/base/kit.css'\nother.href = '../../parts/known-peers.css'\nconst cls = 'm-fps-row'"],
    ['ui/lib/inject.mjs', "link.href = '../parts/known-peers.css'"],
  ])
  assert.deepEqual(loadingProblems(clean, spClasses), [])
  const subdirUse = new Map(clean)
  subdirUse.set('ui/pages/c/sub/deep/x.mjs', "const cls = 'm-fps-row'")
  assert.ok(loadingProblems(subdirUse, spClasses).some(p => p.includes('ui/pages/c/sub/deep/x.mjs') && p.includes('m-fps-row')))
  const graphUse = new Map(clean)
  graphUse.set('ui/pages/b/b.html', '<link href="../../parts/known-peers.css"><script type="module" src="b.js"></script>')
  graphUse.set('ui/pages/b/b.js', "import { x } from '../../parts/known-peers.mjs'")
  assert.ok(loadingProblems(graphUse, spClasses).some(p => p.includes('known-peers.mjs')))
  const injectedIntoNoKit = new Map(clean)
  injectedIntoNoKit.set('ui/pages/c/c.html', '<script type="module" src="c.js"></script>')
  injectedIntoNoKit.set('ui/pages/c/c.js', "import '../../lib/inject.mjs'\nconst cls = 'm-fps-spin'")
  assert.ok(loadingProblems(injectedIntoNoKit, spClasses).some(p => p.includes('m-fps-spin')))
  const orphan = new Map(clean)
  orphan.set('ui/lib/orphan.mjs', "link.href = '../parts/known-peers.css'")
  assert.ok(loadingProblems(orphan, spClasses).some(p => p.includes('ui/lib/orphan.mjs') && p.includes('找不到載入它的頁面')))
})

test('#2105 載入 known-peers.css 的頁面都有 kit.css，沒載 kit 的頁面沒用到遷移的間距 class', () => {
  const files = new Map(walkFiles(path.join(root, 'ui'), 'ui').map(f => [f, read(f)]))
  const referencing = [...files.keys()].filter(f => cssRef(files.get(f), 'known-peers.css'))
  assert.ok(referencing.length >= 1, `只找到 ${referencing.length} 個參照 known-peers.css 的檔，守門可能是空的`)
  const pages = [...files.keys()].filter(f => f.startsWith('ui/pages/') && f.endsWith('.html'))
  assert.ok(pages.length >= 2, `只找到 ${pages.length} 個頁面，守門可能是空的`)
  const noKitPages = pages.filter(page => ![...pageGraph(page, files)].some(f => cssRef(files.get(f) ?? '', 'kit.css')))
  assert.ok(noKitPages.length >= 1, '找不到沒載入 kit.css 的頁面，例外檢查可能是空的')
  const spClasses = spacingTokenClasses(read('ui/parts/known-peers.css'))
  assert.ok(spClasses.length >= 2, `只從 known-peers.css 導出 ${spClasses.length} 個用到 var(--sp-…) 的 class，守門可能是空的`)
  assert.ok(spClasses.includes('m-fps-spin') && spClasses.includes('m-fps-row'), '導出的 class 清單應含 m-fps-spin 與 m-fps-row，導出規則可能壞了')
  const scanned = new Set(noKitPages.flatMap(page => [...pageDirFiles(page, files), ...pageGraph(page, files)]))
  assert.ok(scanned.size >= 4, `例外檢查只掃到 ${scanned.size} 個檔，守門可能是空的`)
  assert.deepEqual(loadingProblems(files, spClasses), [])
})
