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
import { fontValueOk, fontVarRefs, htmlScanText, kitScopeDefs, pageFontOverride, pageInventory, redefinesToken, referencesSheet, ruleBindings, ruleBindingsDigest } from '../helpers/token-font-page-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')

const SCANNER_IMPORT = "import { FS_ROOT_TOKENS, FS_TOKENS, fsDefinitions, scanFont } from '../helpers/token-font-scan-2105.mjs'"
const KIT_IMPORT = "import { loadsKitCss } from '../helpers/kit-css-load.mjs'"
const SHEET_IMPORT = "import { sheetLive } from '../helpers/sheet-live-2105.mjs'"
const GUARD_IMPORT = "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'"
const SPACING_IMPORT = "import { TOKENS as SP_TOKENS, maskCommentsAndStrings, spDefinitions } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'"
const PAGE_IMPORT = "import { fontValueOk, fontVarRefs, htmlScanText, kitScopeDefs, pageFontOverride, pageInventory, redefinesToken, referencesSheet, ruleBindings, ruleBindingsDigest } from '../helpers/token-font-page-2105.mjs'"
const EXACT_IMPORTS = Object.freeze([SCANNER_IMPORT, KIT_IMPORT, SHEET_IMPORT, GUARD_IMPORT, SPACING_IMPORT, PAGE_IMPORT])
const BANNED_NAMES = Object.freeze(['FS_TOKENS', 'FS_ROOT_TOKENS', 'scanFont', 'fsDefinitions', 'loadsKitCss', 'sheetLive', 'linkTags', 'tagAttrs', 'resolveHref', 'decodeEntities', 'entityChar', 'NAMED_ENTITIES', 'RAW_TEXT', 'BREAKOUT', 'INTEGRATION', 'boundNames', 'lexJs', 'scan', 'declsOf', 'fontDecls', 'maskCommentsAndStrings', 'customProps', 'hardcodedPx', 'pxByProp', 'varSpans', 'plainPx', 'propertyInitialValues', 'cssTrim', 'SP_TOKENS', 'spDefinitions', 'TOKENS', 'fontValueOk', 'fontVarRefs', 'htmlScanText', 'kitScopeDefs', 'pageFontOverride', 'pageInventory', 'redefinesToken', 'referencesSheet', 'ruleBindings', 'ruleBindingsDigest', 'decodeHtmlRefs', 'decodeCssEscapes', 'cssUnescape', 'unescapeCss', 'normalizeJsConcat', 'evalStringExprs', 'EXACT', 'FS_NAME', 'TOKEN_NAME', 'FS_VAR'])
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
    .filter(f => /\.css$/i.test(f) && f !== 'themes/base/kit.css')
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

