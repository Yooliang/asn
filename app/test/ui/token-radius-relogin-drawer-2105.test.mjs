import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const TOKEN_NAME = /^--radius-1$/

function unescapeCss(css) {
  return css.replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|\\(.)/g, (m, hex, ch) => {
    const n = hex ? parseInt(hex, 16) : 0
    const c = hex ? String.fromCodePoint(n === 0 || n > 0x10FFFF || (n >= 0xD800 && n <= 0xDFFF) ? 0xFFFD : n) : ch
    return /[\w-]/.test(c) || c.codePointAt(0) >= 128 ? c : '\uE000'
  })
}

function maskedCss(css) {
  const out = css.split('')
  const blank = (a, b) => { for (let i = a; i < b; i++) if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' ' }
  const escapeAt = i => {
    const hex = css.slice(i + 1).match(/^[0-9a-fA-F]{1,6}/)
    if (hex) {
      let end = i + 1 + hex[0].length
      if (css[end] === '\r' && css[end + 1] === '\n') end += 2
      else if (/[ \t\n\r\f]/.test(css[end] ?? '')) end++
      const n = parseInt(hex[0], 16)
      return { ch: String.fromCodePoint(n === 0 || n > 0x10FFFF || (n >= 0xD800 && n <= 0xDFFF) ? 0xFFFD : n), end }
    }
    if (css[i + 1] === '\r' && css[i + 2] === '\n') return { ch: '\n', end: i + 3 }
    return { ch: css[i + 1] ?? '', end: Math.min(css.length, i + 2) }
  }
  const identAt = i => {
    let name = ''
    let j = i
    while (j < css.length) {
      if (css[j] === '\\' && css[j + 1] !== '\n' && css[j + 1] !== '\r' && css[j + 1] !== '\f') {
        const esc = escapeAt(j)
        name += esc.ch
        j = esc.end
      } else if (/[\w-]/.test(css[j]) || css.charCodeAt(j) >= 128) {
        name += css[j]
        j++
      } else break
    }
    return { text: name, end: j }
  }
  for (let i = 0; i < css.length; i++) {
    if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      const stop = end < 0 ? css.length : end + 2
      blank(i, stop)
      i = stop - 1
    } else if (css[i] === '"' || css[i] === "'") {
      const quote = css[i]
      let j = i + 1
      for (; j < css.length; j++) {
        if (css[j] === '\\') {
          if (css[j + 1] === '\r' && css[j + 2] === '\n') j += 2
          else j++
          continue
        }
        if (css[j] === quote) { j++; break }
        if (css[j] === '\n' || css[j] === '\r' || css[j] === '\f') break
      }
      blank(i, j)
      i = j - 1
    } else if (/[a-zA-Z_\-]/.test(css[i]) || css.charCodeAt(i) >= 128 || css[i] === '\\') {
      const ident = identAt(i)
      if (ident.end === i) continue
      if (ident.text.toLowerCase() === 'url' && css[ident.end] === '(' && !/[\w#@.\-]/.test(css[i - 1] ?? '') && (css.charCodeAt(i - 1) || 0) < 128) {
        let j = ident.end + 1
        for (;;) {
          while (j < css.length && /[ \t\n\r\f]/.test(css[j])) j++
          if (css[j] === '/' && css[j + 1] === '*') {
            const end = css.indexOf('*/', j + 2)
            j = end < 0 ? css.length : end + 2
            continue
          }
          break
        }
        if (css[j] !== '"' && css[j] !== "'") {
          j = ident.end + 1
          for (; j < css.length; j++) {
            if (css[j] === '\\') { j++; continue }
            if (css[j] === ')') { j++; break }
          }
          blank(i, j)
          i = j - 1
          continue
        }
      }
      i = ident.end - 1
    }
  }
  const bare = unescapeCss(out.join('')).split('')
  const paren = []
  const inParen = () => paren.some(c => c === '(' || c === '[')
  for (let i = 0; i < bare.length; i++) {
    const ch = bare[i]
    if (ch === '(' || ch === '[' || ch === '{') {
      if (ch === '{' && inParen()) bare[i] = ' '
      paren.push(ch)
    } else if (ch === ')' || ch === ']' || ch === '}') {
      const open = ch === ')' ? '(' : ch === ']' ? '[' : '{'
      if (paren[paren.length - 1] === open) {
        if (ch === '}' && paren.slice(0, -1).some(c => c === '(' || c === '[')) bare[i] = ' '
        paren.pop()
      } else if (inParen()) bare[i] = ' '
    } else if (ch === ';' && inParen()) bare[i] = ' '
  }
  return bare.join('')
}

