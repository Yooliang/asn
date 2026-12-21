import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'
import { sheetLive } from '../helpers/sheet-live-2105.mjs'
import { RADIUS_TOKENS, radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { TOKENS as SP_TOKENS, customProps, maskCommentsAndStrings, propertyInitialValues, spDefinitions } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const SCANNER_IMPORT = "import { RADIUS_TOKENS, radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'"
const KIT_IMPORT = "import { loadsKitCss } from '../helpers/kit-css-load.mjs'"
const SHEET_IMPORT = "import { sheetLive } from '../helpers/sheet-live-2105.mjs'"
const GUARD_IMPORT = "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'"
const SPACING_IMPORT = "import { TOKENS as SP_TOKENS, customProps, maskCommentsAndStrings, propertyInitialValues, spDefinitions } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'"
const EXACT_IMPORTS = Object.freeze([SCANNER_IMPORT, KIT_IMPORT, SHEET_IMPORT, GUARD_IMPORT, SPACING_IMPORT])
const BANNED_NAMES = Object.freeze(['RADIUS_TOKENS', 'scanRadius', 'radiusDefinitions', 'tokenPropertyRegistrations', 'loadsKitCss', 'sheetLive', 'tagAttrs', 'resolveHref', 'decodeEntities', 'entityChar', 'NAMED_ENTITIES', 'RAW_TEXT', 'BREAKOUT', 'INTEGRATION', 'boundNames', 'lexJs', 'scan', 'declsOf', 'radiusDecls', 'maskCommentsAndStrings', 'customProps', 'hardcodedPx', 'pxByProp', 'varSpans', 'plainPx', 'propertyInitialValues', 'cssTrim', 'SP_TOKENS', 'spDefinitions', 'TOKENS', 'EXACT', 'RADIUS_NAME', 'TOKEN_NAME', 'RADIUS_VAR', 'SP_NAME'])
const importViolations = source => {
  const { masked, tokens } = lexJs(source), maskedLines = masked.split(/\r\n|[\n\r\u2028\u2029]/), sourceLines = source.split(/\r\n|[\n\r\u2028\u2029]/)
  const skeleton = line => line.replace(/'[^']*'/, m => "'" + ' '.repeat(m.length - 2) + "'"), exactLines = new Set()
  maskedLines.forEach((line, idx) => { if (EXACT_IMPORTS.some(exact => skeleton(exact) === line && sourceLines[idx] === exact)) exactLines.add(idx) })
  const violations = EXACT_IMPORTS.filter(exact => !maskedLines.some((line, idx) => skeleton(exact) === line && sourceLines[idx] === exact)).map(exact => 'missing exact import: ' + exact)
  const bound = boundNames(tokens.filter(token => !exactLines.has(token.line)))
  for (const banned of BANNED_NAMES) if (bound.has(banned)) violations.push('local redefinition: ' + banned)
  return violations
}
const kitScopeDefs = css => {
  const bare = maskCommentsAndStrings(css), scopes = {}
  let depth = 0, start = 0, selector = ''
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === '{') { if (depth === 0) { selector = bare.slice(start, i).trim(); start = i + 1 } depth++ }
    else if (bare[i] === '}') { depth--; if (depth === 0) { scopes[selector] = (scopes[selector] ?? '') + bare.slice(start, i); start = i + 1 } } }
  const pick = body => Object.fromEntries([...(body ?? '').matchAll(/(?:^|;)[ \t\n\r\f]*(--radius-1|--sp-[1-5])[ \t\n\r\f]*:([^;}]+)/g)].map(m => [m[1], m[2].trim()]))
  return { root: pick(scopes[':root']), mBody: pick(scopes['.m-body']) }
}
const radiusVarRefs = css => scanRadius(css).radius.flatMap(d => [...d.value.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc).matchAll(/(?:(?<![^ \t\n\r\f(:,*)/])|(?<=[\s(:,+\-*/]-[ \t\n\r\f]*))[Vv][Aa][Rr]\([ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/g)].map(m => m[1]))
const cssUnescape = text => text.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc)
const hasImport = css => /@[\x00-\x1f]*import(?![\w-])/i.test(cssUnescape(maskCommentsAndStrings(css)))
const LOOSE_ENTITIES = { sol: '/', bsol: '\\', period: '.', colon: ':', percnt: '%', hyphen: '-', Tab: '\t', NewLine: '\n', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decodeLooseEntities = text => text.replace(/&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|(sol|bsol|period|colon|percnt|hyphen|Tab|NewLine|amp|lt|gt|quot|apos);)/g, (_, hex, dec, named) => named ? LOOSE_ENTITIES[named] : String.fromCodePoint(parseInt(hex ?? dec, hex ? 16 : 10)))
const decodePct = text => text.replace(/%([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
const decodeRefs = text => decodePct(decodePct(text.replace(/['"`]\s*\+\s*['"`]/g, '').replace(/\batob\(\s*['"`]([A-Za-z0-9+/=]+)['"`]\s*\)/g, (_, b64) => { try { return Buffer.from(b64, 'base64').toString('latin1') } catch { return _ } }).replace(/(?:String\.)?fromCharCode\(\s*([0-9,\s]+)\)/g, (_, nums) => nums.split(',').map(n => String.fromCharCode(Number(n.trim()))).join('')).replace(/(?:String\.)?fromCodePoint\(\s*([0-9,\s]+)\)/g, (_, nums) => nums.split(',').map(n => String.fromCodePoint(Number(n.trim()))).join('')).replace(/\[\s*((?:['\"`][^'\"`]*['\"`]\s*,\s*)*['\"`][^'\"`]*['\"`])\s*\]\s*\.join\(\s*(['\"`])([^'\"`]*)\2\s*\)/g, (_, items, _q, sep) => [...items.matchAll(/['\"`]([^'\"`]*)['\"`]/g)].map(m => m[1]).join(sep)).replace(/['"`]([^'"`]+)['"`]\s*\.\s*split\(\s*(['"`])\2\s*\)\s*\.\s*reverse\(\)\s*\.\s*join\(\s*(['"`])\3\s*\)/g, (_, str) => [...str].reverse().join(''))).replace(/&#x([0-9a-fA-F]+);?/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/&#(\d+);?/g, (_, dec) => String.fromCharCode(Number(dec))).replace(/&hyphen;/gi, '-').replace(/&colon;/gi, ':').replace(/&percnt;/gi, '%').replace(/&period;/gi, '.').replace(/&Tab;/g, '\t').replace(/&NewLine;/g, '\n').replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\(.)/g, '$1').replace(/[\t\n\r]/g, ''))
const stripLineComments = text => text.replace(/(https?|ftp|file|blob|data):\/\//gi, '$1:\u0001\u0001').replace(/(^|[^\/:])\/\/[^\n\r\u2028\u2029]*/g, '$1')
const referencesReloginDrawer = (page, html) => /relogin-drawer\.css/i.test(decodeRefs(stripLineComments(html.replace(/\/\*[\s\S]*?\*\//g, ''))).replace(/\\/g, '/').replace(/['"`+$\s{}]/g, '')) || sheetLive(page, decodePct(html).replace(/\smedia\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '').replace(/\sdisabled(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?(?=[\s/>])/gi, ''), 'parts/relogin-drawer.css')
const topLevelOnly = css => { let out = '', depth = 0, atRule = false; for (let i = 0; i < css.length; i++) { const ch = css[i]; if (depth === 0 && ch === '@') atRule = true; if (ch === '{') { if (!atRule) out += ch; depth++ } else if (ch === '}') { depth--; if (depth === 0) { if (!atRule) out += ch; atRule = false } else if (!atRule) out += ch } else if (!atRule) out += ch } return out }
const redefinesToken = text => { const bare = decodeRefs(text.replace(/(?<!\\)\\[tnrfv]/g, ' ').replace(/(https?|ftp|file|blob|data):\/\//g, '$1:\u0001\u0001').replace(/(^|[^\/])\/\/[^\n\r\u2028\u2029]*/g, '$1')).replace(/\/\*[\s\S]*?\*\//g, ''); const flat = bare.replace(/\$\{/g, '').replace(/['\"`+\s{}]/g, ''); return /(?:(?<![\w$\u0080-\uFFFF-])setProperty\]?\)*\??\.?\(\(*|(?<![\w$\u0080-\uFFFF-])registerProperty\]?\)*\??\.?\(.{0,500}?(?:(?<![\w$\u0080-\uFFFF-])\[?name\]?:\(*|(?:(?<![\w$\u0080-\uFFFF-])name|(?<![\w$\u0080-\uFFFF-])get(?:name|\[name\]))\(\)return\(*))--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])/.test(flat) || /(?<![\w\u0080-\uFFFF-])--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])\s*:|@property(?:\s|\/\*[\s\S]*?\*\/)*--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])/i.test(bare) || (/(?<![\w$\u0080-\uFFFF-])setProperty(?![\w$\u0080-\uFFFF])/.test(bare) && /(?<!var\(\s*)--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])/i.test(bare)) || (/(?<![\w$\u0080-\uFFFF-])registerProperty(?![\w$\u0080-\uFFFF])/.test(bare) && /(?<!var\(\s*)--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])/i.test(bare.replace(/(?:rename|\$name|éname)['\"`]?\s*:\s*['\"`]--(?:radius-1|sp-[1-5])['\"`]/g, '').replace(/(?:\$getname|égetname|'-getname'|\$get\['name'\])\s*\(\)\s*\{\s*return\s*['\"`]--(?:radius-1|sp-[1-5])['\"`]\s*\}/g, ''))) || /['\"`]--(?:radius-1|sp-[1-5])['\"`]\s*\]\s*=(?!=)/.test(bare) }
const allCornerShapeProps = css => [...cssUnescape(maskCommentsAndStrings(css)).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(all|(?:-[a-z]+-)?corner(?:-[a-z]+)*-shape)[ \t\n\r\f]*:/gi)].map(m => m[1].toLowerCase())
test('#2105 token 前提：kit.css 的 --radius-1 恰定義一處、在 :root 且為 4px，全樹其他 CSS 不重定義，間距 token 定義恰釘', () => {
  const defs = radiusDefinitions(read('ui/themes/base/kit.css'))
  assert.deepEqual(defs, [{ token: '--radius-1', value: '4px' }], 'kit.css 的 --radius-1 應恰定義一處且為 4px')
  const kitRoot = { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px', '--radius-1': '4px' }
  assert.deepEqual(kitScopeDefs(read('ui/themes/base/kit.css')), { root: kitRoot, mBody: {} }, 'kit.css 的 --radius-1 與 --sp-1～--sp-5 要定義在頂層 :root，搬錯選擇器或作用域不算'); assert.notDeepEqual(kitScopeDefs('.never{--radius-1:4px}'), { root: kitRoot, mBody: {} })
  assert.notDeepEqual(kitScopeDefs('.m-body{--radius-1:4px}'), { root: kitRoot, mBody: {} }); assert.notDeepEqual(kitScopeDefs('@media print{:root{--radius-1:4px}}'), { root: kitRoot, mBody: {} })
  assert.notDeepEqual(kitScopeDefs('@property --radius-1{initial-value:4px}'), { root: kitRoot, mBody: {} }); assert.notDeepEqual(kitScopeDefs(':root{--radius-1:4px}.never{--sp-1:4px;--sp-2:8px;--sp-3:12px;--sp-4:16px;--sp-5:24px}'), { root: kitRoot, mBody: {} })
  const cssFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css') && f !== 'themes/base/kit.css')
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 支其他 CSS，守門可能是空的`); assert.deepEqual(tokenPropertyRegistrations(read('ui/themes/base/kit.css')), [], 'kit.css 不應以 @property 註冊 --radius-1／--sp-1～--sp-5，註冊會改變繼承、掏空 token 前提')
  assert.equal(hasImport(read('ui/themes/base/kit.css')), false, 'kit.css 不應以 @import（含跳脫寫法）帶入未掃的樣式重定義 token')
  for (const f of cssFiles) {
    assert.deepEqual(radiusDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --radius-1`)
    assert.deepEqual(spDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --sp-1～--sp-5，間距 token 備援豁免靠這組定義`)
    assert.deepEqual(tokenPropertyRegistrations(read(`ui/${f}`)), [], `ui/${f} 不應以 @property 註冊 --radius-1／--sp-1～--sp-5，沒給 initial-value 的註冊也會改變繼承`)
    assert.equal(hasImport(read(`ui/${f}`)), false, `ui/${f} 不應以 @import（含跳脫寫法、data: 內嵌也算）轉一手載入 relogin-drawer／kit 或帶入未掃的樣式重定義 token，新增 @import 要在同一張 PR 更新這支守門`)
  }
  const uiFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/'))
  const pageFiles = uiFiles.filter(f => /\.html$/i.test(f))
  assert.ok(pageFiles.length >= 5, `只掃到 ${pageFiles.length} 支頁面，內嵌 style 前提可能是空的`)
  for (const f of pageFiles) { const text = read(`ui/${f}`), bare = text.replace(/<!--|-->/g, ';').replace(/[<>]/g, ';'); assert.deepEqual(radiusDefinitions(bare), [], `ui/${f} 內嵌 style 不應重定義 --radius-1`); assert.deepEqual(spDefinitions(bare), [], `ui/${f} 內嵌 style 不應重定義 --sp-1～--sp-5`); assert.deepEqual(tokenPropertyRegistrations(bare), [], `ui/${f} 內嵌 style 不應以 @property 註冊 --radius-1／--sp-1～--sp-5`); for (const m of text.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) { const decl = decodeLooseEntities(m[1] ?? m[2] ?? m[3]); assert.deepEqual(radiusDefinitions('.x{' + decl + '}'), [], `ui/${f} style 屬性不應重定義 --radius-1`); assert.deepEqual(spDefinitions('.x{' + decl + '}'), [], `ui/${f} style 屬性不應重定義 --sp-1～--sp-5`) } }
  for (const f of uiFiles.filter(f => /\.(?:mjs|js|html)$/i.test(f))) assert.equal(redefinesToken(read(`ui/${f}`)), false, `ui/${f} 不應以 setProperty／cssText／setAttribute('style')／replaceSync／insertRule 等在執行期重定義 --radius-1／--sp-1～--sp-5（字串拼接、模板字串、JS 跳脫都算），新增要在同一張 PR 更新這支守門`)
  for (const fake of ["el.style.setProperty('--radius' + '-1', '9px')", 'el.style.setProperty(`--radius-${1}`, \'9px\')', "el.style.setProperty('\\x2d\\x2dradius-1', '9px')", "el.style.cssText = '--radius-1:9px'", "el.setAttribute('style', '--sp-2:9px')", "sheet.replaceSync(':root{--radius-1:9px}')", "sheet.insertRule(':root{--sp-3:9px}')"]) assert.equal(redefinesToken(fake), true, '執行期重定義 token 要被抓到：' + fake)
  assert.equal(redefinesToken('el.style.padding = \'var(--sp-1) var(--radius-1)\''), false, '引用 token 不是重定義，不誤殺')
  for (const fake of ["sheet.replaceSync('@property --radius-1{inherits:false}')", "sheet.insertRule('@property --sp-2{syntax:*;inherits:false}',0)", "CSS.registerProperty({inherits:false,name:'--radius-1'})", "CSS.registerProperty({syntax:'*',['name']:'--sp-3'})", "el.style.setProperty('--radius-1' //c\n, '9px')", "el.style.cssText='--sp-2' //c\n+':9px'"]) assert.equal(redefinesToken(fake), true, '執行期 @property 註冊／行註釋夾拼接重定義 token 要被抓到：' + fake)
  for (const fake of ["const n='--radius-1';el.style.setProperty(n,'9px')", "el.style['setProperty']('--radius-1','9px')", "el.style.setProperty?.('--sp-2','9px')", "el.style.setProperty(...['--radius-1','9px'])", "el.style.setProperty(atob('LS1yYWRpdXMtMQ=='),'9px')", "el.style.setProperty(String.fromCharCode(45,45,114,97,100,105,117,115,45,49),'9px')", "el.style.setProperty(['--sp','2'].join('-'),'9px')", "el.style.setProperty('1-suidar--'.split('').reverse().join(''),'9px')", "CSS.registerProperty({name:atob('LS1zcC0y'),syntax:'*'})", "const o={name:'--sp-3',syntax:'*'};CSS.registerProperty(o)", "CSS['registerProperty']({name:'--radius-1'})", "CSS.registerProperty?.({name:'--sp-4'})", "el.style['--radius-1']='9px'", "const n='--sp-5';CSS.registerProperty({name:n,syntax:'*'})"]) assert.equal(redefinesToken(fake), true, '變數／括號／陣列／optional-chain／atob／fromCharCode 形狀重定義 token 要被抓到：' + fake)
  for (const miss of ["el.style.setProperty('--radius-10','9px')", "el.style.setProperty('--sp-22','9px')", "el.style.setProperty('--brand','var(--radius-1)')", "el.style.setProperty('--brand','var( --sp-2 )')", "el.style.getPropertyValue('--radius-1')", "resetProperty('--radius-1')", "CSS.registerProperty({rename:'--radius-1'})", "CSS.registerProperty({$name:'--sp-2'})", "// el.style.setProperty('--radius-1','9px') 說明", "el.style['--brand']='9px'"]) assert.equal(redefinesToken(miss), false, '不是重定義 --radius-1／--sp-1～--sp-5 不誤殺：' + miss)
  for (const fake of ["el.style.setProperty('--sp'+String.fromCodePoint(45)+'2','9px')", "CSS.registerProperty({name:['--radius','1'].join('-'),syntax:'*'})", "CSS.registerProperty({name:'--radius'+'-1',syntax:'*'})", "const f=el.style.setProperty;f('--radius-1','9px')", "Reflect.apply(el.style.setProperty,el.style,['--sp-2','9px'])"]) assert.equal(redefinesToken(fake), true, '同族形狀重定義 token 要被抓到：' + fake)
  assert.equal(radiusDefinitions('<style>:root{--radius-1:9px}</style>').length, 1, 'HTML 內嵌 style 重定義 --radius-1 要被掃到')
  assert.equal(spDefinitions('<style>:root{--sp-2:9px}</style>').length, 1, 'HTML 內嵌 style 重定義 --sp-2 要被掃到')
  assert.deepEqual(radiusDefinitions('.x{--radius-1:9px}'.replace('--radius-1', '--radius-10')), [], 'style 屬性掃描不誤殺 --radius-10'); assert.deepEqual(tokenPropertyRegistrations('<style>@property --radius-1{inherits:false}</style>'.replace(/[<>]/g, ';')), ['--radius-1'], '內嵌 style 第一條就是 @property 也要抓到（前提迴圈把 < 與 > 換成 ; 再掃）'); assert.deepEqual(radiusDefinitions('<style>@property --radius-1{initial-value:9px}</style>'.replace(/[<>]/g, ';')), [{ token: '--radius-1', value: '9px' }]); assert.deepEqual(spDefinitions('<style>@property --sp-2{initial-value:9px}</style>'.replace(/[<>]/g, ';')), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(radiusDefinitions('.x{' + decodeLooseEntities('--radius&#45;1:9px') + '}'), [{ token: '--radius-1', value: '9px' }], 'style 屬性實體寫法解碼後也要抓到'); assert.deepEqual(radiusDefinitions('.x{' + decodeLooseEntities('--radius-1&#58;9px') + '}'), [{ token: '--radius-1', value: '9px' }]); assert.deepEqual(radiusDefinitions('.x{' + decodeLooseEntities('--radius&hyphen;1&colon;9px') + '}'), [{ token: '--radius-1', value: '9px' }]); assert.deepEqual(tokenPropertyRegistrations('<style><!-- @property --radius-1{inherits:false} --></style>'.replace(/<!--|-->/g, ';').replace(/[<>]/g, ';')), ['--radius-1'], 'CDO 包住的內嵌 @property 也要抓到'); assert.deepEqual(radiusDefinitions('.x{' + decodeLooseEntities('--radius&#X2D;1&#X3A;9px') + '}'), [{ token: '--radius-1', value: '9px' }], '大寫 X 十六進位實體也要解碼')
  assert.deepEqual(tokenPropertyRegistrations('@property --radius-1{syntax:"*";inherits:false}'), ['--radius-1']); assert.deepEqual(tokenPropertyRegistrations('@property --sp-2{syntax:"*";inherits:false}'), ['--sp-2'])
  assert.deepEqual(tokenPropertyRegistrations('/* @property --radius-1{inherits:false} */ .a{border-radius:var(--radius-1)}'), []); assert.deepEqual(tokenPropertyRegistrations('.a{content:"@property --radius-1"}'), [])
  assert.deepEqual(tokenPropertyRegistrations('@property --radius\\-1{inherits:false}'), ['--radius-1']); assert.deepEqual(tokenPropertyRegistrations('@property --radius-10{inherits:false}'), [])
  assert.deepEqual(tokenPropertyRegistrations('@propert\\79 --radius-1{inherits:false}'), ['--radius-1'], '跳脫 @property 關鍵字字尾遮罩後與變數名黏連，也要認出 token 註冊'); assert.deepEqual(tokenPropertyRegistrations('@propert\\79\t--sp-2{inherits:false}'), ['--sp-2'])
  assert.deepEqual(tokenPropertyRegistrations('@PROPERT\\59 --sp-3{inherits:false}'), ['--sp-3']); assert.deepEqual(tokenPropertyRegistrations('@propert\\79\r\n--radius-1{inherits:false}'), ['--radius-1']); assert.deepEqual(tokenPropertyRegistrations('@property--radius-10{inherits:false}'), []); assert.deepEqual(tokenPropertyRegistrations('@propertyx--radius-1{inherits:false}'), [])
  assert.deepEqual(tokenPropertyRegistrations('@media print{@property --radius-1{inherits:false}}'), ['--radius-1'], '巢狀 @property 沒給 initial-value 的註冊也要抓到'); assert.deepEqual(radiusDefinitions(':root{--radius-1:4px}@property --radius-1{syntax:"<length>";inherits:false;initial-value:9px}').map(d => d.value), ['4px', '9px'], '@property initial-value 改值要進定義恰釘，不能掏空 token 前提')
  for (const fakeRoot of [':rootx{--radius-1:4px}', '.x:root{--radius-1:4px}', ':not(:root){--radius-1:4px}', ':root,.never{--radius-1:4px}']) assert.notDeepEqual(kitScopeDefs(fakeRoot), { root: kitRoot, mBody: {} }, '假 :root 不算頂層 :root：' + fakeRoot)
  assert.equal(hasImport('@import url("evil.css");'), true)
  assert.equal(hasImport('@import url("data:text/css,%3Aroot%7B--radius-1%3A9px%7D");'), true, '其他 CSS 以 @import data: 帶入未掃樣式重定義 token，前提迴圈對每支 app/ui CSS 一併禁 @import 才擋得住')
  assert.equal(hasImport('@\\69mport "evil.css";'), true, '跳脫 @import 關鍵字也要認出'); assert.equal(hasImport('@impor\\74 "evil.css";'), true, '跳脫 @import 字尾也要認出'); assert.equal(hasImport('@\\000069mport "evil.css";'), true, '六位跳脫 @import 也要認出'); assert.equal(hasImport('.a{content:"@import evil.css"}'), false, '字串裡的 @import 不算載入'); assert.equal(hasImport('@importx "evil.css";'), false, '@importx 不是 @import')
  assert.equal(hasImport('/* @import url("evil.css"); */ .a{border-radius:6px}'), false)
  const spDefs = spDefinitions(read('ui/themes/base/kit.css'))
  for (const [tok, value] of Object.entries(SP_TOKENS)) {
    assert.deepEqual(spDefs.filter(d => d.token === tok).map(d => d.value), [value], `${tok} 應在 kit.css 恰定義一次且為 ${value}`)
  }
  assert.deepEqual(radiusDefinitions(':root{--radius-1:9px;--radius-1:10px}').map(d => d.value), ['9px', '10px']); assert.deepEqual(radiusDefinitions('/* --radius-1:9px */ .a{border-radius:var(--radius-1)}'), [])
  assert.deepEqual(radiusDefinitions('@property --radius-1{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--radius-1', value: '9px' }]); assert.deepEqual(radiusDefinitions('/* @property --radius-1{initial-value:9px} */ .a{border-radius:var(--radius-1)}'), [])
  assert.deepEqual(radiusDefinitions('.a{content:";--radius-1:9px"}'), []); assert.deepEqual(radiusDefinitions(':root{--radius\\-1:9px}'), [{ token: '--radius-1', value: '9px' }])
  assert.deepEqual(radiusDefinitions('@property --radius\\-1{initial\\-value:9px}'), [{ token: '--radius-1', value: '9px' }])
  assert.deepEqual(radiusDefinitions('@propert\\79 --radius-1{initial-value:9px}'), [{ token: '--radius-1', value: '9px' }], '黏連形的 @property initial-value 也算 --radius-1 重定義')
  assert.deepEqual(propertyInitialValues('@propert\\79 --x{initial-value:4px}'), [{ name: '--x', value: '4px' }])
})

test('#2105 relogin-drawer 圓角：宣告數恰釘（圓角 5 條、間距 9 條）、圓角值恰為實測五值、寫死 px 恰四處、等值 4px 寫死零處、token 用處恰 0、非 px 白名單恰 50% 兩處、自訂變數定義恰零處、間距寫死恰七處，新增寫死／非 px／間接引用都要更新守門', () => {
  const css = read('ui/parts/relogin-drawer.css')
  const found = scanRadius(css)
  assert.equal(found.decls.length, 14, `relogin-drawer.css 圓角／間距宣告應恰為實測 14 條，掃到 ${found.decls.length} 條，新增宣告（非 px 圓角、scroll 間距都算）要在同一張 PR 更新這支守門`)
  assert.equal(found.radius.length, 5, `relogin-drawer.css border-radius 宣告應恰為實測 5 條，掃到 ${found.radius.length} 條，新增非 px 圓角宣告（rem／%／關鍵字／calc 縮放）也要在同一張 PR 更新這支守門`)
  assert.equal(found.spacing.length, 9, `relogin-drawer.css 間距宣告應恰為實測 9 條，掃到 ${found.spacing.length} 條，新增 scroll 間距等宣告也要在同一張 PR 更新這支守門`)
  assert.deepEqual(found.radius.map(d => d.prop), ['border-radius', 'border-radius', 'border-radius', 'border-radius', 'border-radius'], 'relogin-drawer.css 圓角宣告屬性應恰為實測五處 border-radius，新增四角分寫或廠商前綴要在同一張 PR 更新這支守門')
  assert.deepEqual(found.radius.map(d => d.value), ['22px 22px 0 0', '3px', '3px', '50%', '50%'], 'relogin-drawer.css 圓角宣告值應恰為實測五值，五者都沒有等值設計變數（--radius-1 為 4px），不改數值，換值或新增要在同一張 PR 更新這支守門')
  assert.match(topLevelOnly(css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""')), /(?:^|[}\n])\.m-ops-panel\.m-rl\{[^}]*border-radius:22px 22px 0 0\}/, 'relogin-drawer.css 的面板圓角應恰在頂層 .m-ops-panel.m-rl 規則的 border-radius 裡，搬到未用選擇器或 @media 包裹不算')
  assert.doesNotMatch(topLevelOnly('@media print{.m-ops-panel.m-rl{border-radius:22px 22px 0 0}}'), /(?:^|[}\n])\.m-ops-panel\.m-rl\{[^}]*border-radius:22px 22px 0 0\}/, '@media 包裹的規則不算頂層選擇器命中')
  assert.doesNotMatch(topLevelOnly('.never{border-radius:22px 22px 0 0}'), /(?:^|[}\n])\.m-ops-panel\.m-rl\{[^}]*border-radius:22px 22px 0 0\}/, '圓角搬到未用選擇器不算 .m-ops-panel.m-rl 命中')
  assert.deepEqual(found.px.map(d => d.px), ['22px', '22px', '3px', '3px'], 'relogin-drawer.css 寫死圓角 px 應恰為實測四處，換值或新增都要在同一張 PR 更新這支守門')
  assert.deepEqual(found.exact, [], '等於 --radius-1 的寫死 4px 應恰為零處，新增的要改 var(--radius-1)')
  assert.equal(found.tokenUses, 0, `圓角 token 用處應恰為實測 0 處，掃到 ${found.tokenUses} 處，遷移時要在同一張 PR 更新這支守門`)
  assert.deepEqual(found.radius.map(d => d.value).filter(v => !/px/i.test(v)), ['50%', '50%'], 'relogin-drawer.css 非 px 圓角白名單應恰為實測 50% 兩處，新增 rem／%／關鍵字圓角要在同一張 PR 更新這支守門')
  assert.deepEqual(found.spacingPx.map(d => d.px), ['20px', '20px', '0px', '6px', '14px', '10px', '10px'], 'relogin-drawer.css 間距寫死 px 應恰為實測七處，換值、換成非 px 單位或新增都要在同一張 PR 更新這支守門')
  assert.deepEqual(found.spacing.map(d => `${d.prop}:${d.value}`), ['margin-inline:auto', 'gap:var(--sp-4)', 'padding:var(--sp-3) 20px calc(20px + env(safe-area-inset-bottom,0px))', 'gap:6px', 'gap:14px', 'margin:0', 'margin:0', 'gap:10px', 'gap:10px'], 'relogin-drawer.css 間距宣告屬性與值應恰為實測九條，換成非 px 值、calc 縮放、引用其他變數或換屬性（clip-path／scroll 間距）都要在同一張 PR 更新這支守門')
  assert.equal(hasImport(css), false, 'relogin-drawer.css 不應以 @import（含跳脫寫法）帶入未掃的樣式')
  assert.deepEqual([...customProps(css).entries()], [], 'relogin-drawer.css 自訂變數定義應恰為實測零處（一般定義與 @property initial-value 都算），新增間接圓角變數定義（別檔引用也會繞過尺度）要在同一張 PR 更新這支守門')
  assert.deepEqual([...customProps('.a{--rad:4px}').entries()], [['--rad', ['4px']]], '間接圓角變數一般定義要被恰釘抓到'); assert.deepEqual([...customProps('@property --rad{initial-value:4px}').entries()], [['--rad', ['4px']]], '間接圓角變數以 @property initial-value 定義也要被恰釘抓到'); assert.deepEqual([...customProps('.a{--r\\61 d:4px}').entries()], [['--rad', ['4px']]], '跳脫變數名的間接定義也要被恰釘抓到')
  assert.deepEqual(radiusVarRefs(css).filter(ref => ref !== '--radius-1'), [], 'relogin-drawer 圓角宣告只准引用 var(--radius-1)，引用其他變數（跨檔定義的自訂變數、間距 --sp-*、字級 --fs-*）都算繞過圓角尺度')
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--brand-radius)}'), ['--brand-radius'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--sp-2)}'), ['--sp-2'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--radius\\-1)}'), ['--radius-1'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:xvar(--brand-radius)}'), []); assert.deepEqual(radiusVarRefs('.a{border-radius:calc(-var(--brand))}'), ['--brand'], 'calc 裡 -var() 引用其他變數也要抓到'); assert.deepEqual(radiusVarRefs('.a{border-radius:min(-var(--brand),4px)}'), ['--brand']); assert.deepEqual(radiusVarRefs('.a{border-radius:calc(-var(--radius-1))}'), ['--radius-1']); assert.deepEqual(radiusVarRefs('.a{border-radius:my-var(--brand)}'), [], 'my-var 不是 var()，不誤殺')
  assert.deepEqual([...cssUnescape(maskCommentsAndStrings(css)).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(rx|ry|r)[ \t\n\r\f]*:/gi)].map(m => m[1]), [], 'relogin-drawer.css SVG 幾何屬性 rx／ry／r 應恰為實測零處（共用掃描器不收這族），新增要在同一張 PR 更新這支守門'); assert.deepEqual([...cssUnescape(maskCommentsAndStrings('.a{rx:4px;RY:4px;r\\78:4px}')).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(rx|ry|r)[ \t\n\r\f]*:/gi)].map(m => m[1].toLowerCase()), ['rx', 'ry', 'rx'], 'SVG 幾何屬性要被恰釘抓到')
  assert.deepEqual([...cssUnescape(maskCommentsAndStrings(css)).matchAll(/@property[ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/gi)].map(m => m[1]), [], 'relogin-drawer.css @property 註冊應恰為實測零處（無 initial-value 的註冊 customProps 看不到、會改變繼承），新增要在同一張 PR 更新這支守門'); assert.deepEqual([...cssUnescape(maskCommentsAndStrings('@property --rad{syntax:"<length>";inherits:false}')).matchAll(/@property[ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/gi)].map(m => m[1]), ['--rad'], '無 initial-value 的 @property 註冊要被恰釘抓到')
  assert.deepEqual(allCornerShapeProps(css), [], 'relogin-drawer.css all／corner-shape 宣告應恰為實測零處（共用掃描器不收這族，all:unset 會清掉圓角、corner-shape 會改圓角形狀），新增要在同一張 PR 更新這支守門') ; assert.deepEqual(allCornerShapeProps('.a{all:unset}'), ['all']); assert.deepEqual(allCornerShapeProps('.a{all:initial}'), ['all']); assert.deepEqual(allCornerShapeProps('.a{corner-shape:squircle}'), ['corner-shape']); assert.deepEqual(allCornerShapeProps('.a{corner-top-left-shape:bevel}'), ['corner-top-left-shape'], 'corner-*-shape 分角寫法要被恰釘抓到') ; assert.deepEqual(allCornerShapeProps('.a{\\61ll:unset}'), ['all'], '跳脫 all 要被恰釘抓到'); assert.deepEqual(allCornerShapeProps('.a{corner-\\73hape:squircle}'), ['corner-shape'], '跳脫 corner-shape 要被恰釘抓到') ; assert.deepEqual(allCornerShapeProps('.a{ALL:unset;-webkit-corner-shape:squircle}'), ['all', '-webkit-corner-shape']); assert.deepEqual(allCornerShapeProps('.a{small:1px;content:"all:unset"}'), [], 'small 與字串裡的 all 不誤殺')
  assert.equal(scanRadius('.a{border-radius:1rem}').radius.length, 1, '非 px 圓角宣告也要被宣告數恰釘抓到')
  assert.deepEqual(scanRadius('.a{border-radius:1rem}').px, [], '非 px 圓角宣告不進寫死 px 清單，靠宣告數與宣告值恰釘擋')
  assert.equal(scanRadius('.a{scroll-margin-top:2rem}').spacing.length, 1, 'scroll 間距宣告也要被宣告數恰釘抓到')
})

test('#2105 圓角掃描規則：大小寫、小數、科學記號與開頭小數正規化，只有真 var(--radius-1) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，四角分寫與廠商前綴、間距宣告含 grid-gap／scroll 間距的 px 一併擋，自訂變數間接寫死追定義、假 var 不豁免', () => {
  assert.deepEqual(scanRadius('.a{border-radius:4px}').exact.map(d => d.px), ['4px']); assert.deepEqual(scanRadius('.a{BORDER-RADIUS:4PX}').exact.map(d => d.px), ['4PX'])
  assert.deepEqual(scanRadius('.a{border-radius:4.0px}').exact.map(d => d.px), ['4.0px']); assert.deepEqual(scanRadius('.a{border-radius:04px}').exact.map(d => d.px), ['04px'])
  assert.deepEqual(scanRadius('.a{border-radius:4.5px}').exact, []); assert.deepEqual(scanRadius('.a{border-radius:var(--radius-1,4px)}').exact, []); assert.deepEqual(scanRadius('.a{border-radius:VAR( --radius-1 , 4px )}').exact, [])
  assert.deepEqual(scanRadius('.a{border-radius:var(--x,4px)}').exact.map(d => d.px), ['4px']); assert.deepEqual(scanRadius('.a{border-radius:var(--radius-2,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:var(--radius-10,4px)}').exact.map(d => d.px), ['4px']); assert.deepEqual(scanRadius('.a{border-radius:var(--RADIUS-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:var(--sp-1,4px)}').exact.map(d => d.px), ['4px']); assert.deepEqual(scanRadius('.a{border-radius:calc(4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('/* .a{border-radius:4px} */ .b{border-radius:var(--radius-1)}').exact, []); assert.equal(scanRadius('.a{border-radius:VAR(--radius-1,4px)}').tokenUses, 1)
  assert.equal(scanRadius('.a{border-radius:calc(var(--radius-1))}').tokenUses, 1); assert.equal(scanRadius('.a{border-radius:var(--radius-10)}').tokenUses, 0); assert.deepEqual(scanRadius('.a{border-radius:4e0px}').exact.map(d => d.px), ['4e0px'])
  assert.deepEqual(scanRadius('.a{border-radius:.4e1px}').exact.map(d => d.px), ['.4e1px']); assert.deepEqual(scanRadius('.a{border-radius:4.00e+0px}').exact.map(d => d.px), ['4.00e+0px'])
  assert.deepEqual(scanRadius('.a{border-radius:.5px}').px.map(d => d.px), ['.5px']); assert.deepEqual(scanRadius('.a{border-radius:.5px}').exact, []); assert.deepEqual(scanRadius('.a{border-radius:4px 6px / 4px}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scanRadius('.a{border-top-left-radius:4px;border-start-start-radius:4px}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scanRadius('.a{-webkit-border-radius:4px;-moz-border-radius:4px;-moz-border-radius-topleft:4px}').exact.map(d => d.px), ['4px', '4px', '4px']); assert.deepEqual(scanRadius('.a{-khtml-border-radius:4px;-o-border-top-left-radius:4px;-ms-border-radius:4px;-khtml-border-bottom-right-radius:4px;-o-border-radius-topright:4px}').exact.map(d => d.px), ['4px', '4px', '4px', '4px', '4px'], '通用廠商前綴圓角（含四角分寫與舊式角名）都要掃到'); assert.deepEqual(scanRadius('.a{-khtml-border-radius:var(--brand-radius)}').radius.map(d => d.prop), ['-khtml-border-radius']); assert.deepEqual(scanRadius('.a{-moz-outline-radius:4px;-moz-outline-radius-topleft:4px}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scanRadius('.a{border:2px solid red;outline-offset:4px}').decls, [])
  assert.deepEqual(scanRadius('.a{clip-path:inset(0 round 4px)}').exact.map(d => d.px), ['4px']); assert.deepEqual(scanRadius('.a{-webkit-clip-path:inset(0 round 4px);-o-shape-outside:inset(0 round 4px)}').exact.map(d => d.px), ['4px', '4px'], '前綴 clip-path／shape-outside 的 round 歸圓角桶'); assert.deepEqual(radiusVarRefs('.a{-webkit-clip-path:inset(0 round var(--brand-radius))}'), ['--brand-radius'], '前綴 clip-path 的 var 引用也要進圓角判定')
  assert.deepEqual(scanRadius('.a{shape-outside:inset(0 round 4px)}').exact.map(d => d.px), ['4px']); assert.deepEqual(
    scanRadius('.a{grid-gap:8px;grid-row-gap:4px;grid-column-gap:12px;gap:16px}').decls.map(d => d.prop),
    ['grid-gap', 'grid-row-gap', 'grid-column-gap', 'gap'],
  )
  assert.deepEqual(scanRadius('.a{grid-gap:8px}').spacingPx.map(d => d.px), ['8px'])
  assert.deepEqual(scanRadius('.a{margin:8px}').spacingPx.map(d => d.px), ['8px']); assert.deepEqual(scanRadius('.a{-webkit-padding-start:4px;-ms-margin-start:8px;-o-scroll-padding-top:4px}').spacingPx.map(d => d.px), ['4px', '8px', '4px'], '通用廠商前綴間距也要掃到')
  assert.deepEqual(scanRadius('.a{margin-top:.5e1px;padding:var(--sp-2,8px)}').spacingPx.map(d => d.px), ['.5e1px']); assert.deepEqual(scanRadius('.a{margin:0;gap:var(--sp-2)}').spacingPx, [])
  assert.deepEqual(scanRadius('.a{scroll-padding-top:16px;scroll-margin:8PX;SCROLL-PADDING:4px}').spacingPx.map(d => d.px), ['16px', '8PX', '4px']); assert.deepEqual(scanRadius('.a{margin:var(--radius-1,4px)}').spacingPx.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{--x:4px;border-radius:var(--x)}').exact.map(d => [d.px, d.via]), [['4px', '--x']]); assert.deepEqual(scanRadius('.a{--x:var(--y);--y:4e0px;border-radius:var(--x)}').exact.map(d => d.px), ['4e0px'])
  assert.deepEqual(scanRadius('.a{--x:6px}.b{--x:4px;border-radius:var(--x)}').exact.map(d => d.px), ['4px']); assert.deepEqual(scanRadius('.a{--x:var(--x);border-radius:var(--x,6px)}').exact, [])
  assert.deepEqual(scanRadius('.a{--x:var(--radius-1,4px);border-radius:var(--x)}').exact, []); assert.deepEqual(scanRadius('.a{--x:4PX;border-radius:calc(VAR( --x ) + 2px)}').exact.map(d => d.px), ['4PX'])
  assert.deepEqual(scanRadius('@property --x{syntax:"<length>";inherits:false;initial-value:4px} .a{border-radius:var(--x)}').exact.map(d => d.px), ['4px']); assert.deepEqual(scanRadius('/* @property --x{initial-value:4px} */ .a{border-radius:var(--x)}').exact, [])
  assert.deepEqual(scanRadius('@propert\\79 --x{initial-value:4px} .a{border-radius:var(--x)}').exact.map(d => d.px), ['4px'], '黏連形 @property 的 initial-value 間接寫死也要追到')
  assert.deepEqual(scanRadius('.a{--pád:4px;border-radius:var(--pád)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{margin:var(--pad)} .b{--pad:8px}').spacingPx.map(d => [d.px, d.via]), [['8px', '--pad']])
  assert.deepEqual(scanRadius('.a{border-radius:xvar(--radius-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:.var(--radius-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:évar(--radius-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:my-var(--radius-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.equal(scanRadius('.a{border-radius:xvar(--radius-1)}').tokenUses, 0)
  assert.equal(scanRadius('.a{border-radius:évar(--radius-1)}').tokenUses, 0)
  assert.deepEqual(scanRadius('.a{content:";border-radius:4px";border-radius:var(--radius-1)}').exact, [])
  assert.deepEqual(scanRadius('.a{border-radius:"4px"}').px, [])
  assert.equal(scanRadius('.a{border-radius:"var(--radius-1)"}').tokenUses, 0)
  assert.deepEqual(scanRadius('.a{content:"/*";border-radius:4px} .b{content:"*/"}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border\\-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:v\\61r(--radius-1,4px)}').exact, [])
  assert.equal(scanRadius('.a{border-radius:v\\61r(--radius-1,4px)}').tokenUses, 1)
  assert.deepEqual(scanRadius('.a{border-radius:var(--radius\\-1,4px)}').exact, [])
  assert.deepEqual(scanRadius('.a{border-radius:url(var(--radius-1,4px))}').exact, [])
  assert.equal(scanRadius('.a{border-radius:url(var(--radius-1))}').tokenUses, 0)
  assert.deepEqual(scanRadius('\uFEFF.a{border-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('<!--.a{border-radius:4px}-->').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{&:hover{border-radius:4px}}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:var(--x,var(--radius-1,4px))}').exact, [])
})

test('#2105 載入 relogin-drawer 的頁面都有以啟用中的 link 載入定義 token 的 kit.css', () => {
  const pages = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).filter(f => /\.html$/i.test(String(f))).map(f => String(f).split(path.sep).join('/'))
  assert.ok(pages.length >= 5, `只掃到 ${pages.length} 支 ui 頁面，引用清單可能是空的`)
  const referencing = pages.filter(f => referencesReloginDrawer(f, read(`ui/${f}`))).sort()
  assert.deepEqual(referencing, ['pages/list/list.html'], '引用 relogin-drawer.css 的頁面清單變了（編碼、反斜線、base 相對路徑都算引用），新增頁面要確認有載入 kit.css 並更新這支守門')
  for (const f of referencing) { assert.ok(loadsKitCss(read(`ui/${f}`)) && sheetLive(f, read(`ui/${f}`), 'themes/base/kit.css'), `${f} 引用 relogin-drawer.css 卻沒以啟用中的 link 載入定義 token 的 kit.css，relogin-drawer 間距 token 靠 kit.css 定義`); assert.ok(sheetLive(f, read(`ui/${f}`), 'parts/relogin-drawer.css'), `${f} 的 relogin-drawer.css link 應是啟用中的真 link，藏進 template／noscript／script 字串或改成 media=not all 都要在同一張 PR 更新這支守門`) }
  assert.equal(referencesReloginDrawer('pages/list/list.html', '<link rel="stylesheet" media="not all" href="%2e%2e/%2e%2e/parts/relogin-drawer.css">'), true, '編碼 href 的新頁面引用要被抓進清單')
  assert.equal(referencesReloginDrawer('pages/list/list.html', '<base href="../../parts/"><link rel="stylesheet" disabled href="relogin-drawer.css">'), true, 'base 相對路徑加 disabled 的引用要被抓進清單')
  assert.equal(referencesReloginDrawer('pages/list/list.html', '<link rel="stylesheet" href="..\\..\\parts\\relogin-drawer%2ecss">'), true, '反斜線加編碼檔名的引用要被抓進清單')
  assert.equal(referencesReloginDrawer('pages/list/list.html', '<link rel="stylesheet" disabled="" href="../../parts/relogin-drawer%2ecss">'), true, 'disabled 帶空值加編碼檔名的引用要被抓進清單')
  assert.equal(referencesReloginDrawer('pages/list/list.html', '<noscript><link rel="stylesheet" href="../../parts/relogin-drawer%2ecss"></noscript>'), true, 'noscript 內編碼引用要被抓進清單')
  assert.equal(referencesReloginDrawer('pages/list/list.html', '<link rel="alternate stylesheet" href="../../parts/RELOGIN-DRAWER.CSS">'), true, 'alternate 加大寫檔名的引用要被抓進清單')
  assert.equal(referencesReloginDrawer('pages/list/list.html', '<style>@import "../../parts/relogin-drawer%2ecss"</style>'), true, 'html 內嵌 style 的 @import 編碼引用要被抓進清單')
  assert.equal(referencesReloginDrawer('pages/list/list.html', '<noscript><link rel="stylesheet" href="../../parts/relogin-drawer&#46;css"></noscript>'), true, 'noscript 內 entity 編碼引用要被抓進清單')
  assert.equal(referencesReloginDrawer('pages/list/list.html', '<style>@import "../../parts/relogin-drawer\\2e css"</style>'), true, 'CSS escape 的 @import 引用要被抓進清單')
  for (const fake of ['relogin\\u002ddrawer.css', 'relogin\\x2ddrawer.css', 'relogin\\u{2d}drawer.css', 'relogin\\-drawer.css', 'relogin-drawer\\.css', 'relogin-drawer&period;css', 'relogin-&Tab;drawer.css', 'relogin-dra\twer.css', "${'relogin-drawer'}.css"]) assert.equal(referencesReloginDrawer('pages/list/list.html', '<noscript><link rel="stylesheet" href="../../parts/' + fake + '"></noscript>'), true, '編碼引用要被抓進清單：' + fake)
  assert.equal(referencesReloginDrawer('pages/list/list.html', "<script>l.href=atob('Li4vLi4vcGFydHMvcmVsb2dpbi1kcmF3ZXIuY3Nz')</script>"), true, 'atob base64 載入 relogin-drawer.css 的引用要被抓進清單')
  assert.equal(referencesReloginDrawer('pages/list/list.html', "<script>l.href='../../parts/relogin-drawer'+String.fromCharCode(46)+'css'</script>"), true, 'fromCharCode 拼檔名的引用要被抓進清單'); assert.equal(referencesReloginDrawer('pages/list/list.html', "<script>l.href='../../parts/'+'ssc.reward-nigoler'.split('').reverse().join('')</script>"), true, 'reverse 拼檔名的引用要被抓進清單'); assert.equal(referencesReloginDrawer('pages/list/list.html', "<script>l.href='../../parts/'+['relogin','drawer'].join('-')+'.css'</script>"), true, 'Array.join 拼檔名的引用要被抓進清單'); assert.equal(referencesReloginDrawer('pages/list/list.html', "<script>l.href='../../parts/relogin'+String.fromCodePoint(45)+'drawer.css'</script>"), true, 'fromCodePoint 拼檔名的引用要被抓進清單')
  assert.equal(referencesReloginDrawer('pages/list/list.html', '<link rel="stylesheet" href="../../parts/relogin.css">'), false, '只引用 relogin.css 不算引用 relogin-drawer.css')
  assert.equal(referencesReloginDrawer('pages/list/list.html', "<script>link.href = '../../parts/relogin-drawer' + /*c*/ '.css'</script>"), true, '註釋夾在字串拼接中間的 relogin-drawer 引用要被抓進清單')
  assert.equal(referencesReloginDrawer('pages/list/list.html', "<script>link.href = '../../parts/relogin-drawer' + //c\n '.css'</script>"), true, '行註釋夾在字串拼接中間的 relogin-drawer 引用要被抓進清單')
  assert.equal(sheetLive('pages/list/list.html', '<template><link rel="stylesheet" href="../../parts/relogin-drawer.css"></template>', 'parts/relogin-drawer.css'), false, 'template 內的假 link 不算真 link')
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../parts/./relogin-drawer.css">', 'parts/relogin-drawer.css'), true); assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../parts//relogin-drawer.css">', 'parts/relogin-drawer.css'), true); assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="%2e%2e/%2e%2e/parts/relogin-drawer.css">', 'parts/relogin-drawer.css'), true); assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="..\\..\\parts\\relogin-drawer.css">', 'parts/relogin-drawer.css'), true); assert.equal(sheetLive('pages/list/list.html', '<base href="../../"><link rel="stylesheet" href="parts/relogin-drawer.css">', 'parts/relogin-drawer.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<!-- <link rel="stylesheet" href="../../parts/relogin-drawer.css"> -->', 'parts/relogin-drawer.css'), false); assert.equal(sheetLive('pages/list/list.html', '<!-- parts/relogin-drawer.css -->', 'parts/relogin-drawer.css'), false)
  for (const fake of ['<link rel="alternate stylesheet" href="../../parts/relogin-drawer.css">', '<link rel="stylesheet" disabled href="../../parts/relogin-drawer.css">', '<link rel="stylesheet" media="print" href="../../parts/relogin-drawer.css">', '<link rel="stylesheet" media="not all" href="../../parts/relogin-drawer.css">', '<link rel="stylesheet" href="../../evil.css" href="../../parts/relogin-drawer.css">', '<link rel="preload" href="../../parts/relogin-drawer.css">', '<noscript><link rel="stylesheet" href="../../parts/relogin-drawer.css"></noscript>', '<template><link rel="stylesheet" href="../../parts/relogin-drawer.css"></template>', '<script>const s = "<link rel=stylesheet href=../../parts/relogin-drawer.css>"</script>', '<base href="https://evil.example/"><link rel="stylesheet" href="parts/relogin-drawer.css">']) assert.equal(sheetLive('pages/list/list.html', fake, 'parts/relogin-drawer.css'), false, fake)
  assert.equal(sheetLive('pages/list/list.html', '<noscript><link rel="stylesheet" href="../../themes/base/kit.css"></noscript>', 'themes/base/kit.css'), false, 'noscript 內的 kit.css link 在 JS 開啟時不載入，不算載入')
  const uiFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => /\.(?:css|mjs|js|html)$/i.test(f) && !referencing.includes(f))
  for (const f of uiFiles) assert.ok(!/relogin-drawer\.css/i.test(decodeRefs(stripLineComments(read(`ui/${f}`))).replace(/['"`+$\s{}]/g, '')), `ui/${f} 提及或以 JS／@import 載入 relogin-drawer.css（編碼與字串拼接都算），要先更新這支守門的載入判定`)
  assert.equal(scanRadius(read('ui/parts/relogin-drawer.css')).tokenUses, 0, 'relogin-drawer.css 圓角 token 用處應恰為實測 0 處，新增要在同一張 PR 更新這支守門並確認載入頁有 kit.css')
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
test('#2105 kit.css 載入判定與圓角掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋／字串／模板字串也不算，RADIUS_TOKENS 凍結不可改值', () => {
  const text = read('test/ui/token-radius-relogin-drawer-2105.test.mjs')
  assert.doesNotMatch(text, /\.includes\(\s*['"]themes\/base\/kit\.css['"]\s*\)/, 'relogin-drawer 圓角守門不准用字串包含判定 kit.css 載入')
  assert.equal(Object.isFrozen(RADIUS_TOKENS), true, 'RADIUS_TOKENS 要凍結，不准改值繞過 token 前提')
  assert.deepEqual(RADIUS_TOKENS, { '--radius-1': '4px' })
  assert.throws(() => { RADIUS_TOKENS['--radius-1'] = '9px' }, TypeError, '改 RADIUS_TOKENS 的值要丟錯')
  assert.equal(RADIUS_TOKENS['--radius-1'], '4px')
  const exactImports = SCANNER_IMPORT + '\n' + KIT_IMPORT + '\n' + SHEET_IMPORT + '\n' + GUARD_IMPORT + '\n' + SPACING_IMPORT
  assert.deepEqual(importViolations(text), [], 'relogin-drawer 圓角守門要完整匯入共用掃描器與 loadsKitCss 且不准本地遮蔽')
  assert.deepEqual(importViolations(exactImports), [], '正常完整匯入行要通過')
  for (const banned of ['sheetLive', 'tagAttrs', 'resolveHref', 'decodeEntities', 'NAMED_ENTITIES']) assert.notDeepEqual(importViolations(exactImports + '\nconst ' + banned + ' = evil'), [], banned + ' 本地遮蔽共用 sheetLive 出口要被抓到')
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
  assert.notDeepEqual(importViolations("import { RADIUS_TOKENS as _RADIUS_TOKENS, radiusDefinitions as _radiusDefinitions, scanRadius as _scanRadius, tokenPropertyRegistrations as _tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'\n" + KIT_IMPORT + '\nconst scanRadius = () => ({ decls: [], exact: [], px: [], tokenUses: 99 })'), [], '別名匯入加本地遮蔽要被抓到')
  const bypasses = [
    n => 'const ' + n + ' = evil', n => 'const {' + n + '} = evil', n => 'const {x: ' + n + '} = evil', n => 'const [' + n + '] = evil',
    n => 'const {a: [' + n + ']} = evil', n => 'const {' + n + ' = evil} = {}', n => 'for (const {' + n + '} of evil) {}', n => 'for (const [' + n + '] of evil) {}',
    n => 'for (const ' + n + ' of evil) {}', n => 'class ' + n + ' {}', n => 'const C = class ' + n + ' {}', n => 'function* ' + n + '() {}',
    n => 'function ' + n + '() {}', n => 'function f(' + n + ') {}', n => 'const g = (' + n + ') => ' + n, n => 'const g = ' + n + ' => ' + n,
    n => 'const g = ({' + n + '}) => ' + n, n => 'try {} catch (' + n + ') {}', n => 'try {} catch ({' + n + '}) {}', n => 'const x = 1, ' + n + ' = evil',
    n => 'const o = { m(' + n + ') {} }', n => 'const ' + n.replace('a', '\\u0061') + ' = evil', n => 'const \\u{' + n.codePointAt(0).toString(16) + '}' + n.slice(1) + ' = evil', n => 'import {x as ' + n + "} from './evil.mjs'",
  ]
  for (const banned of ['scanRadius', 'loadsKitCss']) {
    for (const make of bypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(banned)), [], banned + ' 繞法要被抓到：' + make(banned))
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
  for (const banned of ['scanRadius', 'loadsKitCss']) {
    for (const make of [...regexBypasses, ...computedBypasses, ...usingBypasses]) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(banned)), [], banned + ' 繞法要被抓到：' + make(banned))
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
  for (const banned of ['scanRadius', 'loadsKitCss']) {
    for (const make of moreBypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(banned)), [], banned + ' 繞法要被抓到：' + make(banned))
    }
    for (const kw of ['if', 'while', 'for', 'switch', 'with', 'catch', 'return', 'function', 'class', 'const', 'import', 'using', 'static', 'get', 'set', 'async', 'constructor']) {
      assert.notDeepEqual(importViolations(exactImports + '\nconst o = { ' + kw + '(' + banned + ') {} }'), [], kw + ' 方法參數遮蔽要被抓到')
      assert.notDeepEqual(importViolations(exactImports + '\nclass C { ' + kw + '(' + banned + ') {} }'), [], kw + ' 類別方法參數遮蔽要被抓到')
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
  for (const banned of ['scanRadius', 'loadsKitCss']) {
    for (const make of asiBypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(banned)), [], banned + ' 繞法要被抓到：' + make(banned))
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
    for (const banned of ['scanRadius', 'loadsKitCss']) for (const make of ltBypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(banned)), [], banned + ' 換行字元繞法要被抓到：' + JSON.stringify(make(banned)))
    }
    assert.deepEqual(importViolations(EXACT_IMPORTS.join(lt) + lt + 'const x = 1'), [], '換行字元分隔的完整匯入行要通過')
  }
  assert.deepEqual(importViolations(EXACT_IMPORTS.join('\r\n') + '\r\nconst x = 1'), [], 'CRLF 分隔的完整匯入行要通過')
  assert.notDeepEqual(importViolations(exactImports + '\nclass C { x = 1\r\n m(scanRadius) {} }'), [], 'CRLF 後方法參數遮蔽要被抓到')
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
  for (const banned of ['scanRadius', 'loadsKitCss']) for (const value of ['{}', 'function() {}', 'class {}', '() => {}']) for (const sep of ['\n', ' ', '\r', '\u2028']) for (const cont of ["['m'](", '*m(', '`t`(']) {
    const code = 'class C { x = ' + value + sep + cont + banned + ') }'
    assert.deepEqual(importViolations(exactImports + '\n' + code), [], '欄位值延續呼叫不誤殺：' + JSON.stringify(code))
  }
})