test('#2105 group 字級：宣告數恰釘（字級 38 條、間距 85 條）、字級值恰為實測 38 值、寫死 px 恰 33 處、等值寫死恰 22 處、token 用處恰 1、間距寫死恰 57 處，新增寫死／間接引用都要更新守門', () => {
  const css = read('ui/themes/base/group.css')
  const found = scanFont(css)
  assert.equal(found.decls.length, 123, `group.css 字級／間距宣告應恰 123 條，掃到 ${found.decls.length} 條`)
  assert.equal(found.font.length, 38, `group.css 應恰有 38 條 font-size／font 宣告，掃到 ${found.font.length} 條`)
  assert.equal(found.spacing.length, 85, `group.css 應恰有 85 條間距宣告，掃到 ${found.spacing.length} 條`)
  assert.deepEqual(found.font.map(d => d.value), ['13px', '14px', '14px', '13px', '12px', '14px', '11px', '14px', '12px', '12px', '12px', '11px', '14px', '13px', '10px', '12px', 'var(--fs-1)', 'inherit', 'inherit', '16px', '16px', '12px', '12px', '12px', '14px', '.92em', '14px', '12px', '11px', '10px', '12px', '14px', '12px', '12px', '11px', 'inherit', '11px', '13px'], 'group 字級值恰釘實測 38 值，改值或新增都要更新守門')
  assert.deepEqual(found.px.map(d => d.px), ['13px', '14px', '14px', '13px', '12px', '14px', '11px', '14px', '12px', '12px', '12px', '11px', '14px', '13px', '10px', '12px', '16px', '16px', '12px', '12px', '12px', '14px', '14px', '12px', '11px', '10px', '12px', '14px', '12px', '12px', '11px', '11px', '13px'], '字級寫死 px 恰 33 處，新增寫死要改 var(--fs-1)～var(--fs-4)（畫面規範第五節）')
  assert.deepEqual(found.exact.map(d => d.px), ['14px', '14px', '12px', '14px', '14px', '12px', '12px', '12px', '14px', '12px', '16px', '16px', '12px', '12px', '12px', '14px', '14px', '12px', '12px', '14px', '12px', '12px'], '等於字級 token 值的寫死恰 22 處')
  assert.equal(found.tokenUses, 1, `字級 token 用處恰 1，掃到 ${found.tokenUses} 處`)
  assert.deepEqual(found.spacingPx.map(d => d.px), ['0px', '14px', '10px', '10px', '14px', '7px', '9px', '6px', '6px', '6px', '10px', '2px', '5px', '14px', '6px', '1px', '6px', '5px', '6px', '1px', '6px', '6px', '6px', '2px', '10px', '6px', '2px', '2px', '3px', '5px', '1px', '3px', '30px', '7px', '9px', '2px', '3px', '3px', '5px', '9px', '2px', '5px', '5px', '6px', '10px', '10px', '5px', '7px', '5px', '5px', '2px', '6px', '2px', '7px', '6px', '6px', '14px'], '間距寫死 px 恰 57 處')
  assert.deepEqual(fontVarRefs(css), ['--fs-1'], 'group 字級宣告恰引用 --fs-1，新增引用只准 var(--fs-1)～var(--fs-4) 並更新守門')
  assert.deepEqual(fontVarRefs('.a{font-size:var(--brand-size)}'), ['--brand-size'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--fs-5)}'), ['--fs-5'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--sp-5,99px)}'), ['--sp-5'])
  assert.deepEqual(fontVarRefs('.a{--x:var(--sp-5);font-size:var(--x)}'), ['--x'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--fs\\-3)}'), ['--fs-3'])
  assert.deepEqual(fontVarRefs('.a{font-size:xvar(--brand-size)}'), [])
  const bannedDecl = /@(?:import|namespace)\b|(?:^|[;{])[ \t\n\r\f]*(?:zoom|all|size-adjust|font-size-adjust|scale|initial-letter)[ \t\n\r\f]*:/i
  assert.doesNotMatch(maskCommentsAndStrings(css), bannedDecl, 'group.css 不准 @import 外部樣式、zoom／all 重置／size-adjust／font-size-adjust／scale／initial-letter 縮放文字，這些不在字級掃描白名單內')
  assert.doesNotMatch(maskCommentsAndStrings(read('ui/themes/base/kit.css')), /@import\b/i, 'kit.css 不准 @import 外部樣式掏空 token 前提')
  for (const bad of ['@import "data:text/css,:root%7B--fs-3:99px%7D";', '@namespace url(http://example.com/);', ':root{zoom:2}', '.a{all:unset}', '@font-face{size-adjust:200%}', '.a{font-size-adjust:2}', '.a{scale:2}', '.a{initial-letter:3}']) assert.match(maskCommentsAndStrings(bad), bannedDecl, bad)
  assert.doesNotMatch(maskCommentsAndStrings('.a{content:"zoom:2;all:unset"}'), bannedDecl, '字串裡的文字不誤殺')
  assert.deepEqual([...maskCommentsAndStrings(css).matchAll(/line-height[ \t\n\r\f]*:([^;}]+)/gi)].map(m => m[1].trim()), ['1.55', '1.4', '1.5', '1', '1.5', '15px', '1.5', '1.5', '1'], 'line-height 恰釘實測九值，改值或新增都要更新守門')
  assert.doesNotMatch(maskCommentsAndStrings(css), /(?:^|[;{])[ \t\n\r\f]*(?:letter-spacing|word-spacing|border-spacing|text-indent)[ \t\n\r\f]*:/i, 'group.css 目前無 letter-spacing／word-spacing／border-spacing／text-indent，新增要在同一張 PR 更新守門'); assert.deepEqual([...maskCommentsAndStrings(css).matchAll(/(?:^|[;{])[ \t\n\r\f]*(?:-webkit-)?transform[ \t\n\r\f]*:([^;}]+)/gi)].map(m => m[1].trim()), ['translateX(-50%)'], 'transform 恰釘置中平移一處，scale 縮放文字要在同一張 PR 更新守門')
  assert.deepEqual(found.font.filter(d => !fontValueOk(d)), [], 'group 字級宣告形狀只准實測 10px／11px／12px／13px／14px／16px／.92em、var(--fs-1)～var(--fs-4)（備援只准 token 值 px 或同白名單 var）或 inherit，calc 放大與 rem／%／pt 等尺度外單位都算寫死')
  for (const bad of ['calc(var(--fs-3)*2)', '2rem', '150%', '12pt', '15px', '18px', '9px', 'large', 'attr(data-size)', 'var(--fs-3,calc(99px))', 'min(var(--fs-3),99px)', 'var(--brand-size)', 'var(--fs-3,999px)', 'var(--fs-3,var(--fs-2,999px))', 'initial', 'unset', 'revert-layer', '1em', '.5em', '92%']) {
    assert.equal(fontValueOk({ prop: 'font-size', value: bad }), false, bad + ' 不在字級尺度內')
  }
  for (const good of ['10px', '13px', '16px', '.92em', 'var(--fs-1)', 'var(--fs-2,12px)', 'var(--fs-3,var(--fs-2,12px))', 'inherit']) assert.equal(fontValueOk({ prop: 'font-size', value: good }), true, good)
  assert.equal(ruleBindings(css).length, 130, 'group.css 規則恰 130 條')
  assert.equal(ruleBindingsDigest(css), 'd721b5561303dd615d17af1c79c89ac5b5288ae1c3d16a2bd79693b2400192de', 'group.css 宣告連選擇器與 at-rule 上下文綁定恰釘（sha256 of JSON.stringify(ruleBindings(css))），改選擇器、宣告搬家或整段包 @media／@layer 都要更新守門')
  assert.notDeepEqual(ruleBindings('.a{font-size:13px}'), ruleBindings('@media print{.a{font-size:13px}}'), '整段包 @media 算上下文改變')
  assert.notDeepEqual(ruleBindings('.a{font-size:13px}'), ruleBindings('@layer x{.a{font-size:13px}}'), '整段包 @layer 算上下文改變')
  assert.deepEqual(ruleBindings('/* .x{} */ .a[title="{}"]{font-size:13px}'), ['.a[title="{}"]{font-size:13px}'], '註釋與字串裡的大括號不算規則')
  assert.notDeepEqual(ruleBindings('.a{font-size:13px}.b{color:red}'), ruleBindings('.a{color:red}.b{font-size:13px}'), '字級宣告搬到相鄰選擇器算綁定改變')
  assert.deepEqual(ruleBindings('@namespace url(http://example.com/); .a{font-size:13px}'), ['@namespace url(http://example.com/)', '.a{font-size:13px}'], '分號結尾的 @namespace 要進綁定清單')
  assert.notDeepEqual(ruleBindings('.a .b{font-size:13px}'), ruleBindings('.a/**/.b{font-size:13px}'), '註釋不產生空白，後代與複合選擇器要分得出來')
  assert.notDeepEqual(ruleBindings('[class="a  b"]{font-size:13px}'), ruleBindings('[class="a b"]{font-size:13px}'), '字串內空白不壓縮')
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

test('#2105 載入 group 的頁面都有以啟用中的 link 載入定義 token 的 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => sheetLive(`pages/${f}`, read(`ui/pages/${f}`), 'themes/base/group.css')).sort()
  assert.deepEqual(loading, ['chat/chat.html', 'liff/liff.html', 'list/list.html'], '載入 group.css 的頁面清單變了，新增頁面要確認有載入 kit.css 並更新這支守門')
  const referencing = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => /\.(?:html|htm|css|mjs|js|cjs|json|svg|xml)$/i.test(f) && referencesSheet(read(`ui/${f}`), 'group')).sort()
  assert.deepEqual(referencing, ['pages/chat/chat.html', 'pages/liff/liff.html', 'pages/list/list.html', 'themes/shared/skin-common.css'], '提到 group.css 的 ui 檔（HTML／CSS／JS／SVG 等，含 @import／preload／pages 外／註釋提及）恰為載入三頁與 skin-common 註釋，新增引用要確認 kit.css 並更新守門')
  for (const sneaky of ['<link rel="stylesheet" href="themes/base/group&#46;css">', '<link rel="stylesheet" href="themes/base/group&period;css">', '<link rel="stylesheet" href="themes/base/group&#x2e;css">', '<link rel="stylesheet" href="themes&#47;base&#47;group.css">', '<!-- --!><link rel="stylesheet" href="themes/base/group.css">', '<!-- group.css -->', '<style>@import "themes/base/group\\.css";</style>', '<link rel="stylesheet" href="themes/base/group%2ecss">', '<link rel="stylesheet" href="themes/base/gro\tup.css">', "const href = 'themes/base/group\\u002ecss'", '<link rel="stylesheet" href="themes/base/group&percnt;2ecss">', '<link rel="stylesheet" href="themes/base/%67roup.css">', "const href = 'themes/base/group\\x2ecss'", "const href = 'themes/base/group' + '.css'", 'const href = "themes/base/group." + "css"', "const href = `themes/base/group${'.css'}`", "const href = `${'themes/base/group'}.css`", String.raw`const href = 'themes/base/\147roup.css'`, "const href = 'themes/base/gro' + 'up.css'", 'const href = "themes/base/group" + ".css"', "const href = 'themes/base/group'/*c*/ + '.css'", "const href = ('themes/base/group') + ('.css')", "const href = 'themes/base/group'.concat('.css')", "const href = ['themes/base/group', '.css'].join('')", "let href = 'themes/base/group'; href += '.css'", "const href = 'themes/base/gro\\\nup.css'", "const href = ('themes/base/group') + '.css'", "const a = 'themes/base/group'; const href = a + '.css'", "const href = ['themes/base/group', 'css'].join('.')", "const href = String.fromCharCode(103, 114, 111, 117, 112, 46, 99, 115, 115)", "const href = atob('dGhlbWVzL2Jhc2UvZ3JvdXAuY3Nz')", String.raw`const href = 'themes/base/group\56css'`, "const o = { a: 'group' }; const href = o.a + '.css'", "const o = { a: 'group.css' }; const href = o['a']", "const [a] = ['group']; const href = a + '.css'", "const { a } = { a: 'group' }; const href = a + '.css'", "const { a: b } = { a: 'group.css' }; const href = b", "const href = 'group'.concat(...['.css'])", "const href = 'group'.padEnd(9, '.css')", "const href = (() => 'group')() + '.css'", "const href = (true ? 'group' : 'x') + '.css'", "const href = (false ? 'x' : 'group.css')", "const e = '.css'; const href = 'themes/base/group'.concat(e)", "let href = 'themes/base/group'; const e = '.css'; href += e", "const a = 'gro'; const b = 'up.css'; const href = 'themes/base/' + a + b", "const href = String.fromCodePoint(103, 114, 111, 117, 112, 46, 99, 115, 115)", "const href = 'groupXcss'.replace(/X/, '.')", "const href = [...'ssc.puorg'].reverse().join('')"]) assert.equal(referencesSheet(sneaky, 'group'), true, sneaky)
  for (const innocent of ['groupcss', 'group&#38;#46;css', 'group.cssx'.slice(0, 8)]) assert.equal(referencesSheet(innocent, 'group'), false, innocent)
  for (const f of loading) {
    const html = read(`ui/pages/${f}`)
    assert.equal(redefinesToken(html), false, `${f} 頁面內不准重定義字級／間距 token（style 區塊／inline style／實體與跳脫寫法都算）`)
    assert.equal(pageFontOverride(html), false, `${f} 頁面內不准以 style 區塊／inline script 覆寫字級或停用 kit.css`)
    assert.doesNotMatch(htmlScanText(html), /content-security-policy/i, `${f} 有 CSP meta 時 kit.css 是否被擋要人工確認並更新守門`)
    assert.doesNotMatch(htmlScanText(html), /<link[^>]*\btitle\s*=/i, `${f} 的 stylesheet link 帶 title 會進 titled set、kit.css 可能不套用，要更新守門`)
  }
  assert.deepEqual(pageInventory(read('ui/pages/chat/chat.html')), {"links":["../../themes/base/style.css","../../themes/base/shared-look.css","../../themes/aero/aero.css","../../parts/style-shell.css","../../parts/style-chat-media.css","../../parts/style-settings.css","../../parts/ask-box.css","../../themes/base/kit.css","../../themes/base/group.css","../../themes/shared/skin-common.css","../../themes/modern/modern.css","../../themes/line/line.css"],"scripts":["../../themes/skin-boot.js","../../vendor/vue.global.prod.js","chat.js"],"styles":0,"inlineScripts":0,"events":0,"styleAttrs":0,"metas":[["utf-8",null],["viewport","width=device-width,initial-scale=1"]],"fontTags":[],"attrsDigest":"4606a88b2bb0c0129a6c86db44a2da0d24265a00409e22387f0cff0689014568"}, 'chat 頁 link／script 清單恰釘，新增外部或 data: 樣式表、style 區塊、inline script 都要更新守門')
  assert.deepEqual(pageInventory(read('ui/pages/list/list.html')), {"links":["../../themes/base/style.css","../../themes/base/shared-look.css","../../themes/aero/aero.css","../../parts/style-shell.css","../../parts/sheet-drawer.css","../../parts/style-chat-media.css","../../parts/style-settings.css","../../parts/parts.css","../../parts/about-panel.css","../../parts/update-panel.css","../../parts/account-card.css","../../parts/quota-wall.css","../../parts/ask-box.css","../../parts/choice-card.css","../../parts/launch-stage.css","../../parts/relogin-drawer.css","../../parts/voice-screen.css","../../themes/base/kit.css","../../themes/base/mobile.css","../../themes/base/mobile-page.css","../../themes/base/group.css","../../themes/shared/skin-common.css","../../themes/modern/modern.css","../../themes/line/line.css"],"scripts":["../../themes/skin-boot.js","../../vendor/vue.global.prod.js","list.js"],"styles":0,"inlineScripts":0,"events":0,"styleAttrs":0,"metas":[["utf-8",null],["viewport","width=device-width,initial-scale=1"]],"fontTags":["small","pre","h2","small","small","small","small","small","small"],"attrsDigest":"057efbcec3699c9b591fae5e4740f840f94dd2252c3c396aafdc7f6eb0e87c8a"}, 'list 頁 link／script 清單恰釘，新增外部或 data: 樣式表、style 區塊、inline script 都要更新守門')
  for (const sneaky of ['<script>el.style.setProperty(\'--fs-3\', \'99px\')</script>', "<script>el.style['setProperty']('--sp-2', '99px')</script>", "<script>const s = el.style; s.cssText = '--fs' + '-3:99px'</script>", "<script>el.style['cssText'] = 'font-size:99px'</script>", "<script>el.style.fontSize = '99px'</script>", '<style>*{font-size:99px!important}</style>', '<style>[data-x]{font-size:99px}</style>', '<script>kitLink.disabled = true</script>', "<script>document.querySelector('link').remove()</script>", '<script>document.adoptedStyleSheets = [sheet]</script>', '<div style="font-size:99px!important"></div>', '<div style="font:99px sans-serif"></div>', '<body style="font-size&#58;99px">', '<body onload="Object.assign(document.body.style, {fontSize: \'99px\'})">', '<body onload="const l = document.createElement(\'link\'); l.href = \'https://evil.example/x.css\'">', '<body onload="document.querySelector(\'link\').disabled = !!1">', '<body onload="const p = document.body.style.setProperty.bind(document.body.style); p(\'--fs-3\', \'99px\')">', '<body onload="document.body.setAttribute(\'style\', \'font-size:99px\')">', '<body onload="const l = document.querySelector(\'link\'); l.remove()">', '<div/style="zoom:2"></div>', '<div onfocusin="Reflect.set(document.body.style, \'fontSize\', \'99px\')"></div>', '<div onfocusin="document.querySelector(\'link\').toggleAttribute(\'disabled\', true)"></div>', '<div onfocusin="document.head.innerHTML += \'<li\' + \'nk rel=stylesheet href=https://evil.example/x.css>\'"></div>', '<svg><text><animate attributeName="font-size" values="99px" fill="freeze"/></text></svg>']) assert.equal(pageFontOverride(sneaky), true, sneaky)
  for (const sneaky of ['<link rel="stylesheet" href="data:text/css,:root{--fs-3%3A99px}">', '<div style="--fs%2d3%3A99px"></div>', "<script>el.style.setProperty('--fs-3', '99px')</script>", "<script>el.style.cssText = '--sp' + '-2:99px'</script>"]) assert.equal(redefinesToken(sneaky), true, sneaky)
  assert.equal(pageInventory('<link rel="stylesheet" href="https://evil.example/x.css">').links.length, 1, '外部 https 樣式表要進 link 清單、與恰釘清單不符就紅')
  assert.equal(pageInventory('<script>alert(1)</script>').inlineScripts, 1, 'inline script 要進清單')
  assert.equal(pageInventory('<script src="x.js">alert(1)</script>').inlineScripts, 1, '帶 src 又有內容的 script 算 inline')
  assert.equal(pageInventory('<body onload="x()">').events, 1, '事件屬性要進清單')
  assert.equal(pageInventory('<div style="color:red"></div>').styleAttrs, 1, 'inline style 屬性要進清單')
  assert.equal(pageInventory('<div onfocusin="x()"></div>').events, 1, '有限列舉外的事件屬性也要進清單')
  assert.equal(pageInventory('<div/style="color:red"></div>').styleAttrs, 1, '斜線分隔的 style 屬性也要進清單')
  assert.deepEqual(pageInventory('<meta name="viewport" content="width=device-width, initial-scale=3">').metas, [['viewport', 'width=device-width, initial-scale=3']], 'viewport meta 要進清單')
  assert.deepEqual(pageInventory('<font size="7">x</font><pre>x</pre><tt>x</tt>').fontTags, ['font', 'pre', 'tt'], 'UA 字級標籤要進清單')
  assert.notEqual(pageInventory('<html class="m-body">').attrsDigest, pageInventory('<html>').attrsDigest, '根元素加 class 要改 attrsDigest'); for (const f of ['pages/chat/chat.js', 'pages/list/list.js', 'themes/skin-boot.js']) assert.equal(redefinesToken(read(`ui/${f}`)), false, `${f} 是載入頁釘住的 script，內容不准重定義字級／間距 token（setProperty／cssText 都算）`)
  for (const f of loading) {
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--fs-1)～var(--fs-4) 卻沒以 link href 載入 kit.css`)
    assert.ok(sheetLive(`pages/${f}`, read(`ui/pages/${f}`), 'themes/base/kit.css'), `${f} 的 kit.css 連結要是啟用中的 stylesheet（rel 含 stylesheet 且非 alternate、無 disabled、media 缺省或 all／screen、href 解析後恰為 themes/base/kit.css）`)
  }
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base/./group.css">', 'themes/base/group.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes&#47;base/group.css">', 'themes/base/group.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<!-- <link rel="stylesheet" href="../../themes/base/group.css"> -->', 'themes/base/group.css'), false)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base/group.css.evil">', 'themes/base/group.css'), false)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base/group.css" href="../../themes/base/kit.css">', 'themes/base/kit.css'), false, '重複 href 瀏覽器只取第一個，後面藏的 kit.css 不算載入')
  for (const sneaky of ['<div style="--fs&#45;3:99px"></div>', '<div style="--fs-3&#58;99px"></div>', '<div style="--sp&#45;2:99px"></div>', '<style>:root{--fs\\-3:99px}</style>', '<style>@property --fs-3{syntax:"*";inherits:false}</style>', '<div style="--fs-3 :99px"></div>', '<div style="--fs-3/**/:99px"></div>', '<style>@property/**/--fs-3{syntax:"*";inherits:false}</style>', '<div style="--fs\\2d\r\n3:99px"></div>']) assert.equal(redefinesToken(sneaky), true, sneaky)
  for (const innocent of ['<div style="--fs-33:99px"></div>', '<div style="--FS-3:99px"></div>', '<p>var(--fs-3)</p>']) assert.equal(redefinesToken(innocent), false, innocent)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" integrity="sha256-invalid" href="../../themes/base/kit.css">', 'themes/base/kit.css'), false, 'integrity 不符的 kit.css 瀏覽器封鎖套用，不算載入')
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" media="all and (max-width:1px)" href="../../themes/base/kit.css">', 'themes/base/kit.css'), false, '條件 media 的 kit.css 不算常時載入')
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" media="screen and (prefers-color-scheme:dark)" href="../../themes/base/kit.css">', 'themes/base/kit.css'), false, '條件 media 的 kit.css 不算常時載入')
  for (const fake of ['<link rel="stylesheet" media="not all" href="../../themes/base/kit.css">', '<link rel="alternate stylesheet" href="../../themes/base/kit.css">', '<link rel="preload" href="../../themes/base/kit.css">', '<link rel="stylesheet" disabled href="../../themes/base/kit.css">', '<link rel="stylesheet" href="../../evil/themes/base/kit.css">', '<link rel="stylesheet" type="text/plain" href="../../themes/base/kit.css">', '<script>const s = "<link rel=stylesheet href=../../themes/base/kit.css>"</script>', '<textarea><link rel="stylesheet" href="../../themes/base/kit.css"></textarea>', '<div title="<link rel=stylesheet href=../../themes/base/kit.css>"></div>', '<noscript><link rel="stylesheet" href="../../themes/base/kit.css"></noscript>', '<script><link rel="stylesheet" href="../../themes/base/kit.css">', '<script><link rel="stylesheet" href="../../themes/base/kit.css"></script/>', '<textarea><link rel="stylesheet" href="../../themes/base/kit.css">', '<plaintext><link rel="stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" href="themes/base/kit.css"><base href="../../">', '<base href=""><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<base href><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<base href=" "><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<script><base href="../../"></script><link rel="stylesheet" href="themes/base/kit.css">', '<plaintext/><link rel="stylesheet" href="../../themes/base/kit.css">', '<script/><link rel="stylesheet" href="../../themes/base/kit.css">', '<link-x rel="stylesheet" href="../../themes/base/kit.css">', '<base-x href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<template><template></template><link rel="stylesheet" href="../../themes/base/kit.css"></template>', '<svg><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<math><link rel="stylesheet" href="../../themes/base/kit.css"></math>', '<svg><svg></svg><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<svg><![CDATA[</svg>]]><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<svg><base href="../../"></svg><link rel="stylesheet" href="themes/base/kit.css">', '<math><base href="../../"></math><link rel="stylesheet" href="themes/base/kit.css">', '<template><base href="../../"></template><link rel="stylesheet" href="themes/base/kit.css">', '<?<link rel="stylesheet" href="../../themes/base/kit.css">>', '<![CDATA[<link rel="stylesheet" href="../../themes/base/kit.css">]]>', '<!x <link rel="stylesheet" href="../../themes/base/kit.css">>', '<script><!--<script></script><link rel="stylesheet" href="../../themes/base/kit.css">--></script>', '<link rel="stylesheet\u00A0" href="../../themes/base/kit.css">', '<link rel="\u00A0stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" type="text/css\u00A0" href="../../themes/base/kit.css">', '<link rel="stylesheet" media="screen\u00A0" href="../../themes/base/kit.css">', '<link rel="stylesheet" href="\u00A0../../themes/base/kit.css">', '<select><link rel="stylesheet" href="../../themes/base/kit.css"></select>', '<frameset><link rel="stylesheet" href="../../themes/base/kit.css"></frameset>', '<link rel="stylesheet" title=" href=../../themes/base/kit.css ">', '<svg foo=bar/><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<template/><link rel="stylesheet" href="../../themes/base/kit.css"></template>', '<template><?</template><link rel="stylesheet" href="../../themes/base/kit.css"></template>', '<svg><!--</svg>--><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<template><![CDATA[</template>]]><link rel="stylesheet" href="../../themes/base/kit.css"></template>', '<script><!--<script><script></script><link rel="stylesheet" href="../../themes/base/kit.css">--></script>', '<link rel="stylesheet\v" href="../../themes/base/kit.css">', '<link rel="stylesheet" href="../../themes&#38;#47;base/kit.css">', '<link rel="stylesheet" href="&#x110000;../../themes/base/kit.css">', '<link rel="stylesheet" href="&#0;../../themes/base/kit.css">', '<base href="\u00A0../../"><link rel="stylesheet" href="themes/base/kit.css">', '<link rel="stylesheet" =href="../../themes/base/kit.css">', '<link rel="preload" rel="stylesheet" href="../../themes/base/kit.css">', '<title><link rel="stylesheet" href="../../themes/base/kit.css"></title>', '<style><link rel="stylesheet" href="../../themes/base/kit.css"></style>', '<xmp><link rel="stylesheet" href="../../themes/base/kit.css"></xmp>', '<iframe><link rel="stylesheet" href="../../themes/base/kit.css"></iframe>', '<template><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><link rel="stylesheet" href="../../themes/base/kit.css">', '<select><link rel="stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet&#38;Tab;" href="../../themes/base/kit.css">', '<link rel="stylesheet&tab;" href="../../themes/base/kit.css">', '<!DOCTYPE html SYSTEM "><link rel=stylesheet href=../../themes/base/kit.css>">', '<svg><script><!--</script></svg>--><link rel="stylesheet" href="../../themes/base/kit.css"></script>', '<svg><style><![CDATA[</style></svg>]]><link rel="stylesheet" href="../../themes/base/kit.css"></style>', '<svg><template><script>"</template></svg>"</script><link rel="stylesheet" href="../../themes/base/kit.css">', '<math><annotation-xml><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>', '<svg><foreignObject><template><link rel="stylesheet" href="../../themes/base/kit.css"></template></foreignObject></svg>']) {
    assert.equal(sheetLive('pages/list/list.html', fake, 'themes/base/kit.css'), false, fake)
  }
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" type="text/css" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href=" ../../themes/base/group.css ">', 'themes/base/group.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="..\\..\\themes\\base\\group.css">', 'themes/base/group.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="%2e%2e/%2e%2e/themes/base/group.css">', 'themes/base/group.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="styleshee&#116;" href="../../themes/base/group.css">', 'themes/base/group.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<base href="../../"><link rel="stylesheet" href="themes/base/group.css">', 'themes/base/group.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<base href="https://evil.example/"><link rel="stylesheet" href="themes/base/kit.css">', 'themes/base/kit.css'), false)
  assert.equal(sheetLive('pages/list/list.html', '<script>1</script/><link rel="stylesheet" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true, '</script/> 是 raw text 的合適結束標籤，之後的真 link 要算載入')
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base/group.css"><plaintext>', 'themes/base/group.css'), true, 'plaintext 之前的真 link 要算載入')
  assert.equal(sheetLive('pages/list/list.html', '<base target="_blank"><base href="../../"><link rel="stylesheet" href="themes/base/group.css">', 'themes/base/group.css'), true, '沒 href 的 base 不算，要認第一個帶 href 的')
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
  const text = read('test/ui/token-font-group-2105.test.mjs')
  assert.doesNotMatch(text, /\.includes\(\s*['"]themes\/base\/kit\.css['"]\s*\)/, 'group 守門不准用字串包含判定 kit.css 載入')
  assert.equal(Object.isFrozen(FS_TOKENS), true, 'FS_TOKENS 要凍結，不准改值繞過 token 前提')
  assert.equal(Object.isFrozen(FS_ROOT_TOKENS), true, 'FS_ROOT_TOKENS 要凍結，不准改值繞過 token 前提')
  assert.deepEqual(FS_TOKENS, { '--fs-1': '12px', '--fs-2': '14px', '--fs-3': '16px', '--fs-4': '18px' })
  assert.deepEqual(FS_ROOT_TOKENS, { '--fs-1': '11px', '--fs-2': '12px', '--fs-3': '14px', '--fs-4': '16px' })
  assert.equal(Object.isFrozen(SP_TOKENS), true, 'SP_TOKENS 要凍結，不准改值繞過間距 token 前提')
  assert.deepEqual(SP_TOKENS, { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' })
  assert.throws(() => { FS_TOKENS['--fs-3'] = '9px' }, TypeError, '改 FS_TOKENS 的值要丟錯')
  assert.equal(FS_TOKENS['--fs-3'], '16px')
  const exactImports = SCANNER_IMPORT + '\n' + KIT_IMPORT + '\n' + SHEET_IMPORT + '\n' + GUARD_IMPORT + '\n' + SPACING_IMPORT + '\n' + PAGE_IMPORT
  assert.deepEqual(importViolations(text), [], 'group 守門要完整匯入共用掃描器、loadsKitCss 與 sheetLive 且不准本地遮蔽')
  for (const own of ['importViolations']) assert.equal([...text.matchAll(new RegExp('const ' + own + ' =', 'g'))].length, 1, own + ' 在本檔恰定義一次，不准第二份遮蔽')
  const pageHelper = read('test/helpers/token-font-page-2105.mjs')
  for (const own of ['decodeHtmlRefs', 'decodeCssEscapes', 'htmlScanText', 'normalizeJsConcat', 'referencesSheet', 'redefinesToken', 'pageFontOverride', 'pageInventory', 'ruleBindings', 'ruleBindingsDigest', 'kitScopeDefs', 'fontVarRefs', 'fontValueOk']) assert.equal([...pageHelper.matchAll(new RegExp('export const ' + own + ' =', 'g'))].length, 1, own + ' 在共用 helper 恰定義一次'); assert.ok(pageHelper.includes("import { cssEscapeDecode, cssUnescape } from './js-import-guard-2105.mjs'"), 'token-font-page helper 要走共用 cssUnescape 出口'); assert.ok(pageHelper.includes('cssUnescape(d.value)'), 'fontVarRefs 要呼叫共用 cssUnescape'); assert.ok(!pageHelper.includes('d.value.replace'), 'fontVarRefs 不准自帶 inline cssUnescape 副本')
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
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive', 'pageFontOverride']) {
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
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive', 'pageFontOverride']) {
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
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive', 'pageFontOverride']) {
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
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive', 'pageFontOverride']) {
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
    for (const name of ['scanFont', 'loadsKitCss', 'sheetLive', 'pageFontOverride']) for (const make of ltBypasses) {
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
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive', 'pageFontOverride']) for (const value of ['{}', 'function() {}', 'class {}', '() => {}']) for (const sep of ['\n', ' ', '\r', '\u2028']) for (const cont of ["['m'](", '*m(', '`t`(']) {
    const code = 'class C { x = ' + value + sep + cont + name + ') }'
    assert.deepEqual(importViolations(exactImports + '\n' + code), [], '欄位值延續呼叫不誤殺：' + JSON.stringify(code))
  }
})