function bareCss(css) {
  return maskedCss(css)
}

function propertyRegs(css) {
  const bare = maskedCss(css)
  const regs = []
  for (const m of bare.matchAll(/(?<![\w-])@property\s+(--[\w\-\u0080-\uFFFF]+)\s*\{/gi)) {
    let depth = 1
    let i = m.index + m[0].length
    for (; i < bare.length && depth > 0; i++) {
      if (bare[i] === '{') depth++
      else if (bare[i] === '}') depth--
    }
    const body = bare.slice(m.index + m[0].length, depth === 0 ? i - 1 : bare.length)
    const initials = [...body.matchAll(/(?:^|[;{}\s])\s*initial-value\s*:([^;}]+)/gi)].map(x => x[1].trim())
    regs.push({ prop: m[1], initials })
  }
  return regs
}

function tokenDefs(css) {
  const bare = bareCss(css)
  const defs = [...bare.matchAll(/(?<![\w-])--radius-1\s*:\s*([^;}]+)/g)].map(m => m[1].trim())
  for (const reg of propertyRegs(css)) {
    if (reg.prop === '--radius-1') defs.push(...(reg.initials.length ? reg.initials : ['']))
  }
  return defs
}

function rootTokenDefs(css) {
  const bare = maskedCss(css)
  const values = []
  const blocks = []
  let stmtStart = 0
  for (let i = 0; i < bare.length; i++) {
    const ch = bare[i]
    if (ch === '{') {
      const prelude = bare.slice(stmtStart, i).trim()
      blocks.push(/^@(media|supports|layer|scope|container|document|starting-style)\b/i.test(prelude) ? 'rules' : 'decl')
      stmtStart = i + 1
      continue
    }
    if (ch === '}') {
      const segment = bare.slice(stmtStart, i).trim()
      if (blocks.length === 0) continue
      if (blocks[blocks.length - 1] === 'rules' && segment !== '' && !segment.startsWith('@')) continue
      blocks.pop()
      stmtStart = i + 1
      continue
    }
    if (ch === ';') {
      const segment = bare.slice(stmtStart, i).trim()
      if (segment.startsWith('@') || blocks[blocks.length - 1] === 'decl') stmtStart = i + 1
      continue
    }
    if (blocks.length !== 0 || ch !== ':') continue
    const m = bare.slice(i).match(/^:root\s*\{/i)
    if (!m) continue
    if (bare.slice(stmtStart, i).trim() !== '') continue
    let level = 1
    let k = i + m[0].length
    for (; k < bare.length && level > 0; k++) {
      if (bare[k] === '{') level++
      else if (bare[k] === '}') level--
    }
    const body = bare.slice(i + m[0].length, level === 0 ? k - 1 : bare.length)
    let inner = 0
    let start = 0
    const segments = []
    for (let n = 0; n < body.length; n++) {
      if (body[n] === '{') inner++
      else if (body[n] === '}') inner--
      else if (body[n] === ';' && inner === 0) { segments.push(body.slice(start, n)); start = n + 1 }
    }
    segments.push(body.slice(start))
    for (const segment of segments) {
      const decl = segment.match(/^\s*--radius-1\s*:([\s\S]+)$/)
      if (decl) values.push(decl[1].trim())
    }
    i = k - 1
    stmtStart = k
  }
  return values
}

function radiusDecls(css) {
  const bare = bareCss(css)
  return [...bare.matchAll(/(?:^|[;{}\s])\s*((?:-(?:[a-z_][\w]*-)+)?(?:border(?:-[a-z]+)*-radius(?:-[a-z]+)?|clip-path|shape-outside))\s*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase().replace(/^-(?:[a-z_][\w]*-)+(?=clip-path$|shape-outside$)/, ''), value: m[2].trim() }))
    .filter(d => !/^(clip-path|shape-outside)$/.test(d.prop) || /\bround\b/i.test(d.value))
    .map(d => /^(clip-path|shape-outside)$/.test(d.prop) ? { ...d, value: d.value.slice(d.value.toLowerCase().indexOf('round') + 5).trim() } : d)
}

