import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const TOKEN_NAME = /^--radius-1$/

function maskCommentsAndStrings(css) {
  let out = ''
  for (let i = 0; i < css.length; i++) {
    if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2)
      const stop = end < 0 ? css.length : end + 2
      out += css.slice(i, stop).replace(/[^\n\r]/g, ' ')
      i = stop - 1
    } else if (css[i] === '"' || css[i] === "'") {
      const quote = css[i]
      let j = i + 1
      while (j < css.length && css[j] !== quote && css[j] !== '\n') {
        if (css[j] === '\\') j++
        j++
      }
      const stop = Math.min(j + 1, css.length)
      out += css.slice(i, stop).replace(/[^\n\r]/g, ' ')
      i = stop - 1
    } else out += css[i]
  }
  return out
}

function decodeEscapes(css) {
  return css.replace(/\\([0-9a-fA-F]{1,6})[ \t\n\f\r]?|\\(.)/gs, (_, hex, ch) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : ch)
}

const prepared = css => decodeEscapes(maskCommentsAndStrings(css))

function radiusDecls(css) {
  const bare = prepared(css)
  return [...bare.matchAll(/(?:^|[;{}])[ \t\n\f\r]*((?:-webkit-|-moz-)?border(?:-[a-z]+)*-radius)[ \t\n\f\r]*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: m[2].trim() }))
}

function customDefs(css) {
  const bare = prepared(css)
  const defs = new Map()
  const add = (name, value) => {
    if (!defs.has(name)) defs.set(name, [])
    defs.get(name).push(value.trim())
  }
  for (const m of bare.matchAll(/(?:^|[;{}])[ \t\n\f\r]*(--[\w-]+)[ \t\n\f\r]*:([^;}]+)/g)) add(m[1], m[2])
  for (const m of bare.matchAll(/@property[ \t\n\f\r]+(--[\w-]+)[ \t\n\f\r]*\{([^}]*)\}/gi)) {
    for (const d of m[2].matchAll(/(?:^|;)[ \t\n\f\r]*initial-value[ \t\n\f\r]*:([^;]+)/gi)) add(m[1], d[1])
  }
  return defs
}

