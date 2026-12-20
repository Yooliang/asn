import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'
import { sheetLive } from '../helpers/sheet-live-2105.mjs'
import { FS_ROOT_TOKENS, FS_TOKENS, fsDefinitions, scanFont } from '../helpers/token-font-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { TOKENS as SP_TOKENS, maskCommentsAndStrings, spDefinitions } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')

const SCANNER_IMPORT = "import { FS_ROOT_TOKENS, FS_TOKENS, fsDefinitions, scanFont } from '../helpers/token-font-scan-2105.mjs'"
const KIT_IMPORT = "import { loadsKitCss } from '../helpers/kit-css-load.mjs'"
const SHEET_IMPORT = "import { sheetLive } from '../helpers/sheet-live-2105.mjs'"
const GUARD_IMPORT = "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'"
const SPACING_IMPORT = "import { TOKENS as SP_TOKENS, maskCommentsAndStrings, spDefinitions } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'"
const EXACT_IMPORTS = Object.freeze([SCANNER_IMPORT, KIT_IMPORT, SHEET_IMPORT, GUARD_IMPORT, SPACING_IMPORT])
const BANNED_NAMES = Object.freeze(['FS_TOKENS', 'FS_ROOT_TOKENS', 'scanFont', 'fsDefinitions', 'loadsKitCss', 'sheetLive', 'linkTags', 'tagAttrs', 'resolveHref', 'decodeEntities', 'entityChar', 'NAMED_ENTITIES', 'RAW_TEXT', 'BREAKOUT', 'INTEGRATION', 'boundNames', 'lexJs', 'scan', 'declsOf', 'fontDecls', 'maskCommentsAndStrings', 'customProps', 'hardcodedPx', 'pxByProp', 'varSpans', 'plainPx', 'propertyInitialValues', 'cssTrim', 'SP_TOKENS', 'spDefinitions', 'TOKENS', 'EXACT', 'FS_NAME', 'TOKEN_NAME', 'FS_VAR'])
const importViolations = source => {
  const { masked, tokens } = lexJs(source)
  const maskedLines = masked.split(/\r\n|[\n\r\u2028\u2029]/), sourceLines = source.split(/\r\n|[\n\r\u2028\u2029]/)
  const skeleton = line => line.replace(/'[^']*'/, m => "'" + ' '.repeat(m.length - 2) + "'")
  const exactLines = new Set()
  maskedLines.forEach((line, idx) => { if (EXACT_IMPORTS.some(exact => skeleton(exact) === line && sourceLines[idx] === exact)) exactLines.add(idx) })
  const violations = EXACT_IMPORTS.filter(exact => !maskedLines.some((line, idx) => skeleton(exact) === line && sourceLines[idx] === exact)).map(exact => 'missing exact import: ' + exact)
  const bound = boundNames(tokens.filter(token => !exactLines.has(token.line)))
  for (const name of BANNED_NAMES) if (bound.has(name)) violations.push('local redefinition: ' + name)
  return violations
}
const kitScopeDefs = css => {
  const bare = maskCommentsAndStrings(css)
  const scopes = {}
  let depth = 0, start = 0, selector = ''
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === '{') { if (depth === 0) { selector = bare.slice(start, i).trim(); start = i + 1 } depth++ }
    else if (bare[i] === '}') { depth--; if (depth === 0) { scopes[selector] = (scopes[selector] ?? '') + bare.slice(start, i); start = i + 1 } }
  }
  const pick = (body, re) => Object.fromEntries([...(body ?? '').matchAll(re)].map(m => [m[1], m[2].trim()]))
  return { root: pick(scopes[':root'], /(?:^|;)[ \t\n\r\f]*(--fs-[1-4])[ \t\n\r\f]*:([^;}]+)/g), mBody: pick(scopes['.m-body'], /(?:^|;)[ \t\n\r\f]*(--fs-[1-4])[ \t\n\r\f]*:([^;}]+)/g), spRoot: pick(scopes[':root'], /(?:^|;)[ \t\n\r\f]*(--sp-[1-5])[ \t\n\r\f]*:([^;}]+)/g) }
}
const fontVarRefs = css => scanFont(css).font.flatMap(d => {
  const value = d.value.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc)
  return [...value.matchAll(/(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/g)].map(m => m[1])
})

const unescapeCss = css => css.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc)
const ASCII_ENTITIES = Object.freeze({ AMP: '&', amp: '&', 'AMP;': '&', 'amp;': '&', 'apos;': "'", 'ast;': '*', 'bsol;': '\\', 'colon;': ':', 'comma;': ',', 'commat;': '@', 'DiacriticalGrave;': '`', 'dollar;': '$', 'equals;': '=', 'excl;': '!', 'fjlig;': 'fj', 'grave;': '`', GT: '>', gt: '>', 'GT;': '>', 'gt;': '>', 'Hat;': '^', 'hyphen;': '-', 'lbrace;': '{', 'lbrack;': '[', 'lcub;': '{', 'lowbar;': '_', 'lpar;': '(', 'lsqb;': '[', LT: '<', lt: '<', 'LT;': '<', 'lt;': '<', 'midast;': '*', 'NewLine;': '\n', 'num;': '#', 'percnt;': '%', 'period;': '.', 'plus;': '+', 'quest;': '?', QUOT: '"', quot: '"', 'QUOT;': '"', 'quot;': '"', 'rbrace;': '}', 'rbrack;': ']', 'rcub;': '}', 'rpar;': ')', 'rsqb;': ']', 'semi;': ';', 'sol;': '/', 'Tab;': '\t', 'UnderBar;': '_', 'verbar;': '|', 'vert;': '|', 'VerticalLine;': '|' }); const decodeHtmlRefs = text => text.replace(new RegExp('&(?:#[xX]([0-9a-fA-F]+);?|#(\\d+);?|(' + Object.keys(ASCII_ENTITIES).sort((a, b) => b.length - a.length).join('|') + '))', 'g'), (_, hex, dec, named) => named ? ASCII_ENTITIES[named] : String.fromCodePoint(Math.min(parseInt(hex ?? dec, hex ? 16 : 10), 0x10ffff))).replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))

const fontValueOk = d => {
  const v = d.value.trim().replace(/\s+/g, ' ')
  if (/^(?:inherit|initial|unset|revert|revert-layer)$/i.test(v)) return true
  if (/^(?:13px|12\.5px|11\.5px|12px|1em|\.92em|9px|12px\/1\.4\ Consolas,monospace|700\ 11px\/1\ Consolas,monospace|10px|11px|15px|14px|1\.05em|\.95em|\.85em|18px|1\.2em)$/.test(v)) return true
  return /^[Vv][Aa][Rr]\([ \t]*--fs-[1-4][ \t]*(?:,[ \t]*(?:(?:11|12|14|16|18)px|[Vv][Aa][Rr]\([ \t]*--fs-[1-4][ \t]*(?:,[ \t]*(?:11|12|14|16|18)px[ \t]*)?\))[ \t]*)?\)$/.test(v)
}