function customDefs(css) {
  const bare = bareCss(css)
  const defs = new Map()
  const add = (name, value) => {
    if (!defs.has(name)) defs.set(name, [])
    defs.get(name).push(value.trim())
  }
  for (const m of bare.matchAll(/(?:^|[;{}\s])\s*(--[\w\-\u0080-\uFFFF]+)\s*:([^;}]+)/g)) add(m[1], m[2])
  for (const reg of propertyRegs(css)) {
    for (const initial of reg.initials) add(reg.prop, initial)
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
      if (!/^--[\w\-\u0080-\uFFFF]+$/.test(span.name)) found.push(...plainPx(span.name))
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
    tokenUses: decls.reduce((n, d) => n + (d.value.match(/(?<![\w-])[Vv][Aa][Rr]\(\s*--radius-1\s*(?=[,)])/g) ?? []).length, 0),
  }
}


test('#2105 token 前提：kit.css 的 :root 定義 --radius-1 為 4px，且全樹只有這一處定義', () => {
  assert.deepEqual(rootTokenDefs(read('ui/themes/base/kit.css')), ['4px'], '--radius-1 應在頂層真 :root 定義為 4px，@media 內、後代選擇器、巢狀規則與字串裡的假 :root 不算')
  const defs = tokenDefs(read('ui/themes/base/kit.css'))
  assert.deepEqual(defs, ['4px'], `kit.css 的 --radius-1 定義應恰一處且為 4px，實測 ${JSON.stringify(defs)}`)
  const uiDir = path.join(root, 'ui')
  const cssFiles = fs.readdirSync(uiDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css'))
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 份 CSS，守門可能是空的`)
  for (const f of cssFiles) {
    if (f === 'themes/base/kit.css') continue
    assert.deepEqual(tokenDefs(read(`ui/${f}`)), [], `ui/${f} 重新定義了 --radius-1，token 值不再逐一相等`)
  }
})

test('#2105 relogin-drawer 圓角：宣告數恰釘 5 條、值恰為實測 22px 22px 0 0／3px／3px／50%／50%、寫死 px 恰四處、等值 4px 寫死零處、非 px 白名單恰 50% 兩處，新增寫死／非 px／間接引用都要更新守門', () => {
  const found = scan(read('ui/parts/relogin-drawer.css'))
  assert.equal(found.decls.length, 5, `relogin-drawer.css 圓角宣告應恰為實測 5 條，掃到 ${found.decls.length} 條，新增宣告（非 px 圓角也算）要在同一張 PR 更新這支守門`)
  assert.deepEqual(found.decls.map(d => d.prop), ['border-radius', 'border-radius', 'border-radius', 'border-radius', 'border-radius'], 'relogin-drawer.css 圓角宣告屬性應恰為實測五處 border-radius，換成四角分寫或廠商前綴要在同一張 PR 更新這支守門')
  assert.deepEqual(found.decls.map(d => d.value), ['22px 22px 0 0', '3px', '3px', '50%', '50%'], 'relogin-drawer.css 圓角宣告值應恰為實測五處，五者都沒有等值設計變數（--radius-1 為 4px），不改數值，換值或新增都要在同一張 PR 更新這支守門')
  assert.deepEqual(found.px.map(d => d.px), ['22px', '22px', '3px', '3px'], 'relogin-drawer.css 寫死圓角 px 應恰為實測四處，換值或新增都要在同一張 PR 更新這支守門')
  assert.deepEqual(found.exact, [], '等於 --radius-1 的寫死 4px 應恰為零處，新增的要改 var(--radius-1)')
  assert.equal(found.tokenUses, 0, `圓角 token 用處應恰為實測 0 處，掃到 ${found.tokenUses} 處，遷移時要在同一張 PR 更新這支守門`)
  assert.deepEqual(found.decls.map(d => d.value).filter(v => !/px/i.test(v)), ['50%', '50%'], 'relogin-drawer.css 非 px 圓角白名單應恰為實測 50% 兩處，新增 rem／%／關鍵字圓角要在同一張 PR 更新這支守門')
})

test('#2105 圓角掃描規則：只看 border-radius 與四角長寫（含通用廠商前綴），只有真 var(--radius-1) 的備援值不算寫死，其他 var() 備援、calc() 裡的、自訂變數間接寫死與假 var 都照算，px 大小寫、小數與科學記號寫法正規化後比對，非 px 宣告也進宣告數，巢狀規則後、註釋當空白、跳脫重定義與 CRLF 終止符、@property 間接都照掃，假 var 不算 token 用處、@property 缺 initial-value 與假 :root 都照擋', () => {
  assert.deepEqual(scan('.a{border-radius:4px 3px;border-top-left-radius:4px}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scan('.a{border-radius:4PX;border-bottom-right-radius:4.0px;border-start-start-radius:4.00Px}').exact.map(d => d.px), ['4PX', '4.0px', '4.00Px'])
  assert.deepEqual(scan('.a{border-radius:4.5px;border-top-right-radius:3.9PX}').exact, [])
  assert.deepEqual(scan('.a{border-radius:4e0px;border-top-left-radius:.4e1px;border-bottom-left-radius:400e-2px;border-bottom-right-radius:0.04e2px}').exact.map(d => d.px), ['4e0px', '.4e1px', '400e-2px', '0.04e2px'])
  assert.deepEqual(scan('.a{border-radius:4E+0PX}').exact.map(d => d.px), ['4E+0PX'])
  assert.deepEqual(scan('.a{border-radius:var(--x,4e0px);border-top-left-radius:calc(4e0px);border-bottom-left-radius:var(--radius-1,4e0px)}').exact.map(d => d.px), ['4e0px', '4e0px'])
  assert.deepEqual(scan('.a{border-radius:4.5e0px}').exact, [])
  assert.deepEqual(scan('.a{border-radius:4.5e0px}').px.map(d => d.px), ['4.5e0px'])
  assert.deepEqual(scan('.a{BORDER-RADIUS:4px;Border-Top-Left-Radius:4PX}').exact.map(d => d.px), ['4px', '4PX'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-1,4px);border:4px solid red;padding:4px;width:4px}').exact, [])
  assert.deepEqual(scan('.a{border-radius:VAR( --radius-1 , 4px )}').exact, [])
  assert.deepEqual(scan('.a{border-radius:var(--radius-1,calc(2px + 2px))}').exact, [])
  assert.deepEqual(scan('.a{border-radius:var(--x,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--x,4.0PX)}').exact.map(d => d.px), ['4.0PX'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-2,4px);border-top-left-radius:var(--radius-11,4px);border-bottom-left-radius:var(--brand-radius,4px)}').exact.map(d => d.px), ['4px', '4px', '4px'])
  assert.deepEqual(scan('.a{border-radius:var(--x,calc(4px))}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--x,var(--radius-1,4px))}').exact, [])
  assert.deepEqual(scan('.a{border-radius:calc(4px + 1px) 3px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:calc(var(--radius-1) + 1px)}').exact, [])
  assert.equal(scan('.a{border-radius:var(--radius-1);border-top-left-radius:var(--radius-1,4px)}').tokenUses, 2)
  assert.equal(scan('.a{border-radius:VAR(--radius-1,4px);border-top-left-radius:var(--x,4px)}').tokenUses, 1)
  assert.deepEqual(scan('/* .a{border-radius:4px} */ .b{border-radius:3px}').exact, [])
  assert.deepEqual(scan('.a{-moz-border-radius:04px;-MOZ-BORDER-TOP-LEFT-RADIUS:4PX}').exact.map(d => d.px), ['04px', '4PX'])
  assert.deepEqual(scan('.a{--custom:4px;border-radius:var(--custom)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{--custom:4.0PX;border-top-left-radius:var(--custom)}').exact.map(d => d.px), ['4.0PX'])
  assert.deepEqual(scan('.a{--a:var(--b);--b:4e0px;border-radius:var(--a)}').exact.map(d => d.px), ['4e0px'])
  assert.deepEqual(scan('.a{--custom:var(--radius-1,4px);border-radius:var(--custom)}').exact, [])
  assert.deepEqual(scan('.a{--a:var(--b);--b:var(--a);border-radius:var(--a)}').exact, [])
  assert.deepEqual(scan('.a{--custom:4px;border-radius:3px}').exact, [])
  assert.deepEqual(scan('.a{border-radius:var(--RADIUS-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.equal(scan('.a{border-radius:var(--radius-10)}').tokenUses, 0)
  assert.deepEqual(scan('.a{border-radius:myvar(--radius-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--radius-1x,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:4px/8px}').px.map(d => d.px), ['4px', '8px'])
  assert.deepEqual(scan('.a{border-radius:22px 22px 0 0}').px.map(d => d.px), ['22px', '22px'])
  assert.equal(scan('.a{border-radius:1rem}').decls.length, 1, '非 px 圓角宣告也要被宣告數恰釘抓到')
  assert.deepEqual(scan('.a{border-radius:1rem}').px, [], '非 px 圓角宣告不進寫死 px 清單，靠宣告數與宣告值恰釘擋')
  assert.equal(scan('.a{border-radius:50%}').decls.length, 1)
  assert.deepEqual(scan('.a{-webkit-border-radius:4px;-moz-border-radius-topleft:4PX}').exact.map(d => d.px), ['4px', '4PX'])
  assert.deepEqual(scan(String.raw`.a{border\-radius:4px;border-top-left-radius:4\70x}`).exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scan('.a{clip-path:inset(0 round 4px);shape-outside:inset(0 round 3px)}').exact.map(d => d.px), ['4px'])
  assert.equal(scan('.a{clip-path:inset(4px)}').decls.length, 0)
  assert.equal(scan('.a{border-radius:var(--sp-2)}').decls.length, 1, '引用非圓角變數的新宣告靠宣告數恰釘擋')
  assert.deepEqual(scan('.a{.b{color:red}border-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{.b{color:red}--custom:4px;border-radius:var(--custom)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{clip-path:inset(0 round/**/4px);shape-outside:inset(0 round/**/4px)}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(tokenDefs(String.raw`.a{--radius\-1:9px}`), ['9px'])
  assert.deepEqual(tokenDefs('@property --radius-1{syntax:"<length>";inherits:false;initial-value:9px}'), ['9px'])
  assert.deepEqual(scan('.a{border\\2d\r\nradius:4px;border-top-left-radius:4\\70\r\nx}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scan('.a{border\\2d\rradius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--custom)}@property --custom{syntax:"<length>";inherits:false;initial-value:4px}').exact.map(d => d.px), ['4px'])
  assert.equal(scan('.a{border-radius:myvar(--radius-1);border-top-left-radius:-var(--radius-1)}').tokenUses, 0)
  assert.equal(scan('.a{border-radius:calc(var(--radius-1))}').tokenUses, 1)
  assert.deepEqual(scan('.a{-khtml-border-radius:4px;-o-border-radius:4px;-ms-border-radius:4px;-khtml-border-top-left-radius:4PX}').exact.map(d => d.px), ['4px', '4px', '4px', '4PX'])
  assert.equal(scan('.a{-khtml-border-radius:1rem}').decls.length, 1, '通用廠商前綴的非 px 宣告也要進宣告數')
  assert.deepEqual(tokenDefs('@property --radius-1{syntax:"<length>";inherits:false}'), [''], '缺 initial-value 的 @property 註冊也要算重定義')
  assert.deepEqual(tokenDefs('@property --radius-1{syntax:"<length>";inherits:false;initial-value:99px}'), ['99px'])
  assert.deepEqual(tokenDefs('@property --radius-1{syntax:"<length>";inherits:false;initial-value:4px}'), ['4px'], 'initial-value 等值也算另一處定義')
  assert.deepEqual(rootTokenDefs(':root{--radius-1:4px}'), ['4px'])
  assert.deepEqual(rootTokenDefs('@media print{:root{--radius-1:4px}}'), [])
  assert.deepEqual(rootTokenDefs('.x :root{--radius-1:4px}'), [])
  assert.deepEqual(rootTokenDefs(':root{&:hover{--radius-1:4px}}'), [])
  assert.deepEqual(rootTokenDefs(':root{content:"--radius-1:4px;"}'), [])
  assert.deepEqual(rootTokenDefs('/* :root{--radius-1:4px} */'), [])
  assert.deepEqual(rootTokenDefs(':root[data-skin="line"]{--radius-1:4px}'), [])
  assert.deepEqual(scan('.a{-KHTML-BORDER-RADIUS:4px;-foo1-border-radius:4PX;-foo-bar-border-radius:4px}').exact.map(d => d.px), ['4px', '4PX', '4px'])
  assert.deepEqual(tokenDefs('@PROPERTY --radius-1 { syntax:"}"; inherits:false }'), [''])
  assert.deepEqual(scan('.a{border-radius:var(--custom)}@property --custom{syntax:"}";inherits:false;initial-value:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(rootTokenDefs('@supports (display:block){:root{--radius-1:4px}}'), [])
  assert.deepEqual(rootTokenDefs(':root{--radius-1:4px}:root{--radius-1:9px}'), ['4px', '9px'])
  assert.deepEqual(rootTokenDefs(String.raw`\:root{--radius-1:4px}`), [])
  assert.deepEqual(rootTokenDefs(String.raw`.x\} :root{--radius-1:4px}`), [])
  assert.deepEqual(rootTokenDefs(String.raw`.x\; :root{--radius-1:4px}`), [])
  assert.deepEqual(rootTokenDefs(String.raw`:root{--x:a\;--radius-1:4px}`), [])
  assert.deepEqual(rootTokenDefs(String.raw`:root{--radius-1\:4px}`), [])
  assert.deepEqual(rootTokenDefs(String.raw`:root{--radius-1\3a 4px}`), [])
  assert.deepEqual(rootTokenDefs(String.raw`:root{--x:a\3b --radius-1:4px}`), [])
  assert.deepEqual(rootTokenDefs(String.raw`:\72 oot{--radius\-1:4px}`), ['4px'])
  assert.deepEqual(scan('.a{-webkit-clip-path:inset(0 round 4px);-webkit-shape-outside:inset(0 round 4PX);-moz-clip-path:inset(0 round 3px)}').exact.map(d => d.px), ['4px', '4PX'])
  assert.equal(scan('.a{-webkit-clip-path:inset(4px)}').decls.length, 0)
  assert.deepEqual(scan('.a{border-radius:var(--custom)}@property --custom{syntax:"<length>";inherits:false;initial-value:3px;initial-value:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(tokenDefs('@property --radius-1{syntax:"<length>";inherits:false;initial-value:3px;initial-value:99px}'), ['3px', '99px'])
  assert.deepEqual(scan('.x{content:"/*"} .y{border-radius:4px} .z{content:"*/"}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(tokenDefs('.x{content:"/*"} .y{--radius-1:9px} .z{content:"*/"}'), ['9px'])
  assert.deepEqual(rootTokenDefs('/*;:root{--radius-1:4px}'), [])
  assert.deepEqual(rootTokenDefs('";:root{--radius-1:4px}'), [])
  assert.deepEqual(rootTokenDefs('"a\\\n;:root{--radius-1:4px}"'), [])
  assert.deepEqual(rootTokenDefs('.x;:root{--radius-1:4px}'), [])
  assert.deepEqual(rootTokenDefs('@charset "utf-8";:root{--radius-1:4px}'), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--custom)}@property --custom{syntax:"<length>";inherits:false;foo:"x\n;initial-value:4px;bar:"y"}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{-foo_bar-border-radius:4px;-foo_bar-clip-path:inset(0 round 4PX)}').exact.map(d => d.px), ['4px', '4PX'])
  assert.deepEqual(scan('.a{/*😀*/border-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(tokenDefs('.a{/*😀*/--radius-1:9px}'), ['9px'])
  assert.deepEqual(scan('.a{content:"😀";border-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{background:url(/*);border-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(tokenDefs('.a{background:url(/*);--radius-1:9px}'), ['9px'])
  assert.deepEqual(rootTokenDefs('@media print{.a{background:url(})}:root{--radius-1:4px}}'), [])
  assert.deepEqual(rootTokenDefs('.x{.y{background:url(})}:root{--radius-1:4px}}'), [])
  assert.deepEqual(rootTokenDefs('@media print{.a{--x:fn(});}:root{--radius-1:4px}}'), [])
  assert.deepEqual(scan('.a{border-radius:var(--custom)}@property --custom{syntax:"<length>";inherits:false;foo:url(});initial-value:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan(String.raw`.a{--x:\";border-radius:4px;--y:\"}`).exact.map(d => d.px), ['4px'])
  assert.deepEqual(tokenDefs(String.raw`.a{--x:\";--radius-1:9px;--y:\"}`), ['9px'])
  assert.deepEqual(scan(String.raw`.a{--x:\/*;border-radius:4px;content:"*/"}`).exact.map(d => d.px), ['4px'])
  assert.deepEqual(tokenDefs(String.raw`.a{--x:\"} @property --radius-1{syntax:"*";inherits:false} .b{--y:\"}`), [''])
  assert.deepEqual(rootTokenDefs(String.raw`.a{--x:\"} @media print{ " ; } :root{--radius-1:4px} .b{--y:"}`), [])
  assert.deepEqual(scan(String.raw`.a{background:u\72l(x/*);border-radius:4px;content:"*/"}`).exact.map(d => d.px), ['4px'])
  assert.deepEqual(tokenDefs(String.raw`.a{background:\55 RL(x/*);--radius-1:9px;content:"*/"}`), ['9px'])
  assert.deepEqual(scan('.a{content:"x\\\r\n";border-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{--café:4px;border-radius:var(--café)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{--😀:4px;border-radius:var(--😀)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{border-radius:var(--café)}@property --café{syntax:"<length>";inherits:false;initial-value:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan(String.raw`.a{--caf\e9:4px;border-radius:var(--caf\e9)}`).exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{background:url(/**/")");border-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(tokenDefs('.a{background:url(/**/")");--radius-1:9px}'), ['9px'])
  assert.deepEqual(rootTokenDefs('}:root{--radius-1:4px}'), [])
  assert.deepEqual(rootTokenDefs('.x{color:red}}:root{--radius-1:4px}'), [])
  assert.deepEqual(rootTokenDefs('@media print{ .x[foo=)]} :root{--radius-1:4px} }'), [])
  assert.deepEqual(scan('.a{border-radius:var(--custom)}@property --custom{syntax:"<length>";inherits:false;.x{color:red}initial-value:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan(String.raw`.a{border-radius:\ffffffpx}`).exact, [])
  assert.deepEqual(rootTokenDefs('@media print{ @foo fn({) } :root{--radius-1:4px} }'), [])
  assert.deepEqual(rootTokenDefs('@media print{ @foo [{] } :root{--radius-1:4px} }'), [])
  assert.deepEqual(rootTokenDefs('@media print{ @foo 1url({) } :root{--radius-1:4px} }'), [])
  assert.deepEqual(scan('.a{border-radius:var(--custom)}@property --custom{syntax:"<length>";inherits:false;foo:fn({)};initial-value:4px}').exact.map(d => d.px), ['4px'])
})