function varSpans(value) {
  const spans = []
  const re = /var\(/gi
  let m
  while ((m = re.exec(value)) !== null) {
    if (m.index > 0 && !/[ \t\n\f\r(,+)\/*]/.test(value[m.index - 1])) continue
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
      name: value.slice(m.index + 4, comma < 0 ? innerEnd : comma).replace(/^[ \t\n\f\r]+|[ \t\n\f\r]+$/g, ''),
      fallback: comma < 0 ? null : value.slice(comma + 1, innerEnd),
    })
    re.lastIndex = end
  }
  return spans
}

function plainPx(text) {
  return [...text.matchAll(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?px)\b/gi)].map(m => m[1])
}

function plainNonPx(text) {
  return [...text.matchAll(/(?<![\w.])((?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?(?:rem|em|pt|pc|in|cm|mm|q|vw|vh|vmin|vmax|svw|svh|lvw|lvh|dvw|dvh|ch|ex|cap|ic|lh|rlh))\b/gi)].map(m => m[1])
}

function hardcoded(value, defs, seen = new Set()) {
  const found = { px: [], nonPx: [] }
  const addText = text => { found.px.push(...plainPx(text)); found.nonPx.push(...plainNonPx(text)) }
  const merge = sub => { found.px.push(...sub.px); found.nonPx.push(...sub.nonPx) }
  let at = 0
  for (const span of varSpans(value)) {
    addText(value.slice(at, span.start))
    if (span.name === '--sp-1') found.nonPx.push('var(--sp-1)')
    else if (!TOKEN_NAME.test(span.name)) {
      if (!/^--[\w-]+$/.test(span.name)) addText(span.name)
      const next = new Set(seen)
      next.add(span.name)
      if (defs.has(span.name) && !seen.has(span.name)) {
        for (const def of defs.get(span.name)) merge(hardcoded(def, defs, next))
      }
      if (span.fallback !== null) merge(hardcoded(span.fallback, defs, next))
    }
    at = span.end
  }
  addText(value.slice(at))
  return found
}

function scan(css) {
  const decls = radiusDecls(css)
  const defs = customDefs(css)
  const px = decls.flatMap(d => hardcoded(d.value, defs).px.map(v => ({ ...d, px: v })))
  const nonPx = decls.flatMap(d => hardcoded(d.value, defs).nonPx.map(v => ({ ...d, px: v })))
  return {
    decls,
    px,
    nonPx,
    exact: px.filter(d => parseFloat(d.px) === 4),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/(?<![^ \t\n\f\r(,+)\/*])[Vv][Aa][Rr]\([ \t\n\f\r]*--radius-1[ \t\n\f\r]*(?=[,)])/g) ?? []).length, 0),
  }
}

function stylesheetHrefs(html) {
  const bare = html
    .replace(/<!--[\s\S]*?(?:--!?>|$)/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template\s*>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, '')
  const hrefs = []
  for (const tag of bare.matchAll(/<link\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attrs = {}
    for (const a of tag[0].matchAll(/(?<![\w:-])([a-zA-Z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/g)) {
      if (a[1].toLowerCase() === 'link') continue
      if (!(a[1].toLowerCase() in attrs)) attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? ''
    }
    const relValue = (attrs.rel ?? '').toLowerCase().split(/\s+/)
    if (!relValue.includes('stylesheet') || relValue.includes('alternate')) continue
    if ('disabled' in attrs) continue
    if (attrs.type && attrs.type.trim().toLowerCase() !== 'text/css') continue
    const media = (attrs.media ?? '').trim().toLowerCase()
    if (media && !/(^|,)\s*(all|screen)\b/.test(media) && !/^not\s+(print|speech)\b/.test(media)) continue
    if (attrs.href) hrefs.push(attrs.href)
  }
  return hrefs
}

test('#2105 token 前提：kit.css 的 --radius-1 為 4px，且全樹只有這一處定義', () => {
  const kit = read('ui/themes/base/kit.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const defs = [...kit.matchAll(/--radius-1\s*:\s*([^;}]+)/g)].map(m => m[1].trim())
  assert.deepEqual(defs, ['4px'], `kit.css 的 --radius-1 定義應恰一處且為 4px，實測 ${JSON.stringify(defs)}`)
  const rootBlocks = [...kit.matchAll(/:root\s*\{([^}]*)\}/g)].map(m => m[1])
  assert.ok(rootBlocks.some(b => /(?<![\w-])--radius-1\s*:\s*4px(?![\w.])/.test(b)), 'kit.css 的 --radius-1 要定義在 :root 裡')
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
})

test('#2105 style-settings 圓角：宣告恰 68 條，等於 token 值的寫死 4px 與非 px 長度歸零，token 用處恰 8，剩餘寫死 px 恰 50', () => {
  const found = scan(read('ui/parts/style-settings.css'))
  assert.equal(found.decls.length, 68, `圓角宣告應恰 68 條，實測 ${found.decls.length} 條，新增或刪減要同步更新守門`)
  assert.deepEqual(found.exact, [], 'border-radius 的 4px 要改 var(--radius-1)')
  assert.deepEqual(found.nonPx, [], 'border-radius 不准用非 px 長度或間距 token --sp-1 繞過圓角 token')
  assert.equal(found.tokenUses, 8, `圓角 token 應恰 8 處（遷移前 3 處，4 處 4px 與 1 處 var(--sp-1) 改用），實測 ${found.tokenUses} 處`)
  assert.equal(found.px.length, 50, `圓角寫死 px 應恰 50 處（遷移前 54 處），實測 ${found.px.length} 處`)
})

test('#2105 圓角掃描規則：等值異寫、廠商前綴、邏輯角、非 px 長度、間距 token、非 token var 備援、自訂變數與 @property 間接寫死、假 var（含標點前綴與非 CSS 空白）都算寫死，只有 var(--radius-1…) 備援免計', () => {
  assert.deepEqual(scan('.a{border-radius:4px;border-top-left-radius:3px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-1,4px);padding:4px;width:4px}').exact, [])
  assert.deepEqual(scan('.a{border-radius:calc(4px + 1px)}').exact.map(d => d.px), ['4px'])
  assert.equal(scan('.a{border-radius:var(--radius-1)}').tokenUses, 1)
  assert.deepEqual(scan('/* .a{border-radius:4px} */ .b{border-radius:3px}').exact, [])
  assert.deepEqual(scan('.a{BORDER-RADIUS:4PX;border-bottom-right-radius:4.0px;-moz-border-radius:04px}').exact.map(d => d.px), ['4PX', '4.0px', '04px'])
  assert.deepEqual(scan('.a{border-radius:4e0px .4e1px;border-top-left-radius:400e-2px;border-bottom-left-radius:0.04e2px}').exact.map(d => d.px), ['4e0px', '.4e1px', '400e-2px', '0.04e2px'])
  assert.deepEqual(scan('.a{border-radius:4.5px}').exact, [])
  assert.deepEqual(scan('.a{border-radius:4.5px}').px.map(d => d.px), ['4.5px'])
  assert.deepEqual(scan('.a{border-radius:VAR( --radius-1 , 4px )}').exact, [])
  assert.equal(scan('.a{border-radius:VAR( --radius-1 , 4px )}').tokenUses, 1)
  assert.deepEqual(scan('.a{border-radius:var(--undefined,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--RADIUS-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-10,4px);border-top-left-radius:var(--radius-1x,4px)}').exact.map(d => d.px), ['4px', '4px'])
  assert.equal(scan('.a{border-radius:var(--radius-10)}').tokenUses, 0)
  assert.deepEqual(scan('.a{border-radius:var(--x,var(--radius-1,4px))}').exact, [])
  assert.deepEqual(scan('.a{--custom:4px;border-radius:var(--custom)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{--a:var(--b);--b:4e0px;border-radius:var(--a)}').exact.map(d => d.px), ['4e0px'])
  assert.deepEqual(scan('.a{--custom:var(--radius-1,4px);border-radius:var(--custom)}').exact, [])
  assert.deepEqual(scan('.a{--a:var(--b);--b:var(--a);border-radius:var(--a)}').exact, [])
  assert.deepEqual(scan('.a{border-radius:xvar(--radius-1,4px);border-top-left-radius:my-var(--radius-1,4px);border-bottom-left-radius:-var(--radius-1,4px)}').exact.map(d => d.px), ['4px', '4px', '4px'])
  assert.equal(scan('.a{border-radius:xvar(--radius-1)}').tokenUses, 0)
  assert.deepEqual(scan('.a{-webkit-border-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{-webkit-border-top-left-radius:4PX;-MOZ-BORDER-TOP-LEFT-RADIUS:4PX}').exact.map(d => d.px), ['4PX', '4PX'])
  assert.deepEqual(scan('.a{border-start-start-radius:4px;border-end-end-radius:4PX}').exact.map(d => d.px), ['4px', '4PX'])
  assert.deepEqual(scan('.a{border-radius:0.25rem;border-top-left-radius:3pt;border-bottom-left-radius:calc(0.25em)}').nonPx.map(d => d.px), ['0.25rem', '3pt', '0.25em'])
  assert.deepEqual(scan('.a{border-radius:var(--x,0.25rem);border-top-left-radius:var(--radius-1,0.25rem)}').nonPx.map(d => d.px), ['0.25rem'])
  assert.deepEqual(scan('.a{--r:0.25rem;border-radius:var(--r)}').nonPx.map(d => d.px), ['0.25rem'])
  assert.deepEqual(scan('.a{border-radius:var(--sp-1)}').nonPx.map(d => d.px), ['var(--sp-1)'])
  assert.deepEqual(scan('.a{--r:var(--sp-1);border-radius:var(--r)}').nonPx.map(d => d.px), ['var(--sp-1)'])
  assert.deepEqual(scan('.a{border-radius:50%;border-top-left-radius:0}').nonPx, [])
  assert.deepEqual(scan('@property --r{syntax:"<length>";inherits:false;initial-value:4px} .a{border-radius:var(--r)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:.var(--radius-1,4px);border-top-left-radius:#var(--radius-1,4px);border-bottom-left-radius:!var(--radius-1,4px)}').exact.map(d => d.px), ['4px', '4px', '4px'])
  assert.equal(scan('.a{border-radius:.var(--radius-1)}').tokenUses, 0)
  assert.deepEqual(scan('.a{border-radius:var(--radius-1\u00a0,4px);border-top-left-radius:var(\u2028--radius-1,4px)}').exact.map(d => d.px), ['4px', '4px'])
  assert.equal(scan('.a{border-radius:var(--radius-1\u00a0,4px)}').tokenUses, 0)
  assert.deepEqual(scan('.a{&:hover{} border-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{content:"/*";border-radius:4px} .b{content:"*/"}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{content:";border-radius:4px"}').exact, [])
  assert.deepEqual(scan('.a{border-radiu\\73:4px}').exact.map(d => d.px), ['4px'])
})

test('#2105 載入 style-settings.css 的頁面都有真載入定義 token 的 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = []
  for (const f of pages) {
    const dir = path.posix.dirname(`ui/pages/${f}`)
    const resolved = stylesheetHrefs(read(`ui/pages/${f}`))
      .map(href => path.posix.normalize(path.posix.join(dir, href.split(/[?#]/)[0])))
    if (resolved.includes('ui/parts/style-settings.css')) loading.push({ f, resolved })
  }
  assert.deepEqual(loading.map(x => x.f).sort(), ['askpass/askpass.html', 'chat/chat.html', 'list/list.html', 'login/login.html', 'onboard/onboard.html', 'panel/panel.html', 'setup-progress/setup-progress.html', 'toast/toast.html'])
  for (const { f, resolved } of loading) {
    assert.ok(resolved.includes('ui/themes/base/kit.css'), `${f} 用了 var(--radius-1) 卻沒真載入 kit.css`)
  }
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" href="../../themes/base/kit.css">'), ['../../themes/base/kit.css'])
  assert.deepEqual(stylesheetHrefs('<!-- <link rel="stylesheet" href="kit.css"> -->'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="alternate stylesheet" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="preload" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" disabled href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" media="print" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" media="screen, print" href="kit.css">'), ['kit.css'])
  assert.deepEqual(stylesheetHrefs('<script>const s = "<link rel=stylesheet href=kit.css>"</script>'), [])
  assert.deepEqual(stylesheetHrefs('<noscript><link rel="stylesheet" href="kit.css"></noscript>'), [])
  assert.deepEqual(stylesheetHrefs('<template><link rel="stylesheet" href="kit.css"></template>'), [])
  assert.deepEqual(stylesheetHrefs('<link rel=stylesheet href=../../themes/base/kit.css/>'), ['../../themes/base/kit.css/'])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" data-href="../../themes/base/kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link data-rel="stylesheet" href="../../themes/base/kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" type="text/plain" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" media="not screen" href="kit.css">'), [])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" href="other.css" href="kit.css">'), ['other.css'])
  assert.deepEqual(stylesheetHrefs('<link rel="stylesheet" media="print" media="screen" href="kit.css">'), [])
})