test('#2105 token 前提：kit.css 的字級變數恰定義兩組（:root 與 .m-body）、間距變數恰定義在頂層 :root 一組、值與畫面規範第五節一致，全樹其他 CSS 不重定義（含無 initial-value 的 @property 註冊）', () => {
  const defs = fsDefinitions(read('ui/themes/base/kit.css'))
  for (const tokenName of Object.keys(FS_TOKENS)) {
    assert.deepEqual(defs.filter(d => d.token === tokenName).map(d => d.value), [FS_ROOT_TOKENS[tokenName], FS_TOKENS[tokenName]], `${tokenName} 應在 kit.css 恰定義兩次（:root ${FS_ROOT_TOKENS[tokenName]}、.m-body ${FS_TOKENS[tokenName]}）`)
  }
  assert.deepEqual(kitScopeDefs(read('ui/themes/base/kit.css')), { root: FS_ROOT_TOKENS, mBody: FS_TOKENS, spRoot: SP_TOKENS }, 'kit.css 字級變數要在頂層 :root 與 .m-body 各定義一組、間距變數要在頂層 :root 定義一組，搬錯選擇器或作用域對調不算')
  assert.deepEqual(kitScopeDefs('.never{--sp-1:4px;--sp-2:8px;--sp-3:12px;--sp-4:16px;--sp-5:24px}').spRoot, {}, '--sp-1～--sp-5 搬到 .never 不算定義在頂層 :root')
  assert.deepEqual(kitScopeDefs('.m-body{--sp-1:4px;--sp-2:8px;--sp-3:12px;--sp-4:16px;--sp-5:24px}').spRoot, {}, '--sp-1～--sp-5 只定義在 .m-body 不算頂層 :root 那組')
  assert.deepEqual(kitScopeDefs('@media print{:root{--sp-1:4px;--sp-2:8px;--sp-3:12px;--sp-4:16px;--sp-5:24px}}').spRoot, {}, '--sp-1～--sp-5 搬進 @media 裡的 :root 不算頂層 :root 那組')
  assert.notDeepEqual((({ root, mBody }) => ({ root, mBody }))(kitScopeDefs('.never{--fs-1:11px;--fs-2:12px;--fs-3:14px;--fs-4:16px}.also-never{--fs-1:12px;--fs-2:14px;--fs-3:16px;--fs-4:18px}')), { root: FS_ROOT_TOKENS, mBody: FS_TOKENS })
  assert.notDeepEqual((({ root, mBody }) => ({ root, mBody }))(kitScopeDefs('.m-body{--fs-1:11px;--fs-2:12px;--fs-3:14px;--fs-4:16px}:root{--fs-1:12px;--fs-2:14px;--fs-3:16px;--fs-4:18px}')), { root: FS_ROOT_TOKENS, mBody: FS_TOKENS })
  assert.notDeepEqual((({ root, mBody }) => ({ root, mBody }))(kitScopeDefs('@media print{:root{--fs-1:11px;--fs-2:12px;--fs-3:14px;--fs-4:16px}.m-body{--fs-1:12px;--fs-2:14px;--fs-3:16px;--fs-4:18px}}')), { root: FS_ROOT_TOKENS, mBody: FS_TOKENS })
  assert.notDeepEqual((({ root, mBody }) => ({ root, mBody }))(kitScopeDefs(':root{--fs-1:11px;--fs-2:12px;--fs-3:14px;--fs-4:16px}@property --fs-1{initial-value:12px}')), { root: FS_ROOT_TOKENS, mBody: FS_TOKENS })
  const cssFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css') && f !== 'themes/base/kit.css')
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 支其他 CSS，守門可能是空的`)
  for (const f of cssFiles) {
    assert.deepEqual(fsDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --fs-1～--fs-4`)
    assert.deepEqual(spDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --sp-1～--sp-5，間距 token 備援豁免靠這組定義`)
  }
  const spDefs = spDefinitions(read('ui/themes/base/kit.css'))
  for (const [tokenName, value] of Object.entries(SP_TOKENS)) {
    assert.deepEqual(spDefs.filter(d => d.token === tokenName).map(d => d.value), [value], `${tokenName} 應在 kit.css 恰定義一次且為 ${value}`)
  }
  assert.deepEqual(spDefinitions(':root{--sp-2:99px}').map(d => d.value), ['99px'])
  assert.deepEqual(spDefinitions('.a{content:"/*"} html:root{--sp-2:99px} .b{content:"*/"}').map(d => d.value), ['99px'])
  assert.deepEqual(fsDefinitions(':root{--fs-3:9px;--fs-3:10px}').map(d => d.value), ['9px', '10px'])
  assert.deepEqual(fsDefinitions('/* --fs-3:9px */ .a{font-size:var(--fs-3)}'), [])
  assert.deepEqual(fsDefinitions('@property --fs-3{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--fs-3', value: '9px' }])
  assert.deepEqual(fsDefinitions('/* @property --fs-3{initial-value:9px} */ .a{font-size:var(--fs-3)}'), [])
  assert.deepEqual(fsDefinitions('.a{content:";--fs-3:9px"}'), [])
  assert.deepEqual(fsDefinitions(':root{--fs\\-3:9px}'), [{ token: '--fs-3', value: '9px' }])
  assert.deepEqual(fsDefinitions('@property --fs\\-3{initial\\-value:9px}'), [{ token: '--fs-3', value: '9px' }])
  assert.deepEqual(fsDefinitions('@property --fs-3{syntax:"*";inherits:false}'), [{ token: '--fs-3', value: '' }], '無 initial-value 的 @property 註冊會掏空字級 token，算重定義')
  assert.deepEqual(fsDefinitions('@property --fs\\-3{syntax:"*";inherits:false}'), [{ token: '--fs-3', value: '' }], '跳脫寫法的無 initial-value @property 註冊也算重定義')
  assert.deepEqual(fsDefinitions('@propert\\79 --fs-3{syntax:"*";inherits:false}'), [{ token: '--fs-3', value: '' }], '@property 本身跳脫寫法的無 initial-value 註冊也算重定義')
  assert.deepEqual(fsDefinitions('@property --fs-3{syntax:"*";inherits:false;/* initial-value:9px */}'), [{ token: '--fs-3', value: '' }], 'initial-value 只寫在註釋裡不算有給')
  assert.deepEqual(fsDefinitions('@property --fs-3{syntax:"initial-value:9px";inherits:false}'), [{ token: '--fs-3', value: '' }], 'initial-value 只寫在字串裡不算有給')
  assert.deepEqual(fsDefinitions('@property --fs-33{syntax:"*";inherits:false}'), [], '--fs-33 是不同名字，不誤殺')
  assert.deepEqual(spDefinitions('@property --sp-2{syntax:"*";inherits:false}'), [{ token: '--sp-2', value: '' }], '無 initial-value 的 @property 註冊會掏空間距 token，算重定義')
  assert.deepEqual(spDefinitions('@property --sp\\-2{syntax:"*";inherits:false}'), [{ token: '--sp-2', value: '' }])
  assert.deepEqual(fsDefinitions('@property --fs-3é{syntax:"*";inherits:false}'), [], '非 ASCII 後綴是不同名字，不誤殺')
  assert.deepEqual(spDefinitions('@property --sp-2é{syntax:"*";inherits:false}'), [], '非 ASCII 後綴是不同名字，不誤殺')
  assert.deepEqual(fsDefinitions('/* @property --fs-3{syntax:"*";inherits:false} */ .a{font-size:var(--fs-3)}'), [])
  assert.deepEqual(fsDefinitions('.a{content:"@property --fs-3{syntax:*}"}'), [])
})

test('#2105 style-settings 字級：宣告數恰釘（字級 95 條、間距 349 條）、字級值恰為實測 95 值、寫死 px 恰 49 處、等值寫死恰 22 處、token 用處恰 34、間距寫死恰 136 處，新增寫死／間接引用都要更新守門', () => {
  const css = read('ui/parts/style-settings.css')
  const found = scanFont(css)
  assert.equal(found.decls.length, 444, `style-settings.css 字級／間距宣告應恰 444 條，掃到 ${found.decls.length} 條`)
  assert.equal(found.font.length, 95, `style-settings.css 應恰有 95 條 font-size／font 宣告，掃到 ${found.font.length} 條`)
  assert.equal(found.spacing.length, 349, `style-settings.css 應恰有 349 條間距宣告，掃到 ${found.spacing.length} 條`)
  assert.deepEqual(found.font.map(d => d.value), ["13px", "12.5px", "12.5px", "11.5px", "11.5px", "12.5px", "12.5px", "var(--fs-3)", "var(--fs-1)", "inherit", "var(--fs-1)", "12px", "var(--fs-4)", "var(--fs-3)", "inherit", "1em", ".92em", "var(--fs-2)", "var(--fs-2)", "var(--fs-2)", "9px", "12px/1.4 Consolas,monospace", "13px", "12px", "12px", "12px", "12px", "700 11px/1 Consolas,monospace", "10px", "11px", "12px", "13px", "12px", "15px", "12px", "12px", "13px", "var(--fs-3)", "15px", "13px", "var(--fs-2)", "12px", "10px", "12px", "inherit", "12px", "11px", "12px", "13px", "var(--fs-2)", "var(--fs-2)", "13px", "var(--fs-2)", "var(--fs-2)", "var(--fs-1)", "var(--fs-2)", "var(--fs-2)", "var(--fs-1)", "var(--fs-1)", "10px", "14px", "12px", "var(--fs-1)", "var(--fs-2)", "var(--fs-1)", "var(--fs-1)", "var(--fs-1)", "var(--fs-1)", "var(--fs-1)", "12px", "1.05em", ".95em", ".85em", ".95em", "12px", "var(--fs-3)", "18px", "14px", "13px", "18px", "11.5px", "11.5px", "13px", "12px", "inherit", "15px", "1.2em", "var(--fs-2)", "var(--fs-2)", "1em", "var(--fs-2)", "var(--fs-2)", "var(--fs-4)", "var(--fs-2)", "var(--fs-2)"], 'style-settings 字級值恰釘實測 95 值，改值或新增都要更新守門')
  assert.deepEqual(found.font.map(d => d.prop), ["font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font", "font-size", "font-size", "font-size", "font-size", "font-size", "font", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size", "font-size"], 'style-settings 字級屬性恰釘實測 95 條，改 text-size-adjust／廠商前綴會讓瀏覽器丟棄宣告')
  assert.deepEqual(found.px.map(d => d.px), ["13px", "12.5px", "12.5px", "11.5px", "11.5px", "12.5px", "12.5px", "12px", "9px", "12px", "13px", "12px", "12px", "12px", "12px", "11px", "10px", "11px", "12px", "13px", "12px", "15px", "12px", "12px", "13px", "15px", "13px", "12px", "10px", "12px", "12px", "11px", "12px", "13px", "13px", "10px", "14px", "12px", "12px", "12px", "18px", "14px", "13px", "18px", "11.5px", "11.5px", "13px", "12px", "15px"], '字級寫死 px 恰 49 處，新增寫死要改 var(--fs-1)～var(--fs-4)（畫面規範第五節）')
  assert.deepEqual(found.exact.map(d => d.px), ["12px", "12px", "12px", "12px", "12px", "12px", "12px", "12px", "12px", "12px", "12px", "12px", "12px", "12px", "14px", "12px", "12px", "12px", "18px", "14px", "18px", "12px"], '等於字級 token 值的寫死恰 22 處')
  assert.equal(found.tokenUses, 34, `字級 token 用處恰 34，掃到 ${found.tokenUses} 處`)
  assert.deepEqual(found.spacingPx.map(d => d.px), ["10px", "10px", "7px", "2px", "6px", "6px", "10px", "6px", "10px", "10px", "1px", "10px", "10px", "10px", "6px", "10px", "2px", "7px", "10px", "6px", "7px", "10px", "6px", "6px", "6px", "10px", "6px", "10px", "5px", "6px", "6px", "6px", "10px", "2px", "2px", "10px", "6px", "2px", "2px", "6px", "2px", "6px", "5px", "10px", "10px", "10px", "6px", "10px", "6px", "6px", "2px", "6px", "2px", "3px", "10px", "6px", "3px", "1px", "9px", "10px", "6px", "10px", "10px", "6px", "6px", "7px", "7px", "14px", "6px", "22px", "14px", "6px", "10px", "14px", "14px", "10px", "10px", "6px", "5px", "3px", "2px", "2px", "3px", "5px", "6px", "1px", "9px", "2px", "2px", "1px", "6px", "6px", "10px", "2px", "2.5px", "6px", "14px", "10px", "14px", "2px", "10px", "7px", "10px", "2px", "14px", "6px", "14px", "14px", "6px", "6px", "48px", "10px", "6px", "10px", "10px", "10px", "6px", "10px", "6px", "6px", "2px", "2px", "3px", "3px", "10px", "6px", "6px", "10px", "2px", "10px", "10px", "14px", "5px", "6px", "10px", "2px"], '間距寫死 px 恰 136 處')
  assert.deepEqual(found.spacing.map(d => d.prop), ["gap", "margin", "padding-bottom", "margin-top", "gap", "margin", "padding-bottom", "margin-top", "margin", "padding", "margin", "padding", "gap", "padding", "padding", "margin-left", "padding", "margin-left", "margin-left", "margin-left", "gap", "margin-left", "gap", "gap", "margin", "padding", "gap", "gap", "padding", "margin-left", "gap", "margin", "column-gap", "margin-left", "gap", "gap", "gap", "margin", "padding", "margin", "padding", "gap", "padding", "gap", "padding", "padding", "padding", "margin-right", "gap", "padding-bottom", "gap", "gap", "margin-top", "gap", "margin", "margin", "gap", "gap", "margin", "gap", "padding", "margin", "margin", "margin", "padding", "gap", "gap", "padding", "gap", "margin", "padding", "gap", "margin-top", "padding", "margin", "padding", "gap", "padding", "gap", "padding", "margin-left", "gap", "margin", "gap", "gap", "margin", "padding", "gap", "gap", "padding", "gap", "gap", "margin", "margin-top", "gap", "margin", "margin", "gap", "margin-top", "padding", "gap", "margin", "padding", "gap", "gap", "gap", "margin-left", "padding", "gap", "padding", "margin", "margin", "padding", "gap", "margin-bottom", "gap", "margin", "padding", "gap", "padding", "padding", "gap", "padding", "gap", "padding", "margin-left", "margin-left", "padding", "gap", "padding", "padding", "padding", "margin", "padding", "gap", "padding", "padding", "margin", "margin", "margin", "padding", "padding", "margin", "padding", "margin", "gap", "padding", "margin", "margin", "margin", "padding", "margin", "margin-left", "margin", "padding", "margin-left", "margin", "gap", "padding", "margin-bottom", "margin", "padding", "padding", "gap", "padding", "margin-left", "padding", "padding", "margin", "padding", "padding", "padding-left", "gap", "margin-bottom", "margin-top", "padding", "gap", "margin", "padding", "padding", "margin-bottom", "gap", "padding", "gap", "margin", "padding", "gap", "margin", "margin-bottom", "margin-right", "margin", "margin", "column-gap", "margin-bottom", "margin-top", "margin", "margin-left", "column-gap", "padding", "margin", "margin-top", "padding", "padding-top", "gap", "padding", "gap", "gap", "margin-top", "row-gap", "padding-left", "gap", "padding", "gap", "padding", "padding", "gap", "padding", "gap", "padding", "gap", "padding", "gap", "padding", "margin-top", "padding", "padding", "gap", "gap", "gap", "gap", "padding", "gap", "gap", "gap", "margin-left", "padding-left", "margin-left", "padding-left", "gap", "padding", "padding", "gap", "gap", "gap", "gap", "gap", "margin", "padding", "gap", "gap", "padding", "margin-bottom", "margin", "padding", "padding", "padding", "margin", "padding", "margin", "margin", "padding", "gap", "padding", "gap", "margin-top", "margin-top", "padding", "padding", "gap", "margin", "gap", "margin", "margin", "gap", "margin", "padding", "margin", "margin", "margin-top", "gap", "padding", "margin", "margin", "padding", "margin", "margin", "margin-top", "padding-top", "gap", "padding", "gap", "gap", "gap", "margin-left", "margin", "gap", "gap", "padding", "gap", "margin-left", "padding", "gap", "margin", "padding", "padding", "gap", "padding", "gap", "padding", "gap", "padding", "margin", "margin", "margin", "padding", "gap", "padding", "margin", "gap", "gap", "margin", "gap", "gap", "padding", "margin", "padding", "gap", "padding", "gap", "padding", "margin", "padding", "gap", "gap", "margin", "gap", "gap", "gap", "margin", "padding", "gap", "padding", "gap", "margin-left", "padding", "padding", "gap", "padding", "padding"], 'style-settings 間距屬性恰釘實測 349 條，新增或改屬性都要更新守門')
  assert.deepEqual(found.spacing.map(d => d.value), ["10px", "var(--sp-2) 0 0", "var(--sp-1)", "0", "var(--sp-2)", "var(--sp-2) 0 0", "var(--sp-1)", "0", "0", "0", "0", "0", "10px", "7px 2px", "0 var(--sp-2)", "auto", "0 var(--sp-2)", "auto", "auto", "0", "6px", "auto", "var(--sp-2)", "var(--sp-2)", "0", "0", "6px", "10px", "6px 10px", "auto", "var(--sp-3)", "0 0 var(--sp-2) auto", "10px", "auto", "var(--sp-1)", "var(--sp-2)", "var(--sp-2)", "0", "1px var(--sp-2)", "0", "0", "var(--sp-2)", "0 10px 0 0", "var(--sp-2)", "10px 0 10px var(--sp-3)", "0", "var(--sp-1) var(--sp-2)", "6px", "var(--sp-2)", "10px", "var(--sp-1)", "var(--sp-3)", "var(--sp-3)", "var(--sp-2) var(--sp-4)", "0", "0", "var(--sp-2)", "var(--sp-2)", "0", "var(--sp-2)", "var(--sp-3)", "0", "0", "0", "0", "var(--sp-1)", "var(--sp-2)", "var(--sp-1) 0", "var(--sp-2)", "0", "0", "var(--sp-2)", "var(--sp-3)", "2px 0", "var(--sp-2) 0 0", "0", "var(--sp-2)", "0 var(--sp-3) 0 0", "var(--sp-2)", "7px var(--sp-3)", "10px", "var(--sp-2)", "0", "var(--sp-2)", "var(--sp-2)", "0", "0", "6px", "var(--sp-2)", "7px 10px", "6px", "var(--sp-2)", "0 0 var(--sp-3)", "var(--sp-1)", "var(--sp-1)", "0 0 var(--sp-2)", "0 0 var(--sp-2)", "var(--sp-1)", "6px", "var(--sp-2)", "6px", "0", "0", "var(--sp-3)", "var(--sp-3)", "var(--sp-1)", "auto", "var(--sp-2) 10px", "6px", "var(--sp-2) 10px", "5px 0", "6px 0", "6px var(--sp-2)", "var(--sp-1)", "var(--sp-2)", "var(--sp-2)", "6px 0", "0", "10px", "var(--sp-1) 2px", "2px 10px", "6px", "2px 2px var(--sp-2)", "6px", "var(--sp-1) 2px var(--sp-2)", "auto", "6px", "0 5px", "var(--sp-2)", "var(--sp-2) var(--sp-3)", "10px var(--sp-3)", "0", "0 0 10px", "0", "var(--sp-2)", "var(--sp-1) 0", "var(--sp-2)", "0 0 10px", "0 0 var(--sp-2)", "0 0 var(--sp-1)", "var(--sp-2) var(--sp-3)", "var(--sp-1)", "0", "6px 10px", "6px var(--sp-2)", "6px", "var(--sp-3)", "0", "0", "0", "2px var(--sp-2)", "6px var(--sp-2)", "var(--sp-2)", "var(--sp-1) var(--sp-2)", "var(--sp-1) var(--sp-2)", "var(--sp-2)", "0", "var(--sp-2)", "var(--chat-gap) var(--chat-gap) 0", "var(--chat-gap)", "0 0 2px", "0 3px", "0", "var(--sp-1)", "var(--sp-2) 10px 6px", "auto", "3px var(--sp-2)", "1px 9px", "0", "var(--sp-1) 0", "var(--sp-2) var(--sp-3)", "10px", "6px", "var(--sp-2)", "var(--sp-3)", "var(--sp-4) var(--sp-3)", "10px", "0 0 10px", "0", "0", "6px", "6px", "var(--sp-2)", "var(--sp-3)", "0", "7px 7px 0 14px", "0", "0", "6px", "var(--sp-1)", "0", "0 0 22px", "var(--sp-2)", "var(--sp-2)", "var(--sp-1)", "0", "auto", "var(--sp-3)", "var(--sp-1) 0 var(--sp-1) 14px", "0 0 0 calc(var(--look-chars,4)*var(--fs-2) + var(--sp-1))", "var(--sp-1)", "6px 10px", "var(--sp-2)", "var(--sp-2)", "var(--sp-2) 0 0 calc(var(--sp-5)*4 + var(--sp-1) + 14px)", "var(--sp-1)", "var(--sp-1)", "var(--sp-1)", "var(--sp-1)", "14px", "10px", "10px", "6px", "0 5px", "0 var(--sp-1)", "3px", "var(--sp-1)", "2px", "2px 3px 0", "var(--sp-1)", "5px", "6px", "var(--sp-2)", "1px", "var(--sp-1) 9px", "var(--sp-2) 0", "2px", "var(--sp-3)", "2px", "var(--sp-2)", "1px var(--sp-2)", "6px", "var(--sp-2)", "var(--sp-2)", "var(--sp-4)", "var(--sp-3)", "0", "0", "var(--sp-2)", "var(--sp-2) var(--sp-3)", "0", "var(--sp-1)", "var(--sp-2)", "var(--sp-1)", "0 var(--sp-3)", "var(--sp-2)", "6px 0", "0", "var(--sp-1)", "var(--sp-2)", "var(--sp-2) 10px", "var(--sp-2)", "2px 0", "2.5px", "var(--sp-1)", "6px 14px", "var(--sp-3) 10px", "var(--sp-3) 14px", "0 0 var(--sp-2)", "0", "0", "2px 10px", "7px 0", "10px", "var(--sp-2)", "0", "2px 0", "var(--sp-2) 14px", "var(--sp-3)", "0 0 var(--sp-1)", "6px 14px", "0", "0", "var(--sp-2)", "0 0 var(--sp-3)", "var(--sp-3)", "0", "14px 0 6px", "var(--sp-1)", "var(--sp-2,8px)", "var(--sp-2) var(--sp-1) var(--sp-1)", "var(--sp-1) 0 0", "0", "var(--sp-1) 0", "0", "0", "6px", "48px", "10px", "6px 10px", "10px", "var(--sp-3)", "var(--sp-2)", "auto", "0", "10px", "6px", "var(--sp-3) var(--sp-2) 10px", "6px", "var(--sp-1)", "0 var(--sp-2)", "var(--sp-1)", "0", "0 var(--sp-2)", "6px var(--sp-2)", "2px", "var(--sp-3)", "var(--sp-3)", "var(--sp-1) 2px", "var(--sp-3)", "3px", "-3px", "0", "0", "10px var(--sp-3)", "6px", "0", "0", "6px", "10px", "0", "var(--sp-2)", "var(--sp-3)", "var(--sp-1) 2px", "0", "0", "var(--sp-1) var(--sp-2)", "var(--sp-2) 0", "var(--sp-1)", "var(--sp-2) 10px", "0", "10px", "var(--sp-2)", "var(--sp-3)", "0", "var(--sp-2)", "14px", "5px", "0", "0", "6px", "0 0 var(--sp-4) var(--sp-5)", "var(--sp-1)", "auto", "0", "0 10px", "var(--sp-2)", "0", "2px 0"], 'style-settings 間距值恰釘實測 349 值，改 rem／%／calc 放大或間接變數都要更新守門')
  assert.deepEqual([...maskCommentsAndStrings(css).matchAll(/(--[a-zA-Z0-9-]+)[ \t]*:([^;}]+)/g)].map(m => m[1] + ':' + m[2].trim()), ["--frame:var(--online)", "--frame:var(--online)", "--frame:var(--busy)", "--frame:var(--away)", "--frame:var(--offline)", "--frame:var(--away)"], '檔內自訂變數定義恰釘實測 6 處，新增間接字級變數要紅')
  assert.deepEqual(fontVarRefs(css), ["--fs-3", "--fs-1", "--fs-1", "--fs-4", "--fs-3", "--fs-2", "--fs-2", "--fs-2", "--fs-3", "--fs-2", "--fs-2", "--fs-2", "--fs-2", "--fs-2", "--fs-1", "--fs-2", "--fs-2", "--fs-1", "--fs-1", "--fs-1", "--fs-2", "--fs-1", "--fs-1", "--fs-1", "--fs-1", "--fs-1", "--fs-3", "--fs-2", "--fs-2", "--fs-2", "--fs-2", "--fs-4", "--fs-2", "--fs-2"], 'style-settings 字級宣告引用恰為實測 34 處，新增引用只准 var(--fs-1)～var(--fs-4) 並更新守門')
  assert.deepEqual(fontVarRefs('.a{font-size:var(--brand-size)}'), ['--brand-size'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--fs-5)}'), ['--fs-5'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--sp-5,99px)}'), ['--sp-5'])
  assert.deepEqual(fontVarRefs('.a{--x:var(--sp-5);font-size:var(--x)}'), ['--x'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--fs\\-3)}'), ['--fs-3'])
  assert.deepEqual(fontVarRefs('.a{font-size:xvar(--brand-size)}'), [])
  const bannedDecl = /@import\b|(?:^|[;{}])[ \t\n\r\f]*(?:zoom|all|size-adjust|font-size-adjust|font-stretch|font-variation-settings|word-spacing|border-spacing)[ \t\n\r\f]*:/i
  assert.doesNotMatch(unescapeCss(maskCommentsAndStrings(css)), bannedDecl, 'style-settings.css 不准 @import 外部樣式、zoom／all 重置／size-adjust／font-size-adjust 縮放文字，這些不在字級掃描白名單內')
  assert.doesNotMatch(unescapeCss(maskCommentsAndStrings(read('ui/themes/base/kit.css'))), /@import\b/i, 'kit.css 不准 @import 外部樣式掏空 token 前提')
  for (const bad of ['@import "data:text/css,:root%7B--fs-3:99px%7D";', ':root{zoom:2}', '.a{all:unset}', '@font-face{size-adjust:200%}', '.a{font-size-adjust:2}', '@\\69mport "x.css";', '.a{z\\6fom:2}', '.a{\\61ll:unset}', '.a{font-size-adjus\\74:2}', '.a{word-spacing:99px}', '.a{border-spacing:99px}', '.a{font-stretch:200%}', '.a{font-variation-settings:\"opsz\" 144}', '.a{font-stret\\63h:200%}']) assert.match(unescapeCss(maskCommentsAndStrings(bad)), bannedDecl, bad)
  assert.doesNotMatch(maskCommentsAndStrings('.a{content:"zoom:2;all:unset"}'), bannedDecl, '字串裡的文字不誤殺')
  assert.deepEqual([...unescapeCss(maskCommentsAndStrings(css)).matchAll(/line-height[ \t\n\r\f]*:([^;}]+)/gi)].map(m => m[1].trim()), ["18px", "18px", "1.3", "1.5", "12px", "15px", "18px", "1.6", "1.7", "1.3", "20px", "14px", "1", "1.3", "1.4", "10px", "1.4", "1.6", "1.5", "1.5", "1", "1.3", "18px", "20px", "1.6", "24px", "1.5", "1.6", "1"], 'line-height 恰釘實測 29 值，改值或新增都要更新守門')
  assert.deepEqual([...unescapeCss(maskCommentsAndStrings(css)).matchAll(/letter-spacing[ \t\n\r\f]*:([^;}]+)/gi)].map(m => m[1].trim()), [".02em", ".5px", ".04em"], 'letter-spacing 恰釘實測 3 值，新增要在同一張 PR 更新守門')
  assert.doesNotMatch(unescapeCss(maskCommentsAndStrings(css)), /(?:^|[;{}])[ \t\n\r\f]*text-indent[ \t\n\r\f]*:/i, 'style-settings.css 目前無 text-indent，新增要在同一張 PR 更新守門')
  assert.deepEqual([...unescapeCss(maskCommentsAndStrings(css)).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(?:-webkit-)?(?:transform|scale)[ \t\n\r\f]*:([^;}]+)/gi)].map(m => m[1].trim()), ["translateY(-50%)"], 'transform 恰釘實測 1 值，縮放文字的新增寫法要在同一張 PR 更新守門')
  assert.deepEqual(found.font.filter(d => !fontValueOk(d)), [], 'style-settings 字級宣告形狀只准實測值、var(--fs-1)～var(--fs-4)（備援只准 token 值或同白名單 var）或 inherit 等關鍵字，calc 放大與 rem／%／pt 等尺度外單位都算寫死')
  for (const bad of ['calc(var(--fs-3)*2)', '2rem', '150%', '12pt', '17px', '19px', 'large', 'attr(data-size)', 'var(--fs-3,calc(99px))', 'min(var(--fs-3),99px)', 'var(--brand-size)', 'var(--fs-3,99px)']) {
    assert.equal(fontValueOk({ prop: 'font-size', value: bad }), false, bad + ' 不在字級尺度內')
  }
  for (const good of ["13px", "12.5px", "11.5px", "var(--fs-2,12px)", "inherit"]) assert.equal(fontValueOk({ prop: 'font-size', value: good }), true, good)
})

test('#2105 字級掃描規則：大小寫、小數、科學記號與開頭小數正規化，只有真 var(--fs-1)～var(--fs-4)／var(--sp-1)～var(--sp-5) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，font 簡寫與間距宣告含 grid-gap／scroll 間距、廠商前綴間距別名與 text-size-adjust 的 px 一併擋，自訂變數間接寫死追定義、假 var 不豁免', () => {
  assert.deepEqual(scanFont('.a{font-size:16px}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{FONT-SIZE:16PX}').exact.map(d => d.px), ['16PX'])
  assert.deepEqual(scanFont('.a{font-size:16.0px}').exact.map(d => d.px), ['16.0px'])
  assert.deepEqual(scanFont('.a{font-size:16.5px}').exact, [])
  assert.deepEqual(scanFont('.a{font-size:var(--fs-3,16px)}').exact, [])
  assert.deepEqual(scanFont('.a{font-size:VAR( --fs-3 , 16px )}').exact, [])
  assert.deepEqual(scanFont('.a{font-size:var(--x,16px)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{font-size:var(--fs-5,16px)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{font-size:var(--fs-33,16px)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{font-size:calc(16px)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('/* .a{font-size:16px} */ .b{font-size:var(--fs-3)}').exact, [])
  assert.equal(scanFont('.a{font-size:VAR(--fs-3,16px)}').tokenUses, 1)
  assert.equal(scanFont('.a{font-size:calc(var(--fs-3))}').tokenUses, 1)
  assert.deepEqual(scanFont('.a{font-size:1.6e1px}').exact.map(d => d.px), ['1.6e1px'])
  assert.deepEqual(scanFont('.a{font-size:16e0px}').exact.map(d => d.px), ['16e0px'])
  assert.deepEqual(scanFont('.a{font-size:.16e2px}').exact.map(d => d.px), ['.16e2px'])
  assert.deepEqual(scanFont('.a{font-size:1.60e+1px}').exact.map(d => d.px), ['1.60e+1px'])
  assert.deepEqual(scanFont('.a{font-size:.5px}').px.map(d => d.px), ['.5px'])
  assert.deepEqual(scanFont('.a{font-size:.5px}').exact, [])
  assert.deepEqual(scanFont('.a{font:16px/1.5 sans-serif}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{FONT:italic bold 1.6e1px/1.5 sans-serif}').exact.map(d => d.px), ['1.6e1px'])
  assert.deepEqual(scanFont('.a{font:var(--fs-3,16px)/1.5 sans-serif}').px, [])
  assert.deepEqual(scanFont('.a{font-family:sans-serif;font-weight:700}').decls, [])
  assert.deepEqual(
    scanFont('.a{grid-gap:8px;grid-row-gap:4px;grid-column-gap:12px;gap:16px}').decls.map(d => d.prop),
    ['grid-gap', 'grid-row-gap', 'grid-column-gap', 'gap'],
  )
  assert.deepEqual(scanFont('.a{grid-gap:8px}').spacingPx.map(d => d.px), ['8px'])
  assert.deepEqual(scanFont('.a{margin:8px}').spacingPx.map(d => d.px), ['8px'])
  assert.deepEqual(scanFont('.a{margin-top:.5e1px;padding:var(--sp-2,8px)}').spacingPx.map(d => d.px), ['.5e1px'])
  assert.deepEqual(scanFont('.a{margin:0;gap:var(--sp-2)}').spacingPx, [])
  assert.deepEqual(scanFont('.a{scroll-padding-top:16px;scroll-margin:8PX;SCROLL-PADDING:4px}').spacingPx.map(d => d.px), ['16px', '8PX', '4px'])
  assert.deepEqual(scanFont('.a{--x:16px;font-size:var(--x)}').exact.map(d => [d.px, d.via]), [['16px', '--x']])
  assert.deepEqual(scanFont('.a{--x:var(--y);--y:1.6e1px;font-size:var(--x)}').exact.map(d => d.px), ['1.6e1px'])
  assert.deepEqual(scanFont('.a{--x:6px}.b{--x:16px;font-size:var(--x)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{--x:var(--x);font-size:var(--x,6px)}').exact, [])
  assert.deepEqual(scanFont('.a{--x:var(--fs-3,16px);font-size:var(--x)}').exact, [])
  assert.deepEqual(scanFont('.a{--x:16PX;font-size:calc(VAR( --x ) + 2px)}').exact.map(d => d.px), ['16PX'])
  assert.deepEqual(scanFont('@property --x{syntax:"<length>";inherits:false;initial-value:16px} .a{font-size:var(--x)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('/* @property --x{initial-value:16px} */ .a{font-size:var(--x)}').exact, [])
  assert.deepEqual(scanFont('.a{--pád:16px;font-size:var(--pád)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{margin:var(--pad)} .b{--pad:8px}').spacingPx.map(d => [d.px, d.via]), [['8px', '--pad']])
  assert.deepEqual(scanFont('.a{font-size:xvar(--fs-3,16px);font:italic my-var(--fs-3,16px) sans-serif}').exact.map(d => d.px), ['16px', '16px'])
  assert.deepEqual(scanFont('.a{font-size:.var(--fs-3,16px)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{font-size:évar(--fs-3,16px)}').exact.map(d => d.px), ['16px'])
  assert.equal(scanFont('.a{font-size:xvar(--fs-3)}').tokenUses, 0)
  assert.equal(scanFont('.a{font-size:évar(--fs-3)}').tokenUses, 0)
  assert.deepEqual(scanFont('.a{content:";font-size:16px";font-size:var(--fs-3)}').exact, [])
  assert.deepEqual(scanFont('.a{font-size:"16px"}').px, [])
  assert.equal(scanFont('.a{font-size:"var(--fs-3)"}').tokenUses, 0)
  assert.deepEqual(scanFont('.a{content:"/*";font-size:16px} .b{content:"*/"}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{f\\6f nt-size:16px}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{font-size:v\\61r(--fs-3,16px)}').exact, [])
  assert.equal(scanFont('.a{font-size:v\\61r(--fs-3,16px)}').tokenUses, 1)
  assert.deepEqual(scanFont('.a{font-size:var(--fs\\-3,16px)}').exact, [])
  assert.deepEqual(scanFont('.a{font-size:url(var(--fs-3,16px))}').exact, [])
  assert.equal(scanFont('.a{font-size:url(var(--fs-3))}').tokenUses, 0)
  assert.deepEqual(scanFont('\uFEFF.a{font-size:16px}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('<!--.a{font-size:16px}-->').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{&:hover{font-size:16px}}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{font-size:var(--x,var(--fs-3,16px))}').exact, [])
  assert.deepEqual(scanFont('.a{-webkit-padding-start:99px}').spacingPx.map(d => d.px), ['99px'], '廠商前綴間距別名也要掃')
  assert.deepEqual(scanFont('.a{-moz-padding-start:99px;-webkit-margin-before:88px;-webkit-margin-after:77px;-ms-margin-start:66px}').spacingPx.map(d => d.px), ['99px', '88px', '77px', '66px'])
  assert.equal(scanFont('.a{-webkit-padding-start:99px}').decls.length, 1)
  assert.deepEqual(scanFont('.a{-webkit-padding-start:var(--sp-2,99px)}').spacingPx, [], '廠商前綴間距用真 var(--sp-1)～var(--sp-5) 備援一樣免計')
  assert.deepEqual(scanFont('.a{-webkit-padding-st\\61rt:99px}').spacingPx.map(d => d.px), ['99px'], '跳脫寫法的廠商前綴間距別名也要掃')
  assert.deepEqual(scanFont('.a{--webkit-padding-start:99px}').decls, [], '自訂變數不是間距宣告，不誤殺')
  assert.deepEqual(scanFont('.a{-webkit-text-size-adjust:200%}').font.map(d => d.prop), ['-webkit-text-size-adjust'], 'text-size-adjust 會縮放文字，算字級面宣告')
  assert.deepEqual(scanFont('.a{text-size-adjust:100%;-moz-text-size-adjust:none;-ms-text-size-adjust:auto}').font.length, 3)
  assert.deepEqual(scanFont('.a{-webkit-font-smoothing:antialiased}').decls, [], 'font-smoothing 不是字級宣告，不誤殺')
})

test('#2105 載入 style-settings 的頁面都有以啟用中的 link 載入定義 token 的 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => sheetLive(`pages/${f}`, read(`ui/pages/${f}`), 'parts/style-settings.css')).sort()
  assert.deepEqual(loading, ['askpass/askpass.html', 'chat/chat.html', 'list/list.html', 'login/login.html', 'onboard/onboard.html', 'panel/panel.html', 'setup-progress/setup-progress.html', 'toast/toast.html'], '載入 style-settings.css 的頁面清單變了，新增頁面要確認有載入 kit.css 並更新這支守門')
  const referencing = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => /\.html$/i.test(f) && /style-settings\.css/i.test(unescapeCss(decodeHtmlRefs(read(`ui/${f}`).replace(/<!--[\s\S]*?-->/g, ''))))).sort()
  assert.deepEqual(referencing, ['pages/askpass/askpass.html', 'pages/chat/chat.html', 'pages/list/list.html', 'pages/login/login.html', 'pages/onboard/onboard.html', 'pages/panel/panel.html', 'pages/setup-progress/setup-progress.html', 'pages/toast/toast.html'], '引用 style-settings.css 的 HTML（含 @import／preload／pages 外）恰為載入八頁，新增引用要確認 kit.css 並更新守門')
  for (const bad of ['<div style="--fs&#45;3:99px"></div>', '<div style="--fs&bsol;2d 3:99px"></div>', '<div style="--fs&#x2d;3:99px"></div>', '<div style="--fs&hyphen;3:99px"></div>', '<div style="--fs-3&#58;99px"></div>', '<div style="--fs-3&colon;99px"></div>', '<div style="--sp&#45;2:99px"></div>']) assert.match(unescapeCss(decodeHtmlRefs(bad)), /--(?:fs|sp)-[1-5](?:\s|\/\*[\s\S]*?\*\/)*:/, bad)
  for (const bad of ['<style>@import "../../parts/style-settin\\67s.css";</style>', '<link rel="preload" href="../../parts/style-settin%67s.css">', '<link rel="stylesheet" href="../../parts/style-settin%67s.css">', '<link rel="stylesheet" href="../../parts/style-settings&#46;css">']) assert.match(unescapeCss(decodeHtmlRefs(bad)), /style-settings\.css/i, bad)
  for (const f of loading) {
    const html = read(`ui/pages/${f}`)
    assert.deepEqual(fsDefinitions([...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map(m => m[1]).join('\n')), [], `${f} 頁面 style 區塊不准重定義字級 token（含無 initial-value 的 @property）`)
    assert.deepEqual(spDefinitions([...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map(m => m[1]).join('\n')), [], `${f} 頁面 style 區塊不准重定義間距 token（含無 initial-value 的 @property）`)
    assert.doesNotMatch(unescapeCss(decodeHtmlRefs(html)), /--(?:fs|sp)-[1-5](?:\s|\/\*[\s\S]*?\*\/)*:/, `${f} 頁面內不准重定義字級／間距 token（inline style、跳脫與換行寫法都算）`)
    assert.doesNotMatch(decodeHtmlRefs(html), /content-security-policy/i, `${f} 有 CSP meta 時 kit.css 是否被擋要人工確認並更新守門`)
    assert.doesNotMatch(html, /<link\b(?:[^>"']|"[^"]*"|'[^']*')*\btitle\s*=/i, `${f} 的 stylesheet link 帶 title 會進 titled set、kit.css 可能不套用，要更新守門`)
  }
  for (const f of loading) {
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--fs-1)～var(--fs-4) 卻沒以 link href 載入 kit.css`)
    assert.ok(sheetLive(`pages/${f}`, read(`ui/pages/${f}`), 'themes/base/kit.css'), `${f} 的 kit.css 連結要是啟用中的 stylesheet（rel 含 stylesheet 且非 alternate、無 disabled、media 缺省或 all／screen、href 解析後恰為 themes/base/kit.css）`)
  }
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes/line/./line.css">', 'themes/line/line.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes&#47;line&#47;line.css">', 'themes/line/line.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<!-- <link rel="stylesheet" href="../../themes/line/line.css"> -->', 'themes/line/line.css'), false)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes/line/line.css.evil">', 'themes/line/line.css'), false)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes/line/line.css" href="../../themes/base/kit.css">', 'themes/base/kit.css'), false, '重複 href 瀏覽器只取第一個，後面藏的 kit.css 不算載入')
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" integrity="sha256-invalid" href="../../themes/base/kit.css">', 'themes/base/kit.css'), false, 'integrity 不符的 kit.css 瀏覽器封鎖套用，不算載入')
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" media="all and (max-width:1px)" href="../../themes/base/kit.css">', 'themes/base/kit.css'), false, '條件 media 的 kit.css 不算常時載入')
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" media="screen and (prefers-color-scheme:dark)" href="../../themes/base/kit.css">', 'themes/base/kit.css'), false, '條件 media 的 kit.css 不算常時載入')
  for (const fake of ['<link rel="stylesheet" media="not all" href="../../themes/base/kit.css">', '<link rel="alternate stylesheet" href="../../themes/base/kit.css">', '<link rel="preload" href="../../themes/base/kit.css">', '<link rel="stylesheet" disabled href="../../themes/base/kit.css">', '<link rel="stylesheet" href="../../evil/themes/base/kit.css">', '<link rel="stylesheet" type="text/plain" href="../../themes/base/kit.css">', '<script>const s = "<link rel=stylesheet href=../../themes/base/kit.css>"</script>', '<textarea><link rel="stylesheet" href="../../themes/base/kit.css"></textarea>', '<div title="<link rel=stylesheet href=../../themes/base/kit.css>"></div>', '<noscript><link rel="stylesheet" href="../../themes/base/kit.css"></noscript>', '<script><link rel="stylesheet" href="../../themes/base/kit.css">', '<script><link rel="stylesheet" href="../../themes/base/kit.css"></script/>', '<textarea><link rel="stylesheet" href="../../themes/base/kit.css">', '<plaintext><link rel="stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" href="themes/base/kit.css"><base href="../../">', '<base href=""><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<base href><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<base href=" "><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<script><base href="../../"></script><link rel="stylesheet" href="themes/base/kit.css">', '<plaintext/><link rel="stylesheet" href="../../themes/base/kit.css">', '<script/><link rel="stylesheet" href="../../themes/base/kit.css">', '<link-x rel="stylesheet" href="../../themes/base/kit.css">', '<base-x href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<template><template></template><link rel="stylesheet" href="../../themes/base/kit.css"></template>', '<svg><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<math><link rel="stylesheet" href="../../themes/base/kit.css"></math>', '<svg><svg></svg><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<svg><![CDATA[</svg>]]><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<svg><base href="../../"></svg><link rel="stylesheet" href="themes/base/kit.css">', '<math><base href="../../"></math><link rel="stylesheet" href="themes/base/kit.css">', '<template><base href="../../"></template><link rel="stylesheet" href="themes/base/kit.css">', '<?<link rel="stylesheet" href="../../themes/base/kit.css">>', '<![CDATA[<link rel="stylesheet" href="../../themes/base/kit.css">]]>', '<!x <link rel="stylesheet" href="../../themes/base/kit.css">>', '<script><!--<script></script><link rel="stylesheet" href="../../themes/base/kit.css">--></script>', '<link rel="stylesheet\u00A0" href="../../themes/base/kit.css">', '<link rel="\u00A0stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" type="text/css\u00A0" href="../../themes/base/kit.css">', '<link rel="stylesheet" media="screen\u00A0" href="../../themes/base/kit.css">', '<link rel="stylesheet" href="\u00A0../../themes/base/kit.css">', '<select><link rel="stylesheet" href="../../themes/base/kit.css"></select>', '<frameset><link rel="stylesheet" href="../../themes/base/kit.css"></frameset>', '<link rel="stylesheet" title=" href=../../themes/base/kit.css ">', '<svg foo=bar/><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<template/><link rel="stylesheet" href="../../themes/base/kit.css"></template>', '<template><?</template><link rel="stylesheet" href="../../themes/base/kit.css"></template>', '<svg><!--</svg>--><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<template><![CDATA[</template>]]><link rel="stylesheet" href="../../themes/base/kit.css"></template>', '<script><!--<script><script></script><link rel="stylesheet" href="../../themes/base/kit.css">--></script>', '<link rel="stylesheet\v" href="../../themes/base/kit.css">', '<link rel="stylesheet" href="../../themes&#38;#47;base/kit.css">', '<link rel="stylesheet" href="&#x110000;../../themes/base/kit.css">', '<link rel="stylesheet" href="&#0;../../themes/base/kit.css">', '<base href="\u00A0../../"><link rel="stylesheet" href="themes/base/kit.css">', '<link rel="stylesheet" =href="../../themes/base/kit.css">', '<link rel="preload" rel="stylesheet" href="../../themes/base/kit.css">', '<title><link rel="stylesheet" href="../../themes/base/kit.css"></title>', '<style><link rel="stylesheet" href="../../themes/base/kit.css"></style>', '<xmp><link rel="stylesheet" href="../../themes/base/kit.css"></xmp>', '<iframe><link rel="stylesheet" href="../../themes/base/kit.css"></iframe>', '<template><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><link rel="stylesheet" href="../../themes/base/kit.css">', '<select><link rel="stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet&#38;Tab;" href="../../themes/base/kit.css">', '<link rel="stylesheet&tab;" href="../../themes/base/kit.css">', '<!DOCTYPE html SYSTEM "><link rel=stylesheet href=../../themes/base/kit.css>">', '<svg><script><!--</script></svg>--><link rel="stylesheet" href="../../themes/base/kit.css"></script>', '<svg><style><![CDATA[</style></svg>]]><link rel="stylesheet" href="../../themes/base/kit.css"></style>', '<svg><template><script>"</template></svg>"</script><link rel="stylesheet" href="../../themes/base/kit.css">', '<math><annotation-xml><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>', '<svg><foreignObject><template><link rel="stylesheet" href="../../themes/base/kit.css"></template></foreignObject></svg>']) {
    assert.equal(sheetLive('pages/list/list.html', fake, 'themes/base/kit.css'), false, fake)
  }
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" type="text/css" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href=" ../../themes/line/line.css ">', 'themes/line/line.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="..\\..\\themes\\line\\line.css">', 'themes/line/line.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="%2e%2e/%2e%2e/themes/line/line.css">', 'themes/line/line.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="styleshee&#116;" href="../../themes/line/line.css">', 'themes/line/line.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<base href="../../"><link rel="stylesheet" href="themes/line/line.css">', 'themes/line/line.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<base href="https://evil.example/"><link rel="stylesheet" href="themes/base/kit.css">', 'themes/base/kit.css'), false)
  assert.equal(sheetLive('pages/list/list.html', '<script>1</script/><link rel="stylesheet" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true, '</script/> 是 raw text 的合適結束標籤，之後的真 link 要算載入')
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes/line/line.css"><plaintext>', 'themes/line/line.css'), true, 'plaintext 之前的真 link 要算載入')
  assert.equal(sheetLive('pages/list/list.html', '<base target="_blank"><base href="../../"><link rel="stylesheet" href="themes/line/line.css">', 'themes/line/line.css'), true, '沒 href 的 base 不算，要認第一個帶 href 的')
  for (const real of ['<script-x><link rel="stylesheet" href="../../themes/base/kit.css"></script-x>', '<plaintext-x></plaintext-x><link rel="stylesheet" href="../../themes/base/kit.css">', '<div title="<plaintext>"></div><link rel="stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" href="themes/base/kit.css"><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<template><template></template></template><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><link rel="stylesheet" href="evil.css"></svg><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg/><link rel="stylesheet" href="../../themes/base/kit.css">', '<math/><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><svg/></svg><link rel="stylesheet" href="../../themes/base/kit.css">', '<?php ?><link rel="stylesheet" href="../../themes/base/kit.css">', '<![CDATA[x]]><link rel="stylesheet" href="../../themes/base/kit.css">', '<script><!--<script></script>--></script><link rel="stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet\t" media=" screen " type=" text/css " href="../../themes/base/kit.css">', '<select></select><link rel="stylesheet" href="../../themes/base/kit.css">', '<!--><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><![CDATA[x]]></svg><link rel="stylesheet" href="../../themes/base/kit.css">', '<template/><link rel="stylesheet" href="evil.css"></template><link rel="stylesheet" href="../../themes/base/kit.css">', '<template><svg></template><link rel="stylesheet" href="../../themes/base/kit.css">', '<script><!--></script><link rel="stylesheet" href="../../themes/base/kit.css">', '<script><script></script><link rel="stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet\f" href="../../themes/base/kit.css">', '<link/rel="stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" rel="preload" href="../../themes/base/kit.css">', '</template><link rel="stylesheet" href="../../themes/base/kit.css">', '<!-- x --!><link rel="stylesheet" href="../../themes/base/kit.css">', '</ x><link rel="stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" href="../../themes/base/kit.css" title=">">', '<link rel="stylesheet&Tab;" href="../../themes/base/kit.css">', '<link rel="stylesheet" href="../../themes/base/kit&Tab;.css">', '<svg><math></svg><link rel="stylesheet" href="../../themes/base/kit.css">', '<math><svg></math><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><p><link rel="stylesheet" href="../../themes/base/kit.css">', '<math><div><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><foreignObject><link rel="stylesheet" href="../../themes/base/kit.css"></foreignObject></svg>', '<math><mtext><link rel="stylesheet" href="../../themes/base/kit.css"></mtext></math>', '<math><annotation-xml encoding="text/html"><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>', '<link rel="stylesheet" media="screen,print" href="../../themes/base/kit.css">', '<link rel="stylesheet" media="only screen" href="../../themes/base/kit.css">', '<link rel="stylesheet" type="" media="" href="../../themes/base/kit.css">', '<!DOCTYPE html><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><script>var s="</svg>"</script><link rel="stylesheet" href="../../themes/base/kit.css">', '<script>1</script =">">'+'<link rel="stylesheet" href="../../themes/base/kit.css">']) assert.equal(sheetLive('pages/list/list.html', real, 'themes/base/kit.css'), true, real)
})

