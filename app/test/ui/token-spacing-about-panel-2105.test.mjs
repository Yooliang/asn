import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'
import { TOKENS, scan, spDefinitions, spacingTokenClasses, usesClass } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
function kitlessClassViolations(html, files, classes) {
  if (loadsKitCss(html)) return []
  return files.flatMap(({ file, text }) => classes.filter(cls => usesClass(text, cls)).map(cls => `${file} 用到 ${cls}`))
}

const SCANNER_IMPORT = "import { TOKENS, scan, spDefinitions, spacingTokenClasses, usesClass } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'"
const KIT_IMPORT = "import { loadsKitCss } from '../helpers/kit-css-load.mjs'"
const EXACT_IMPORTS = [SCANNER_IMPORT, KIT_IMPORT]
const BANNED_NAMES = ['TOKENS', 'scan', 'spDefinitions', 'spacingTokenClasses', 'usesClass', 'loadsKitCss', 'stripComments', 'maskCommentsAndStrings', 'spacingDecls', 'varSpans', 'hardcodedPx']
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'instanceof', 'yield', 'await', 'else', 'do', 'throw'])
function maskJs(source) {
  const blank = text => text.replace(/[^\n\r]/g, ' ')
  let out = '', i = 0, prev = ''
  const stack = [{ template: false, braces: 0, expr: false }]
  while (i < source.length) {
    const ctx = stack[stack.length - 1], ch = source[i]
    if (ctx.template) {
      if (ch === '\\') { out += blank(source.slice(i, i + 2)); i += 2 }
      else if (ch === '`') { out += ch; i++; stack.pop(); prev = 'value' }
      else if (ch === '$' && source[i + 1] === '{') { out += '${'; i += 2; stack.push({ template: false, braces: 0, expr: true }); prev = '{' }
      else { out += blank(ch); i++ }
      continue
    }
    if (source.startsWith('//', i) || source.startsWith('/*', i)) {
      const end = source.startsWith('//', i) ? source.indexOf('\n', i) : source.indexOf('*/', i + 2)
      const stop = end < 0 ? source.length : source.startsWith('//', i) ? end : end + 2
      out += blank(source.slice(i, stop)); i = stop; continue
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1
      while (j < source.length && source[j] !== ch && source[j] !== '\n') j += source[j] === '\\' ? 2 : 1
      const closed = source[j] === ch
      out += ch + blank(source.slice(i + 1, j)) + (closed ? ch : ''); i = closed ? j + 1 : j; prev = 'value'; continue
    }
    if (ch === '`') { out += ch; i++; stack.push({ template: true, braces: 0, expr: false }); continue }
    if (ch === '/' && prev !== 'value' && prev !== '}' && prev !== '.' && (prev === '' || !/^[A-Za-z_$]/.test(prev) || REGEX_KEYWORDS.has(prev))) {
      let j = i + 1, inClass = false
      while (j < source.length && source[j] !== '\n') {
        if (source[j] === '\\') j += 2
        else if (source[j] === '[') { inClass = true; j++ }
        else if (source[j] === ']') { inClass = false; j++ }
        else if (source[j] === '/' && !inClass) break
        else j++
      }
      const closed = source[j] === '/'
      out += '/' + blank(source.slice(i + 1, j)) + (closed ? '/' : ''); i = closed ? j + 1 : j; prev = 'value'; continue
    }
    if (ch === '{') { ctx.braces++; out += ch; i++; prev = ch; continue }
    if (ch === '}') {
      if (ctx.expr && ctx.braces === 0) { out += ch; i++; stack.pop(); continue }
      ctx.braces = Math.max(0, ctx.braces - 1); out += ch; i++; prev = ch; continue
    }
    if (/[A-Za-z_$]/.test(ch) || ch.charCodeAt(0) >= 128 || (ch === '\\' && source[i + 1] === 'u')) {
      let j = i
      while (j < source.length) {
        const c = source[j]
        if (/[\w$]/.test(c) || c.charCodeAt(0) >= 128) j++
        else if (c === '\\' && source[j + 1] === 'u') {
          if (source[j + 2] === '{') { const close = source.indexOf('}', j + 3); j = close < 0 ? source.length : close + 1 }
          else j += 6
        } else break
      }
      prev = source.slice(i, j); out += prev; i = j; continue
    }
    if (/[0-9]/.test(ch)) { let j = i; while (j < source.length && /[\w.]/.test(source[j])) j++; out += source.slice(i, j); i = j; prev = 'value'; continue }
    if (source.startsWith('...', i)) { out += '...'; i += 3; prev = '...'; continue }
    if (source.startsWith('++', i) || source.startsWith('--', i)) { out += source.slice(i, i + 2); i += 2; prev = 'value'; continue }
    out += ch; i++
    if (!/\s/.test(ch)) prev = ch === ')' || ch === ']' ? 'value' : ch
  }
  return out
}
function tokenizeJs(code) {
  const tokens = [], multi = ['...', '===', '!==', '**=', '<<=', '>>=', '>>>', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '**', '<<', '>>', '&=', '|=', '^=']
  let i = 0
  while (i < code.length) {
    const ch = code[i]
    if (/\s/.test(ch)) { i++; continue }
    if (ch === '$' && code[i + 1] === '{') { tokens.push({ kind: 'punct', value: '${' }); i += 2; continue }
    if (/[A-Za-z_$]/.test(ch) || ch.charCodeAt(0) >= 128 || /[0-9]/.test(ch)) {
      const isNumber = /[0-9]/.test(ch)
      let j = i
      while (j < code.length && (isNumber ? /[\w.]/.test(code[j]) : /[\w$]/.test(code[j]) || code[j].charCodeAt(0) >= 128)) j++
      tokens.push({ kind: isNumber ? 'number' : 'name', value: code.slice(i, j) }); i = j; continue
    }
    if (ch === '"' || ch === "'") {
      const end = code.indexOf(ch, i + 1)
      tokens.push({ kind: 'string', value: '' }); i = end < 0 ? code.length : end + 1; continue
    }
    const found = multi.find(m => code.startsWith(m, i))
    tokens.push({ kind: 'punct', value: found ?? ch }); i += found ? found.length : 1
  }
  return tokens
}
function boundNames(tokens) {
  const bound = new Set(), value = i => tokens[i]?.value, kind = i => tokens[i]?.kind
  const matching = start => {
    const pairs = { '(': ')', '[': ']', '{': '}', '${': '}' }, stack = [pairs[value(start)]]
    for (let i = start + 1; i < tokens.length; i++) {
      if (pairs[value(i)]) stack.push(pairs[value(i)])
      else if (value(i) === stack[stack.length - 1]) { stack.pop(); if (stack.length === 0) return i }
    }
    return tokens.length
  }
  const skipExpr = (i, stops) => {
    let depth = 0
    while (i < tokens.length) {
      const v = value(i)
      if (depth === 0 && stops.includes(v)) break
      if (v === '(' || v === '[' || v === '{' || v === '${') depth++
      else if (v === ')' || v === ']' || v === '}') { if (depth === 0) break; depth-- }
      i++
    }
    return i
  }
  const pattern = i => {
    if (value(i) === '...') return pattern(i + 1)
    if (kind(i) === 'name') { bound.add(value(i)); return i + 1 }
    if (value(i) === '{' || value(i) === '[') {
      const close = value(i) === '{' ? '}' : ']'
      i++
      while (i < tokens.length && value(i) !== close) {
        if (value(i) === ',') { i++; continue }
        if (close === ']') i = pattern(i)
        else if (value(i) === '...') i = pattern(i + 1)
        else if (value(i) === '[') { i = matching(i) + 1; if (value(i) === ':') i = pattern(i + 1) }
        else if (kind(i) === 'name' || kind(i) === 'string' || kind(i) === 'number') {
          const key = value(i), keyKind = kind(i); i++
          if (value(i) === ':') i = pattern(i + 1)
          else if (keyKind === 'name') bound.add(key)
        } else i++
        if (value(i) === '=') i = skipExpr(i + 1, [',', close])
      }
      return i + 1
    }
    return i + 1
  }
  const params = open => { let i = open + 1; while (i < tokens.length && value(i) !== ')') { if (value(i) === ',') { i++; continue } i = pattern(i); if (value(i) === '=') i = skipExpr(i + 1, [',', ')']) } }
  const declarators = start => { let i = start; while (i < tokens.length) { i = pattern(i); if (value(i) === '=') i = skipExpr(i + 1, [',', ';']); if (value(i) === ',') { i++; continue } break } }
  const importBindings = start => {
    let i = start
    if (value(i) === '(' || value(i) === '.') return
    if (kind(i) === 'name') { bound.add(value(i)); i++; if (value(i) === ',') i++ }
    if (value(i) === '*') { if (value(i + 1) === 'as' && kind(i + 2) === 'name') bound.add(value(i + 2)) }
    else if (value(i) === '{') {
      i++
      while (i < tokens.length && value(i) !== '}') {
        if (value(i) === ',') { i++; continue }
        if (kind(i) === 'name' || kind(i) === 'string') {
          const key = value(i), keyKind = kind(i); i++
          if (value(i) === 'as') { if (kind(i + 1) === 'name') bound.add(value(i + 1)); i += 2 }
          else if (keyKind === 'name') bound.add(key)
        } else i++
      }
    }
  }
  const control = new Set(['if', 'while', 'for', 'switch', 'with', 'catch', 'function', 'return', 'typeof', 'new', 'delete', 'void', 'in', 'of', 'instanceof', 'yield', 'await', 'else', 'do', 'case', 'throw'])
  const methodPrev = i => ['{', ',', ';', '}', '*', '#', 'static', 'get', 'set', 'async'].includes(value(i - 1))
  const assignPrev = new Set([undefined, '(', ';', '{', '}', ',', '=', '=>', ':', '?', 'return', 'yield', 'await', '&&', '||', '??', '!', 'typeof', 'void', 'delete', 'in', 'of', 'instanceof'])
  for (let i = 0; i < tokens.length; i++) {
    const v = value(i)
    if (kind(i) === 'name') {
      if (v === 'const' || v === 'let' || v === 'var') declarators(i + 1)
      else if (v === 'function') {
        let j = i + 1
        if (value(j) === '*') j++
        if (kind(j) === 'name') { bound.add(value(j)); j++ }
        if (value(j) === '(') params(j)
      } else if (v === 'class') { if (kind(i + 1) === 'name' && value(i + 1) !== 'extends') bound.add(value(i + 1)) }
      else if (v === 'catch') { if (value(i + 1) === '(') pattern(i + 2) }
      else if (v === 'import') importBindings(i + 1)
      else if (value(i + 1) === '=>') bound.add(v)
      else if (value(i + 1) === '(' && !control.has(v) && methodPrev(i) && value(matching(i + 1) + 1) === '{') params(i + 1)
    } else if (v === '(') { if (value(matching(i) + 1) === '=>') params(i) }
    else if (v === '{' || v === '[') {
      const next = value(matching(i) + 1)
      if ((next === '=' && assignPrev.has(value(i - 1))) || ((next === 'of' || next === 'in') && value(i - 1) === '(')) pattern(i)
    } else if ((kind(i) === 'string' || kind(i) === 'number') && value(i + 1) === '(' && methodPrev(i) && value(matching(i + 1) + 1) === '{') params(i + 1)
  }
  return bound
}
function importViolations(source) {
  const maskedLines = maskJs(source).split('\n'), sourceLines = source.split('\n')
  const skeleton = line => line.replace(/'[^']*'/, m => "'" + ' '.repeat(m.length - 2) + "'")
  const isExact = (line, idx) => EXACT_IMPORTS.some(exact => skeleton(exact) === line && sourceLines[idx] === exact)
  const violations = EXACT_IMPORTS.filter(exact => !maskedLines.some((line, idx) => skeleton(exact) === line && sourceLines[idx] === exact)).map(exact => 'missing exact import: ' + exact)
  const kept = maskedLines.map((line, idx) => isExact(line, idx) ? '' : line).join('\n')
  const decoded = kept.replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g, (m, braced, plain) => {
    const cp = parseInt(braced ?? plain, 16), ch = cp > 0x10ffff ? ' ' : String.fromCodePoint(cp)
    return /[\w$]/.test(ch) || ch.charCodeAt(0) >= 128 ? ch : ' '
  })
  const bound = boundNames(tokenizeJs(decoded))
  for (const name of BANNED_NAMES) if (bound.has(name)) violations.push('local redefinition: ' + name)
  return violations
}
test('#2105 token 前提：kit.css 的間距變數值與畫面規範第五節一致，且全樹只有這一處定義', () => {
  const kit = read('ui/themes/base/kit.css')
  const defs = spDefinitions(kit)
  for (const [tokenName, value] of Object.entries(TOKENS)) {
    assert.deepEqual(defs.filter(d => d.token === tokenName).map(d => d.value), [value], `${tokenName} 應在 kit.css 恰定義一次且為 ${value}`)
  }
  const cssFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css') && f !== 'themes/base/kit.css')
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 支其他 CSS，守門可能是空的`)
  for (const f of cssFiles) {
    assert.deepEqual(spDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --sp-1～--sp-5`)
  }
  assert.equal(spDefinitions(':root{--sp-2:8px;--sp-2:9px}').length, 2)
  assert.deepEqual(spDefinitions('/* --sp-2:9px */ .a{padding:var(--sp-2)}'), [])
  assert.deepEqual(spDefinitions('@property --sp-2{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('@property --sp-2{syntax:"<length>";inherits:false;initial-value:8px;initial-value:9px}'), [{ token: '--sp-2', value: '8px' }, { token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('/* @property --sp-2{initial-value:9px} */ .a{padding:var(--sp-2)}'), [])
  assert.deepEqual(spDefinitions('.a{content:"/*"} :root{--sp-2:9px} .b{content:"*/"}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions(".a{content:'/*'} @property --sp-2{initial-value:9px} .b{content:'*/'}"), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('/* " */ :root{--sp-2:9px} /* \' */'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('.a{content:";--sp-2:9px"}'), [])
  assert.deepEqual(spDefinitions('.a{background:url(/*)} :root{--sp-2:9px} .b{background:url(*/)}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions(':root{--sp\\-2:9px}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('@property --sp\\-2{initial\\-value:9px}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('@property/**/--sp-2{initial-value:9px}'), [{ token: '--sp-2', value: '9px' }])
})

test('#2105 about-panel 間距：等於 token 值的寫死 px 歸零，token 用處不少於 7，剩餘寫死 px 不多於 0', () => {
  const found = scan(read('ui/parts/about-panel.css'))
  assert.ok(found.decls.length >= 8, `只掃到 ${found.decls.length} 條間距宣告，守門可能是空的`)
  assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.ok(found.tokenUses >= 7, `間距 token 只剩 ${found.tokenUses} 處，少於這片遷移的 7 處`)
  assert.ok(found.px.length <= 0, `間距寫死 px 剩 ${found.px.length} 處，高於遷移後的 0 處（遷移前 7 處）`)
})

test('#2105 間距掃描規則：只看 padding／margin／gap／grid-gap／scroll 間距，只有真 var(--sp-1)～var(--sp-5) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，屬性與 px 大小寫、小數與科學記號寫法正規化後比對，自訂變數間接寫死追定義、假 var 不豁免', () => {
  assert.deepEqual(scan('.a{padding:8px 10px;margin-top:4px;gap:6px}').exact.map(d => d.px), ['8px', '4px'])
  assert.deepEqual(scan('.a{padding:12PX;margin:4.0px;gap:16.00Px;row-gap:24.000pX}').exact.map(d => d.px), ['12PX', '4.0px', '16.00Px', '24.000pX'])
  assert.deepEqual(scan('.a{padding:12.5px;margin:4.5PX;gap:8.1px}').exact, [])
  assert.deepEqual(scan('.a{padding:12e0px;margin:1.2e1px;gap:.12e2px;row-gap:1200e-2px}').exact.map(d => d.px), ['12e0px', '1.2e1px', '.12e2px', '1200e-2px'])
  assert.deepEqual(scan('.a{padding:12E+0PX;margin:.4e1px;gap:400e-2px;row-gap:0.16e2px}').exact.map(d => d.px), ['12E+0PX', '.4e1px', '400e-2px', '0.16e2px'])
  assert.deepEqual(scan('.a{padding:var(--x,12e0px);margin:calc(12e0px);gap:var(--sp-3,12e0px)}').exact.map(d => d.px), ['12e0px', '12e0px'])
  assert.deepEqual(scan('.a{padding:12.5e0px;margin:125e-1px;gap:.125e2px}').exact, [])
  assert.deepEqual(scan('.a{padding:12.5e0px;margin:125e-1px;gap:.125e2px}').px.map(d => d.px), ['12.5e0px', '125e-1px', '.125e2px'])
  assert.deepEqual(scan('.a{PADDING:12px;Margin-Top:4PX}').exact.map(d => d.px), ['12px', '4PX'])
  assert.deepEqual(scan('.a{padding:var(--sp-2,8px) var(--sp-3);border:8px solid red;font-size:12px;width:16px}').exact, [])
  assert.deepEqual(scan('.a{padding:VAR( --sp-3 , 12px )}').exact, [])
  assert.deepEqual(scan('.a{padding:var(--sp-2,calc(8px + 4px))}').exact, [])
  assert.deepEqual(scan('.a{padding:var(--x,12px)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{padding:var(--x,4.0PX)}').exact.map(d => d.px), ['4.0PX'])
  assert.deepEqual(scan('.a{padding:var(--sp-6,12px);margin:var(--sp-22,8px);gap:var(--brand-gap,16px)}').exact.map(d => d.px), ['12px', '8px', '16px'])
  assert.deepEqual(scan('.a{padding:var(--x,calc(8px))}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:var(--x,var(--sp-2,8px))}').exact, [])
  assert.deepEqual(scan('.a{padding:calc(8px + env(safe-area-inset-top,0px)) 10px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:calc(env(safe-area-inset-top,0px) + var(--sp-5)) 20px}').exact, [])
  assert.equal(scan('.a{gap:var(--sp-2);margin:0 var(--sp-3)}').tokenUses, 2)
  assert.equal(scan('.a{gap:VAR(--sp-2,8px);margin:var(--x,12px)}').tokenUses, 1)
  assert.deepEqual(scan('/* .a{padding:8px} */ .b{gap:6px}').exact, [])
  assert.deepEqual(scan('.a{row-gap:8px;column-gap:12px;margin-inline-start:4px}').exact.map(d => d.px), ['8px', '12px', '4px'])
  assert.deepEqual(scan('.a{margin:-8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{grid-gap:8px;grid-row-gap:12px;grid-column-gap:4px;GRID-GAP:16PX}').exact.map(d => d.px), ['8px', '12px', '4px', '16PX'])
  assert.deepEqual(scan('.a{scroll-margin-top:8px;scroll-padding-bottom:12PX;SCROLL-PADDING:4px}').exact.map(d => d.px), ['8px', '12PX', '4px'])
  assert.deepEqual(scan('.a{--pad:12px;padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{--pad:var(--pad2);--pad2:1.6e1px;padding:var(--pad)}').exact.map(d => d.px), ['1.6e1px'])
  assert.deepEqual(scan('.a{--pad:6px}.b{--pad:8px;padding:var(--pad)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{--pad:var(--pad);padding:var(--pad,6px)}').exact, [])
  assert.deepEqual(scan('.a{--pad:var(--sp-3,12px);padding:var(--pad)}').exact, [])
  assert.deepEqual(scan('.a{--pad:8PX;padding:calc(VAR( --pad ) + 2px)}').exact.map(d => d.px), ['8PX'])
  assert.deepEqual(scan('.a{padding:xvar(--sp-2,12px);margin:my-var(--sp-3,8px)}').exact.map(d => d.px), ['12px', '8px'])
  assert.equal(scan('.a{padding:xvar(--sp-2);margin:my-var(--sp-3)}').tokenUses, 0)
  assert.deepEqual(spacingTokenClasses('.g{padding:var(--sp-6)} .h{padding:xvar(--sp-2)} .i{padding:var(--SP-3)} .j{padding:var(--sp-22)}'), [])
  assert.deepEqual(scan('.a{padding:évar(--sp-2,12px);margin:Évar(--sp-3,8px);gap:中var(--sp-1,4px)}').exact.map(d => d.px), ['12px', '8px', '4px'])
  assert.equal(scan('.a{padding:évar(--sp-2);margin:calc(var(--sp-3,12px))}').tokenUses, 1)
  assert.deepEqual(spacingTokenClasses('.k{padding:évar(--sp-2)} .l{gap:中var(--sp-3)} .m{margin:var(--sp-1)}'), ['m'])
  assert.deepEqual(scan('@property --pad{syntax:"<length>";inherits:false;initial-value:12px} .a{padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('@PROPERTY --pad{INITIAL-VALUE:1.2e1PX;syntax:"<length>";inherits:false} .a{padding:calc(var(--pad) + 2px)}').exact.map(d => d.px), ['1.2e1PX'])
  assert.deepEqual(scan('@property --pad{syntax:"<length>";inherits:false;initial-value:6px} @property --pad{syntax:"<length>";inherits:false;initial-value:8px} .a{padding:var(--pad)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('@property --pad{syntax:"<length>";inherits:false;initial-value:6px;INITIAL-VALUE:12px} .a{padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('@property --pad{syntax:"*";inherits:false} .a{padding:var(--pad,12px);margin:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('/* @property --pad{initial-value:12px} */ .a{padding:var(--pad)}').exact, [])
  assert.deepEqual(scan('.a{--pád:12px;padding:var(--pád)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('@property --pád{syntax:"<length>";inherits:false;initial-value:8px} .a{padding:var(--pád)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:e\u0301var(--sp-2,12px);margin:calc(évar(--sp-3,8px))}').exact.map(d => d.px), ['12px', '8px'])
  assert.deepEqual(scan('.a{gap:6px}@property --pad{syntax:"}";inherits:false;initial-value:12px} .b{padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(spacingTokenClasses('.A .B{padding:VAR(--sp-2)} .C{gap:var( --sp-1 )}'), ['a', 'b', 'c'])
  assert.deepEqual(
    spacingTokenClasses('.a .b{padding:var(--sp-2)} .c{gap:8px} .d,.e{margin:var(--sp-1)} @media (min-width:1px){.f{padding:var(--sp-3)}} /* .g{padding:var(--sp-4)} */'),
    ['a', 'b', 'd', 'e', 'f'],
  )
  assert.equal(usesClass('location.search', 'search'), false)
  assert.equal(usesClass('<div class="asn-about-ver">', 'asn-about-ver'), true)
  assert.equal(usesClass("querySelector('.asn-about-ver')", 'asn-about-ver'), true)
  assert.equal(usesClass('asn-about-ver-x x-asn-about-ver', 'asn-about-ver'), false)
  assert.deepEqual(scan('.a{PADDING:12px;Margin-Top:4PX;GRID-GAP:8px;grid-row-gap:16px}').exact.map(d => d.px), ['12px', '4PX', '8px', '16px'])
  assert.deepEqual(spacingTokenClasses('.a{padding:VAR( --sp-2 )} .b{padding:var(--sp-6)} .c{gap:var(--sp-22)}'), ['a'])
  assert.deepEqual(scan('.a{content:"/*";padding:8px} .b{content:"*/"}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan(".a{content:'/*';margin:4px} .b{content:'*/'}").exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{content:"\\"/*";padding:8px} .b{content:"*/"}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('/* " */ .a{padding:8px} /* \' */').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{content:"/*";--pad:12px} .b{content:"*/";padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{content:";--pad:12px";padding:var(--pad)}').exact, [])
  assert.deepEqual(scan('.a{content:";padding:8px"}').exact, [])
  assert.equal(scan('.a{padding:"var(--sp-2)"}').tokenUses, 0)
  assert.equal(scan('.a{padding:var(--sp-3) "var(--sp-2)";margin:var(--x,"var(--sp-1)")}').tokenUses, 1)
  assert.deepEqual(scan('.a{padding:"8px";margin:var(--x,"12px")}').px, [])
  assert.deepEqual(spacingTokenClasses('.a{content:"var(--sp-2)"} .b{padding:var(--sp-3)}'), ['b'])
  assert.deepEqual(spacingTokenClasses('.a{color:red;&:hover{padding:var(--sp-2)}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{&:hover{color:red}padding:var(--sp-2)}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{padding:var(--sp-2);&:hover{color:red}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{.b{padding:var(--sp-2)}}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('.a{&:hover .b{margin:var(--sp-3)}}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('.a{@media (min-width:1px){padding:var(--sp-2)}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('@media (min-width:1px){.a{&:hover{padding:var(--sp-2)}}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{&:hover{content:"{";padding:var(--sp-2)}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{content:"{";padding:var(--sp-2)} .b{content:"}";margin:var(--sp-3)}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('.a[data-x="{"]{padding:var(--sp-2)} .b[data-x="}"]{margin:var(--sp-3)}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('.a[data-x="]{.b"]{padding:var(--sp-2)}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.é{padding:var(--sp-2)} .中{margin:var(--sp-3)} .aé中{padding:var(--sp-1)} .É{gap:var(--sp-4)}'), ['é', '中', 'aé中'])
  assert.equal(usesClass('<div class="é">', 'é'), true)
  assert.equal(usesClass('xé é中', 'é'), false)
  assert.deepEqual(scan('.a{content:"\\\\";padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(spacingTokenClasses('.a{.b{.c{padding:var(--sp-2)}}}'), ['a', 'b', 'c'])
  assert.deepEqual(spacingTokenClasses('.a{@supports (display:grid){padding:var(--sp-2)}} .b{@media (min-width:1px){color:red}margin:var(--sp-3)}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('@property --pad{initial-value:var(--sp-2)} .a{padding:var(--sp-3)}'), ['a'])
  assert.deepEqual(spacingTokenClasses('/* {.b{padding:var(--sp-2)}} */ .a{margin:var(--sp-3)}'), ['a'])
  assert.deepEqual(scan('.a{background:url(/*);padding:8px} .b{background:url(*/)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:URL(/*);padding:8px} .b{background:Url(*/)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url(/*);--pad:12px} .b{background:url(*/);padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.equal(scan('.a{padding:url(var(--sp-2))}').tokenUses, 0)
  assert.equal(scan('.a{padding:url(var(--sp-2,8px))}').tokenUses, 0)
  assert.deepEqual(scan('.a{padding:url(var(--sp-2,8px))}').exact, [])
  assert.equal(scan('.a{padding:xurl(var(--sp-2));margin:my-url(var(--sp-3))}').tokenUses, 2)
  assert.deepEqual(spacingTokenClasses('.a{padding:xurl(var(--sp-2))}'), ['a'])
  assert.deepEqual(scan('.a{background:url("/*");padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url( "/*" );padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url( /* );padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url(a\\)/*);padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:u\\72l(/*);padding:8px} .b{background:url(*/)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:\\75rl(/*);padding:8px} .b{background:url(*/)}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{padding:\\78 url(var(--sp-2))}').tokenUses, 1)
  assert.deepEqual(scan('.a{p\\61 dding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:v\\61r(--sp-2,8px)}').exact, [])
  assert.equal(scan('.a{padding:v\\61r(--sp-2,8px)}').tokenUses, 1)
  assert.deepEqual(scan('.a{padding:v\\61r(--x,12px)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{padding:var(--sp\\-2,8px)}').exact, [])
  assert.equal(scan('.a{padding:var(--sp\\-2,8px)}').tokenUses, 1)
  assert.deepEqual(spacingTokenClasses('.a{padding:var(--sp\\-2)}'), ['a'])
  assert.deepEqual(scan('.a{--p\\61 d:12px;padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{--pad:12px;padding:var(--p\\61 d)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(spacingTokenClasses('.asn\\-about\\-ver{padding:var(--sp-2)}'), ['asn-about-ver'])
  assert.deepEqual(scan('.a{padding:8\\70 x;margin:8p\\78}').exact.map(d => d.px), ['8px', '8px'])
  assert.deepEqual(scan('@\\70 roperty --pad{initial-value:12px} .a{padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{--p\\e1 d:12px;padding:var(--pád)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(spacingTokenClasses('.\\31 23{padding:var(--sp-2)}'), ['123'])
  assert.deepEqual(scan('.a{padding\\:8px}').px, [])
  assert.deepEqual(scan('.a{--x:1\\;padding:8px}').exact, [])
  assert.deepEqual(spacingTokenClasses('.a\\.b{padding:var(--sp-2)}'), ['a.b'])
  assert.deepEqual(spacingTokenClasses('.a\\{x{padding:var(--sp-2)}'), ['a{x'])
  for (const [css, html] of [['.a\\.b', 'a.b'], ['.a\\:b', 'a:b'], ['.a\\2e b', 'a.b']]) {
    const [cls] = spacingTokenClasses(`${css}{padding:var(--sp-2)}`)
    assert.equal(cls, html)
    assert.equal(usesClass(`<div class="${html}">`, cls), true)
    assert.equal(usesClass(`<div class="${html}-x">`, cls), false)
    assert.equal(usesClass(`<div class="x${html}">`, cls), false)
    assert.equal(usesClass(`<div class="${html}c">`, cls), false)
  }
  assert.equal(usesClass('<div class="a b">', spacingTokenClasses('.a\\.b{padding:var(--sp-2)}')[0]), false)
  assert.deepEqual(spacingTokenClasses('.a\uE02Eb{padding:var(--sp-2)}'), ['a\uE02Eb'])
  assert.deepEqual(spacingTokenClasses('.a\\e02e b{padding:var(--sp-2)}'), ['a\uE02Eb'])
  assert.equal(usesClass('<div class="a\uE02Eb">', spacingTokenClasses('.a\uE02Eb{padding:var(--sp-2)}')[0]), true)
  assert.equal(usesClass('<div class="a.b">', spacingTokenClasses('.a\uE02Eb{padding:var(--sp-2)}')[0]), false)
  assert.equal(usesClass('<div class="a.b">', spacingTokenClasses('.a\\e02e b{padding:var(--sp-2)}')[0]), false)
  assert.equal(usesClass('<div class="a\uE02Eb-x">', spacingTokenClasses('.a\uE02Eb{padding:var(--sp-2)}')[0]), false)
  assert.equal(usesClass('<div class="xa\uE02Eb">', spacingTokenClasses('.a\\e02e b{padding:var(--sp-2)}')[0]), false)
  assert.deepEqual(spacingTokenClasses('.a\\.b{padding:var(--sp-2)} .a\uE02Eb{margin:var(--sp-3)}'), ['a.b', 'a\uE02Eb'])
  assert.deepEqual(spacingTokenClasses('.a�b{padding:var(--sp-2)}'), ['a�b'])
  assert.deepEqual(spacingTokenClasses('.a\\fffd b{padding:var(--sp-2)}'), ['a�b'])
  assert.equal(usesClass('<div class="a�b">', spacingTokenClasses('.a�b{padding:var(--sp-2)}')[0]), true)
  assert.equal(usesClass('<div class="a.b">', spacingTokenClasses('.a\\fffd b{padding:var(--sp-2)}')[0]), false)
  assert.deepEqual(spacingTokenClasses('.a�\uE02Eb{padding:var(--sp-2)}'), ['a�\uE02Eb'])
  assert.deepEqual(spacingTokenClasses('.a\\.�b{padding:var(--sp-2)}'), ['a.�b'])
  assert.deepEqual(spacingTokenClasses('.a�\\.b{padding:var(--sp-2)}'), ['a�.b'])
  assert.deepEqual(scan('.a{background:\\/*;padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:\\2f *;padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url (/*);padding:8px} .b{background:url (*/)}').exact, [])
  assert.deepEqual(scan('.a{background:url(/*x*/"/*");padding:8px}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{padding:url(/*x*/var(--sp-2))}').tokenUses, 0)
  assert.equal(scan('.a{padding:var(--sp\\2d 2)}').tokenUses, 1)
  assert.deepEqual(scan('.a{p\\000061dding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:/\\*;padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('@property/**/--pad{initial-value:12px} .a{padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{padding:var/**/(--sp-2,8px)}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{padding:var/**/(--sp-2,8px)}').tokenUses, 0)
  assert.deepEqual(spacingTokenClasses('.a{padding:var/**/(--sp-2)}'), [])
  assert.deepEqual(scan('.a{--pad/**/:12px;padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{padding/**/:8px}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{padding:var(--sp-2/**/,8px)}').tokenUses, 1)
  assert.deepEqual(scan('.a{padding:var(--sp-2/**/,8px)}').exact, [])
  assert.deepEqual(spacingTokenClasses('.a[class~="b"]{padding:var(--sp-2)}'), ['a'])
})

test('#2105 載入 about-panel 的頁面都有載入定義 token 的 kit.css（toast 例外：它不載入這份、畫面也不用遷移的間距規則）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => read(`ui/pages/${f}`).includes('parts/about-panel.css'))
  assert.ok(loading.length >= 2, `只找到 ${loading.length} 個載入 about-panel.css 的頁面`)
  for (const f of loading) {
    if (f === 'toast/toast.html') continue
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--sp-…) 卻沒以 link href 載入 kit.css`)
  }
  const spClasses = spacingTokenClasses(read('ui/parts/about-panel.css'))
  assert.ok(spClasses.length >= 8, `只從 about-panel.css 導出 ${spClasses.length} 個用到 var(--sp-…) 的 class，守門可能是空的`)
  assert.ok(spClasses.includes('asn-about-ver'), '導出的 class 清單應含 asn-about-ver，導出規則可能壞了')
  const toastDir = path.join(root, 'ui/pages/toast')
  const toastFiles = fs.readdirSync(toastDir, { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => fs.statSync(path.join(toastDir, f)).isFile())
    .map(f => `ui/pages/toast/${f}`)
  assert.ok(toastFiles.includes('ui/pages/toast/toast.html') && toastFiles.length >= 2, `只找到 ${toastFiles.length} 個 toast 檔`)
  const violations = kitlessClassViolations(
    read('ui/pages/toast/toast.html'),
    toastFiles.map(file => ({ file, text: read(file) })),
    spClasses,
  )
  assert.deepEqual(violations, [], 'toast 還沒載入 kit.css，要先讓 toast 載入 kit.css 才能用遷移的間距規則')
})

test('#2105 toast kit.css 判定：註釋裡的假連結不算載入，子目錄用到 asn-about-ver 照樣抓，真 link 才跳過 class 掃描', () => {
  const files = [{ file: 'ui/pages/toast/sub/probe.js', text: '<div class="asn-about-ver">' }]
  const expected = ['ui/pages/toast/sub/probe.js 用到 asn-about-ver']
  assert.deepEqual(kitlessClassViolations('<!-- themes/base/kit.css -->', files, ['asn-about-ver']), expected)
  assert.deepEqual(kitlessClassViolations('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->', files, ['asn-about-ver']), expected)
  assert.equal(loadsKitCss('themes/base/kit.css'), false)
  assert.equal(loadsKitCss('<link data-href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css.evil">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss("<link href='../../themes/base/kit.css'>"), true)
  assert.equal(loadsKitCss('<LINK HREF=../../themes/base/kit.css>'), true)
  assert.equal(loadsKitCss('<link href=../../themes/base/kit.css/>'), false)
  assert.equal(loadsKitCss('<link href="../../themes/base/kit.css"/>'), true)
  assert.equal(loadsKitCss('<link href=../../themes/base/kit.css />'), true)
  assert.deepEqual(kitlessClassViolations('<link rel="stylesheet" href="../../themes/base/kit.css">', files, ['asn-about-ver']), [])
})

test('#2105 kit.css 載入判定與間距掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋／字串／模板字串也不算，TOKENS 凍結不可改值', () => {
  const text = read('test/ui/token-spacing-about-panel-2105.test.mjs')
  assert.doesNotMatch(text, /\.includes\(\s*['"]themes\/base\/kit\.css['"]\s*\)/, 'about-panel 守門不准用字串包含判定 kit.css 載入')
  assert.equal(Object.isFrozen(TOKENS), true, 'TOKENS 要凍結，不准改值繞過 token 前提')
  assert.deepEqual(TOKENS, { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' })
  assert.throws(() => { TOKENS['--sp-2'] = '9px' }, TypeError, '改 TOKENS 的值要丟錯')
  assert.equal(TOKENS['--sp-2'], '8px')
  const exactImports = SCANNER_IMPORT + '\n' + KIT_IMPORT
  assert.deepEqual(importViolations(text), [], 'about-panel 守門要完整匯入共用掃描器與 loadsKitCss 且不准本地遮蔽')
  assert.deepEqual(importViolations(exactImports), [], '正常完整匯入行要通過')
  for (const exact of EXACT_IMPORTS) {
    const other = exact === SCANNER_IMPORT ? KIT_IMPORT : SCANNER_IMPORT
    for (const fake of ['// ' + exact, '/*\n' + exact + '\n*/', 'const s = `\n' + exact + '\n`', 'const s = "' + exact + '"']) {
      assert.notDeepEqual(importViolations(other + '\n' + fake), [], '假匯入不算完整匯入行：' + fake.slice(0, 24))
    }
  }
  assert.deepEqual(importViolations(exactImports + '\nconst s = "const scan = evil"\n/* const scan = evil */\nconst t = `const scan = evil`\nconst r = /const scan = evil/'), [], '註釋／字串／模板字串／正規式裡的文字不算重定義')
  assert.deepEqual(importViolations(exactImports + '\nconst {scan: renamed} = evil\nconst o = {scan}\nconst x = scan'), [], '改名解構與引用匯入名不算遮蔽')
  assert.notDeepEqual(importViolations(exactImports + '\nconst s = `${(() => { const scan = evil })()}`'), [], '模板字串插值裡的重定義要被抓到')
  assert.notDeepEqual(importViolations("import { TOKENS as _TOKENS, scan as _scan, spDefinitions as _spDefinitions, spacingTokenClasses as _spacingTokenClasses, usesClass as _usesClass } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'\n" + KIT_IMPORT + '\nconst scan = () => ({ decls: [], exact: [], px: [], tokenUses: 99 })'), [], '別名匯入加本地遮蔽要被抓到')
  const bypasses = [
    n => 'const ' + n + ' = evil', n => 'const {' + n + '} = evil', n => 'const {x: ' + n + '} = evil', n => 'const [' + n + '] = evil',
    n => 'const {a: [' + n + ']} = evil', n => 'const {' + n + ' = evil} = {}', n => 'for (const {' + n + '} of evil) {}', n => 'for (const [' + n + '] of evil) {}',
    n => 'for (const ' + n + ' of evil) {}', n => 'class ' + n + ' {}', n => 'const C = class ' + n + ' {}', n => 'function* ' + n + '() {}',
    n => 'function ' + n + '() {}', n => 'function f(' + n + ') {}', n => 'const g = (' + n + ') => ' + n, n => 'const g = ' + n + ' => ' + n,
    n => 'const g = ({' + n + '}) => ' + n, n => 'try {} catch (' + n + ') {}', n => 'try {} catch ({' + n + '}) {}', n => 'const x = 1, ' + n + ' = evil',
    n => 'const o = { m(' + n + ') {} }', n => 'const ' + n.replace('a', '\\u0061') + ' = evil', n => 'const \\u{' + n.codePointAt(0).toString(16) + '}' + n.slice(1) + ' = evil', n => 'import {x as ' + n + "} from './evil.mjs'",
  ]
  for (const name of ['scan', 'loadsKitCss']) {
    for (const make of bypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 繞法要被抓到：' + make(name))
    }
  }
})