test('#2105 kit.css 載入判定：註釋裡的假連結、data-href、假檔名與純文字不算載入，真 link 才算', () => {
  assert.equal(loadsKitCss('<!-- themes/base/kit.css -->'), false)
  assert.equal(loadsKitCss('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->'), false)
  assert.equal(loadsKitCss('themes/base/kit.css'), false)
  assert.equal(loadsKitCss('<link data-href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css.evil">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss("<link rel='stylesheet' href='../../themes/base/kit.css'>"), true)
  assert.equal(loadsKitCss('<LINK REL=stylesheet HREF=../../themes/base/kit.css>'), true)
  assert.equal(loadsKitCss('<link rel=stylesheet href=../../themes/base/kit.css/>'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css"/>'), true)
  assert.equal(loadsKitCss('<link rel=stylesheet href=../../themes/base/kit.css />'), true)
})

test('#2105 kit.css 載入判定與字級掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋／字串／模板字串也不算，FS_TOKENS／FS_ROOT_TOKENS 凍結不可改值', () => {
  const text = read('test/ui/token-font-style-settings-2105.test.mjs')
  assert.doesNotMatch(text, /\.includes\(\s*['"]themes\/base\/kit\.css['"]\s*\)/, 'style-settings 字級守門不准用字串包含判定 kit.css 載入')
  assert.equal(Object.isFrozen(FS_TOKENS), true, 'FS_TOKENS 要凍結，不准改值繞過 token 前提')
  assert.equal(Object.isFrozen(FS_ROOT_TOKENS), true, 'FS_ROOT_TOKENS 要凍結，不准改值繞過 token 前提')
  assert.deepEqual(FS_TOKENS, { '--fs-1': '12px', '--fs-2': '14px', '--fs-3': '16px', '--fs-4': '18px' })
  assert.deepEqual(FS_ROOT_TOKENS, { '--fs-1': '11px', '--fs-2': '12px', '--fs-3': '14px', '--fs-4': '16px' })
  assert.equal(Object.isFrozen(SP_TOKENS), true, 'SP_TOKENS 要凍結，不准改值繞過間距 token 前提')
  assert.deepEqual(SP_TOKENS, { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' })
  assert.throws(() => { FS_TOKENS['--fs-3'] = '9px' }, TypeError, '改 FS_TOKENS 的值要丟錯')
  assert.equal(FS_TOKENS['--fs-3'], '16px')
  const exactImports = SCANNER_IMPORT + '\n' + KIT_IMPORT + '\n' + SHEET_IMPORT + '\n' + GUARD_IMPORT + '\n' + SPACING_IMPORT
  assert.deepEqual(importViolations(text), [], 'style-settings 字級守門要完整匯入共用掃描器、loadsKitCss 與 sheetLive 且不准本地遮蔽')
  assert.deepEqual(importViolations(exactImports), [], '正常完整匯入行要通過')
  for (const exact of EXACT_IMPORTS) {
    const others = EXACT_IMPORTS.filter(e => e !== exact).join('\n')
    for (const fake of ['// ' + exact, '/*\n' + exact + '\n*/', 'const s = `\n' + exact + '\n`', 'const s = "' + exact + '"', exact + ' ', exact + ';', ' ' + exact]) {
      assert.notDeepEqual(importViolations(others + '\n' + fake), [], '假匯入不算完整匯入行：' + fake.slice(0, 24))
    }
  }
  assert.deepEqual(importViolations('#!/usr/bin/env node\n' + exactImports), [], 'hashbang 後的完整匯入行要通過')
  assert.deepEqual(importViolations(exactImports + '\nconst s = "const scan = evil"\n/* const scan = evil */\nconst t = `const scan = evil`\nconst r = /const scan = evil/'), [], '註釋／字串／模板字串／正規式裡的文字不算重定義')
  assert.deepEqual(importViolations(exactImports + '\nconst {scan: renamed} = evil\nconst o = {scan}\nconst x = scan'), [], '改名解構與引用匯入名不算遮蔽')
  assert.notDeepEqual(importViolations(exactImports + '\nconst s = `${(() => { const scan = evil })()}`'), [], '模板字串插值裡的重定義要被抓到')
  assert.notDeepEqual(importViolations("import { FS_TOKENS as _FS_TOKENS, FS_ROOT_TOKENS as _FS_ROOT_TOKENS, fsDefinitions as _fsDefinitions, scanFont as _scanFont } from '../helpers/token-font-scan-2105.mjs'\n" + KIT_IMPORT + '\nconst scanFont = () => ({ decls: [], exact: [], px: [], tokenUses: 99 })'), [], '別名匯入加本地遮蔽要被抓到')
  const bypasses = [
    n => 'const ' + n + ' = evil', n => 'const {' + n + '} = evil', n => 'const {x: ' + n + '} = evil', n => 'const [' + n + '] = evil',
    n => 'const {a: [' + n + ']} = evil', n => 'const {' + n + ' = evil} = {}', n => 'for (const {' + n + '} of evil) {}', n => 'for (const [' + n + '] of evil) {}',
    n => 'for (const ' + n + ' of evil) {}', n => 'class ' + n + ' {}', n => 'const C = class ' + n + ' {}', n => 'function* ' + n + '() {}',
    n => 'function ' + n + '() {}', n => 'function f(' + n + ') {}', n => 'const g = (' + n + ') => ' + n, n => 'const g = ' + n + ' => ' + n,
    n => 'const g = ({' + n + '}) => ' + n, n => 'try {} catch (' + n + ') {}', n => 'try {} catch ({' + n + '}) {}', n => 'const x = 1, ' + n + ' = evil',
    n => 'const o = { m(' + n + ') {} }', n => 'const ' + n.replace('a', '\\u0061') + ' = evil', n => 'const \\u{' + n.codePointAt(0).toString(16) + '}' + n.slice(1) + ' = evil', n => 'import {x as ' + n + "} from './evil.mjs'", n => 'var ' + n + ' = evil', n => 'let ' + n + ' = evil', n => 'async function ' + n + '() {}',
  ]
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive']) {
    for (const make of bypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 繞法要被抓到：' + make(name))
    }
  }
  const regexBypasses = [
    n => '{} /"/.test(s); const ' + n + ' = evil', n => 'if (x) /"/.test(s); const ' + n + ' = evil',
    n => 'while (x) /"/.test(s); const ' + n + ' = evil', n => 'for (;;) /"/.test(s); const ' + n + ' = evil',
    n => 'for (const x of y) /"/.test(s); const ' + n + ' = evil', n => 'function f() {} /"/.test(s); const ' + n + ' = evil',
    n => 'class C {} /"/.test(s); const ' + n + ' = evil', n => 'switch (x) {} /"/.test(s); const ' + n + ' = evil',
    n => 'try {} catch (e) {} /"/.test(s); const ' + n + ' = evil', n => 'label: {} /"/.test(s); const ' + n + ' = evil',
    n => 'const q = f() / 2; const ' + n + ' = evil', n => 'const q = {} / 2; const ' + n + ' = evil',
    n => 'const q = (a + b) / c; const ' + n + ' = evil', n => 'let q; q = class {} / 2; const ' + n + ' = evil',
    n => 'let q; q = function () {} / 2; const ' + n + ' = evil',
  ]
  const computedBypasses = [
    n => "const o = {['m'](" + n + ') {} }', n => "class C { ['m'](" + n + ') {} }',
    n => "class C { static ['m'](" + n + ') {} }', n => "const o = { set ['m'](" + n + ') {} }',
    n => "class C { static set ['m'](" + n + ') {} }', n => "const o = { async ['m'](" + n + ') {} }',
    n => "const o = { *['m'](" + n + ') {} }', n => "class C { static async *['m'](" + n + ') {} }',
    n => "const o = { ['m']({" + n + '}) {} }', n => 'const o = { [foo](' + n + ') {} }',
    n => 'const o = { return(' + n + ') {} }', n => 'const o = { function(' + n + ') {} }',
  ]
  const usingBypasses = [
    n => 'using ' + n + ' = evil', n => 'await using ' + n + ' = evil',
    n => 'using other = evil, ' + n + ' = evil2', n => 'for (using ' + n + ' of evil) {}',
    n => '{ using ' + n + ' = evil; }', n => 'async function f() { await using ' + n + ' = evil; }',
  ]
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive']) {
    for (const make of [...regexBypasses, ...computedBypasses, ...usingBypasses]) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 繞法要被抓到：' + make(name))
    }
  }
  const moreBypasses = [
    n => 'if (x) {} else /"/.test(s); const ' + n + ' = evil', n => 'do /"/.test(s); while (x); const ' + n + ' = evil',
    n => 'label: /"/.test(s); const ' + n + ' = evil', n => 'switch (x) { case 1: /"/.test(s); const ' + n + ' = evil }',
    n => 'switch (x) { default: /"/.test(s); const ' + n + ' = evil }', n => 'export default /"/.test(s); const ' + n + ' = evil',
    n => "import './evil.mjs' /\"/.test(s); const " + n + ' = evil', n => "import {x} from './evil.mjs' /\"/.test(s); const " + n + ' = evil',
    n => 'const other = 1; export {other} /"/.test(s); const ' + n + ' = evil', n => 'let q /"/.test(s); const ' + n + ' = evil',
    n => 'var q /"/.test(s); const ' + n + ' = evil', n => 'let q = 1, r /"/.test(s); const ' + n + ' = evil',
    n => 'outer: for (;;) { break outer /"/.test(s); } const ' + n + ' = evil',
    n => 'outer: for (;;) { continue outer /"/.test(s); } const ' + n + ' = evil',
    n => 'debugger /"/.test(s); const ' + n + ' = evil', n => 'try {} finally {} /"/.test(s); const ' + n + ' = evil',
    n => 'class C { static {} } /"/.test(s); const ' + n + ' = evil', n => 'const f = () => /"/.test(s); const ' + n + ' = evil',
    n => 'const q = a / /"/.test(s); const ' + n + ' = evil', n => 'const q = a ? /"/.test(s) : b; const ' + n + ' = evil',
    n => '/[/"]/.test(s); const ' + n + ' = evil', n => '/a\\/"/.test(s); const ' + n + ' = evil',
    n => '{} /* " */ /"/.test(s); const ' + n + ' = evil', n => 'const/**/' + n + ' = evil',
    n => 'const s = "\\\\"; const ' + n + ' = evil', n => 'const o = { [`m`](' + n + ') {} }',
    n => 'class C { #m(' + n + ') {} }', n => 'class C { static async *#m(' + n + ') {} }',
    n => 'switch (x) { case 1: using ' + n + ' = evil }',
    n => 'async function f() { switch (x) { case 1: await using ' + n + ' = evil } }',
    n => 'export const ' + n + ' = evil', n => 'export default function ' + n + '() {}',
    n => 'export default class ' + n + ' {}', n => '({' + n + '} = evil)',
    n => '[' + n + '] = evil', n => 'for ([' + n + '] of evil) {}',
    n => 'async ' + n + ' => ' + n, n => 'function f(...' + n + ') {}',
    n => 'const C = class ' + n + ' {}', n => 'const f = async function ' + n + '() {}',
    n => "import x from './evil.mjs' with {type: 'json'} /\"/.test(s); const " + n + ' = evil',
    n => 'class C { static { const ' + n + ' = evil } }', n => 'const o = {[(' + n + ') => ' + n + ']: 1}',
    n => 'let q /*c*/ /"/.test(s); const ' + n + ' = evil', n => 'using /*c*/ ' + n + ' = evil',
  ]
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive']) {
    for (const make of moreBypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 繞法要被抓到：' + make(name))
    }
    for (const kw of ['if', 'while', 'for', 'switch', 'with', 'catch', 'return', 'function', 'class', 'const', 'import', 'using', 'static', 'get', 'set', 'async', 'constructor']) {
      assert.notDeepEqual(importViolations(exactImports + '\nconst o = { ' + kw + '(' + name + ') {} }'), [], kw + ' 方法參數遮蔽要被抓到')
      assert.notDeepEqual(importViolations(exactImports + '\nclass C { ' + kw + '(' + name + ') {} }'), [], kw + ' 類別方法參數遮蔽要被抓到')
    }
  }
  const asiBypasses = [
    n => 'try { class C extends /"/.test(s) {} } catch { const ' + n + ' = evil; const t = "x" }',
    n => 'class C { x = 1\n m(' + n + ') {} }', n => 'class C { x = "s"\n m(' + n + ') {} }',
    n => 'class C { x = [1]\n m(' + n + ') {} }', n => 'class C { x = y\n m(' + n + ') {} }',
    n => 'class C { x = (1)\n m(' + n + ') {} }', n => 'class C { x = `t`\n m(' + n + ') {} }',
    n => 'class C { x = /re/\n m(' + n + ') {} }', n => 'class C { x\n m(' + n + ') {} }',
    n => 'class C { static x = 1\n m(' + n + ') {} }', n => 'class C { #x = 1\n m(' + n + ') {} }',
    n => 'class C { static #x = 1\n m(' + n + ') {} }', n => 'class C { x = f()\n m(' + n + ') {} }',
    n => 'class C { x = 1\n static m(' + n + ') {} }', n => 'class C { x = 1\n set m(' + n + ') {} }',
    n => 'class C { x = 1\n async m(' + n + ') {} }', n => 'class C { x = 1\n async *m(' + n + ') {} }',
    n => 'class C { x = 1\n *m(' + n + ') {} }', n => 'class C { x = 1\n #m(' + n + ') {} }',
    n => "class C { x = 1\n ['m'](" + n + ') {} }', n => "class C { x = 1\n static ['m'](" + n + ') {} }',
    n => 'class C { x = 1\n static #m(' + n + ') {} }', n => 'const o = { [`${"m"}`](' + n + ') {} }',
    n => 'class C { [`m${x}`](' + n + ') {} }', n => 'const o = { [a[`x${y}`]](' + n + ') {} }',
    n => 'export default {' + n + '} = evil', n => 'export default [' + n + '] = evil',
    n => 'const s = `${{' + n + '} = evil}`', n => 'function* g() { yield* {' + n + '} = evil }',
    n => 'let q; q += {' + n + '} = evil', n => 'let q; q ||= [' + n + '] = evil',
    n => 'let q; q &&= {' + n + '} = evil', n => 'let q; q ??= [' + n + '] = evil',
    n => 'let q; q **= {' + n + '} = evil', n => 'let q; q >>>= [' + n + '] = evil',
    n => "class C { a() {} ['m'](" + n + ') {} }', n => 'class C { a() {} *m(' + n + ') {} }',
    n => "class C { static {} ['m'](" + n + ') {} }', n => 'class C { static {} *m(' + n + ') {} }',
    n => 'class C { a() {} [`m${x}`](' + n + ') {} }', n => "class C { a() {} static ['m'](" + n + ') {} }',
  ]
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive']) {
    for (const make of asiBypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 繞法要被抓到：' + make(name))
    }
  }
  for (const lt of ['\r', '\u2028', '\u2029']) {
    const ltBypasses = [
      n => 'class C { x = 1' + lt + ' m(' + n + ') {} }', n => 'class C { x = 1' + lt + ' static m(' + n + ') {} }',
      n => 'class C { x = 1' + lt + ' *m(' + n + ') {} }', n => "class C { x = 1" + lt + " ['m'](" + n + ') {} }',
      n => 'class C { x = 1' + lt + ' [`m${x}`](' + n + ') {} }', n => 'class C { x = 1' + lt + ' async *m(' + n + ') {} }',
      n => 'class C { x = 1 /*c' + lt + 'c*/ m(' + n + ') {} }', n => "class C { x = 1 /*c" + lt + "c*/ ['m'](" + n + ') {} }',
      n => 'class C { x = 1 //c' + lt + ' m(' + n + ') {} }', n => '// const ' + n + ' = evil' + lt + 'const ' + n + ' = evil',
      n => 'const ' + n + lt + '= evil', n => 'class C { x = 1 /*c' + lt + 'c*/ *m(' + n + ') {} }',
    ]
    for (const name of ['scanFont', 'loadsKitCss', 'sheetLive']) for (const make of ltBypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 換行字元繞法要被抓到：' + JSON.stringify(make(name)))
    }
    assert.deepEqual(importViolations(EXACT_IMPORTS.join(lt) + lt + 'const x = 1'), [], '換行字元分隔的完整匯入行要通過')
  }
  assert.deepEqual(importViolations(EXACT_IMPORTS.join('\r\n') + '\r\nconst x = 1'), [], 'CRLF 分隔的完整匯入行要通過')
  assert.notDeepEqual(importViolations(exactImports + '\nclass C { x = 1\r\n m(scanFont) {} }'), [], 'CRLF 後方法參數遮蔽要被抓到')
  for (const lt of ['\u2028', '\u2029']) for (const quote of ['"', "'"]) for (const exact of EXACT_IMPORTS) {
    const others = EXACT_IMPORTS.filter(e => e !== exact).join('\n')
    const fake = 'const s = ' + quote + lt + exact + lt + quote + '; const scan = evil'
    assert.notDeepEqual(importViolations(others + '\n' + fake), [], '字串內換行字元夾的假匯入不算完整匯入行、同行本地遮蔽要被抓到：' + JSON.stringify(fake))
    if (quote === '"') assert.equal(lexJs(fake).masked.split(/\r\n|[\n\r\u2028\u2029]/)[1].trim(), '', '字串內換行字元夾的匯入行遮罩後要是空白')
    const hidden = 'const s = ' + quote + 'x' + lt + quote + '; const scan = evil; const t = ' + quote + 'y' + lt + quote
    assert.notDeepEqual(importViolations(exactImports + '\n' + hidden), [], '字串內換行字元藏匿的本地遮蔽要被抓到：' + JSON.stringify(hidden))
    assert.deepEqual(importViolations(exactImports + '\nconst s = ' + quote + 'a' + lt + 'const scan = evil' + lt + 'b' + quote), [], '字串內含換行字元的正常寫法不誤殺')
    assert.deepEqual(importViolations(exactImports + '\nconst s = ' + quote + 'a\\' + lt + 'b' + quote + '; const x = scan'), [], '字串內跳脫換行字元的正常寫法不誤殺')
  }
  for (const exact of EXACT_IMPORTS) {
    const others = EXACT_IMPORTS.filter(e => e !== exact).join('\n')
    for (const prefix of ['{} /"/.test(s);', 'if (x) /"/.test(s);', 'while (x) /"/.test(s);', 'try { class C extends /"/.test(s) {} } catch {']) {
      assert.notDeepEqual(importViolations(others + '\n' + prefix + ' const t = "\\\n' + exact + '\n";'), [], '正規式後字串裡的假匯入不算：' + prefix)
    }
  }
  const innocent = [
    'const q1 = a / 2; const {scan: renamed} = evil; const s1 = "const scan = evil"',
    'const q2 = (a + b) / c; const s2 = "const loadsKitCss = evil"',
    'const q3 = f() / 2; const r3 = /const scan = evil/',
    'const q4 = {} / 2; const s4 = "const scan = evil"',
    'const q5 = {a: 1} / 2; const s5 = "const loadsKitCss = evil"',
    'let q6; q6 = class {} / 2; const s6 = "const scan = evil"',
    'let q7; q7 = function () {} / 2; const s7 = "const loadsKitCss = evil"',
    'const q8 = a[0] / 2; const q9 = x++ / 2; const q10 = /re/ / 2',
    "a['m'](scan); const {loadsKitCss: renamed2} = evil",
    "a['m'](scan)\n{}",
    "const o1 = {x: a['m'](scan)}; if (a['m'](loadsKitCss)) {}",
    "const o2 = {['m']: scan}; if (scan) {} while (loadsKitCss) {}",
    'using(scan); using = loadsKitCss; const {scan: renamed3} = evil',
    'const o3 = {using: scan}; o3.using(loadsKitCss)',
    'for (using of scan) {} let using2 = loadsKitCss',
    'const f2 = using => using; f2(scan)',
    'using: for (;;) break using;',
    'const q11 = f() / 2; const s11 = "/"; const t11 = "const scan = evil"',
    'const q12 = {} / 2; const s12 = "/"; const t12 = "const loadsKitCss = evil"',
    'const q13 = a / b / c; const s13 = "const scan = evil"',
    'const q14 = {m() {}} / 2; const s14 = "const scan = evil"',
    'const q15 = a ? {} : {} / 2; const s15 = "const loadsKitCss = evil"',
    'const q16 = {a: {} / 2, b: 1}; const s16 = "const scan = evil"',
    'if (scan) {} else if (loadsKitCss) {} switch (scan) { case loadsKitCss: break }',
    'function f3() { return (scan) } const g3 = typeof (loadsKitCss)',
    'const o4 = {if: scan, while: loadsKitCss, return: 1, function: scan, class: loadsKitCss, const: scan, import: loadsKitCss, using: scan}',
    'class C2 { scan() {} loadsKitCss = evil; #scan; m(o) { return #scan in o } }',
    'const o5 = {scan() {}, loadsKitCss() {}}',
    'scan: for (;;) break scan;',
    'export {scan}',
    "export {x as scan} from './evil.mjs'",
    "a[`m`](scan); class C3 { x = a['m'](loadsKitCss) }",
    'const o6 = {[foo]: scan, [scan]: 1, [loadsKitCss]: 2}',
    'const o7 = {get m() { return scan }, set m(v) {}}',
    'const r4 = /const scan = evil/; const r5 = /[/"]/; const s17 = "const loadsKitCss = evil"',
    'const q17 = /re/g / 2; const s18 = "const scan = evil"',
    'o.return(scan); o.function(loadsKitCss); o.class(scan); o.catch(loadsKitCss); o.import(scan)',
    'const q18 = (class {}) / 2; const q19 = class {} / 2; const s19 = "const scan = evil"',
    'const q20 = a?.b() / 2; const q21 = new Foo() / 2; const s20 = "const loadsKitCss = evil"',
    'const scan\\u200c = evil; const s21 = "const loadsKitCss = evil"',
    'o.scan = evil; globalThis.loadsKitCss = evil',
    'class C4 extends /re/.constructor {}',
    'class C5 { x = 1\n m(o) { return scan } }',
    'const o8 = { [`${"m"}`](o) { return scan } }',
    "class C6 { x = a\n ['m'](scan) }",
    'class C7 { x = 1\n *m(scan) }',
    'class C8 { x = a\n .m(scan) }',
    "class C9 { x = a\r ['m'](scan) }",
    'class C10 { x = 1\u2028 *m(loadsKitCss) }',
    'class C11 { x = a\u2029 `t`(scan) }',
  ]
  for (const code of innocent) {
    assert.deepEqual(importViolations(exactImports + '\n' + code), [], '正常寫法不誤殺：' + code)
  }
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive']) for (const value of ['{}', 'function() {}', 'class {}', '() => {}']) for (const sep of ['\n', ' ', '\r', '\u2028']) for (const cont of ["['m'](", '*m(', '`t`(']) {
    const code = 'class C { x = ' + value + sep + cont + name + ') }'
    assert.deepEqual(importViolations(exactImports + '\n' + code), [], '欄位值延續呼叫不誤殺：' + JSON.stringify(code))
  }
})
