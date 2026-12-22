import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'
import { sheetLive } from '../helpers/sheet-live-2105.mjs'
import { TOKENS, customProps, maskCommentsAndStrings, scan, spDefinitions, spacingTokenClasses, usesClass } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { scanRadius } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs, stripCodeComments, stripHtmlComments } from '../helpers/js-import-guard-2105.mjs'
import { decodePct } from '../helpers/const-fold-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const decodeRefs = text => decodePct(text.replace(/['"`]\s*\+\s*['"`]/g, '').replace(/\batob\(\s*['"`]([A-Za-z0-9+/=]+)['"`]\s*\)/g, (_, b64) => { try { return Buffer.from(b64, 'base64').toString('latin1') } catch { return _ } }).replace(/(?:String\.)?fromCharCode\(\s*([0-9,\s]+)\)/g, (_, nums) => nums.split(',').map(n => String.fromCharCode(Number(n.trim()))).join('')).replace(/['"`]([^'"`]+)['"`]\s*\.\s*split\(\s*(['"`])\2\s*\)\s*\.\s*reverse\(\)\s*\.\s*join\(\s*(['"`])\3\s*\)/g, (_, str) => [...str].reverse().join(''))).replace(/&#x([0-9a-fA-F]+);?/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/&#(\d+);?/g, (_, dec) => String.fromCharCode(Number(dec))).replace(/&hyphen;/gi, '-').replace(/&period;/gi, '.').replace(/&Tab;/g, '\t').replace(/&NewLine;/g, '\n').replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\(.)/g, '$1').replace(/[\t\n\r]/g, '')
const referencesSharedLook = (page, html) => [html, stripHtmlComments(html, s => s), html.replace(/\/\*[\s\S]*?\*\//g, ' ')].some(h => /shared-look\.css/i.test(decodeRefs(h).replace(/\\/g, '/').replace(/['"`+$\s{}]/g, ''))) || sheetLive(page, decodePct(html).replace(/\smedia\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '').replace(/\sdisabled(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?(?=[\s/>])/gi, ''), 'themes/base/shared-look.css')

const SCANNER_IMPORT = "import { TOKENS, customProps, maskCommentsAndStrings, scan, spDefinitions, spacingTokenClasses, usesClass } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'"; const RADIUS_IMPORT = "import { scanRadius } from '../helpers/token-radius-scan-2105.mjs'"
const KIT_IMPORT = "import { loadsKitCss } from '../helpers/kit-css-load.mjs'"; const SHEET_IMPORT = "import { sheetLive } from '../helpers/sheet-live-2105.mjs'"; const GUARD_IMPORT = "import { boundNames, lexJs, stripCodeComments, stripHtmlComments } from '../helpers/js-import-guard-2105.mjs'"; const FOLD_IMPORT = "import { decodePct } from '../helpers/const-fold-2105.mjs'"; const EXACT_IMPORTS = [SCANNER_IMPORT, RADIUS_IMPORT, KIT_IMPORT, SHEET_IMPORT, GUARD_IMPORT, FOLD_IMPORT]
const BANNED_NAMES = ['TOKENS', 'scan', 'spDefinitions', 'spacingTokenClasses', 'usesClass', 'scanRadius', 'radiusDecls', 'RADIUS_TOKENS', 'radiusDefinitions', 'tokenPropertyRegistrations', 'loadsKitCss', 'sheetLive', 'linkTags', 'tagAttrs', 'resolveHref', 'decodeEntities', 'entityChar', 'NAMED_ENTITIES', 'RAW_TEXT', 'BREAKOUT', 'INTEGRATION', 'stripComments', 'maskCommentsAndStrings', 'customProps', 'spacingDecls', 'varSpans', 'hardcodedPx', 'cssTrim', 'boundNames', 'lexJs', 'stripCodeComments', 'stripHtmlComments', 'stripJsComments', 'decodePct']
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
test('#2105 token 前提：kit.css 的間距變數值與畫面規範第五節一致，ui 全樹 CSS、頁面內嵌 style 與 JS setProperty 都不重定義', () => {
  const kit = read('ui/themes/base/kit.css'); const defs = spDefinitions(kit)
  for (const [tokenName, value] of Object.entries(TOKENS)) {
    assert.deepEqual(defs.filter(d => d.token === tokenName).map(d => d.value), [value], `${tokenName} 應在 kit.css 恰定義一次且為 ${value}`)
  }
  const cssFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => /\.css$/i.test(f) && f !== 'themes/base/kit.css')
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 支其他 CSS，守門可能是空的`)
  for (const f of cssFiles) assert.deepEqual(spDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --sp-1～--sp-5`)
  const uiFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')); const pageFiles = uiFiles.filter(f => /\.html$/i.test(f))
  assert.ok(pageFiles.length >= 5, `只掃到 ${pageFiles.length} 支頁面，內嵌 style 前提可能是空的`)
  for (const f of pageFiles) { const text = read(`ui/${f}`); assert.deepEqual(spDefinitions(text), [], `ui/${f} 內嵌 style 不應重定義 --sp-1～--sp-5`); for (const m of text.matchAll(/\bstyle\s*=\s*"([^"]*)"|\bstyle\s*=\s*'([^']*)'/gi)) assert.deepEqual(spDefinitions('.x{' + (m[1] ?? m[2]) + '}'), [], `ui/${f} style 屬性不應重定義 --sp-1～--sp-5`) }
  for (const f of uiFiles.filter(f => /\.(?:mjs|js|html)$/i.test(f))) assert.doesNotMatch(read(`ui/${f}`), /setProperty\(\s*['"`]--sp-[1-5]['"`]/, `ui/${f} 不應用 setProperty 重定義 --sp-1～--sp-5`)
  assert.equal(spDefinitions(':root{--sp-2:8px;--sp-2:9px}').length, 2); assert.deepEqual(spDefinitions('/* --sp-2:9px */ .a{padding:var(--sp-2)}'), [])
  assert.deepEqual(spDefinitions('@property --sp-2{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('@property --sp-2{syntax:"<length>";inherits:false;initial-value:8px;initial-value:9px}'), [{ token: '--sp-2', value: '8px' }, { token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('/* @property --sp-2{initial-value:9px} */ .a{padding:var(--sp-2)}'), []); assert.deepEqual(spDefinitions('.a{content:"/*"} :root{--sp-2:9px} .b{content:"*/"}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions(".a{content:'/*'} @property --sp-2{initial-value:9px} .b{content:'*/'}"), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('/* " */ :root{--sp-2:9px} /* \' */'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('.a{content:";--sp-2:9px"}'), []); assert.deepEqual(spDefinitions('.a{background:url(/*)} :root{--sp-2:9px} .b{background:url(*/)}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions(':root{--sp\\-2:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('@property --sp\\-2{initial\\-value:9px}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('@property/**/--sp-2{initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('\uFEFF@property --sp-2{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('<!--@property --sp-2{syntax:"<length>";inherits:false;initial-value:9px}-->'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('.x{} --> @property --sp-2{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('.a{content:"<!-- @property --sp-2{initial-value:9px} -->"}'), []); assert.deepEqual(spDefinitions('/* <!-- --> */ @property --sp-2{initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('@property --sp-2{syntax:"*";inherits:false}'), [{ token: '--sp-2', value: '' }], '無 initial-value 的 @property 註冊會掏空間距 token，算重定義'); assert.deepEqual(spDefinitions('@property --sp\\-2{syntax:"*";inherits:false}'), [{ token: '--sp-2', value: '' }], '跳脫寫法的無 initial-value @property 註冊也算重定義'); assert.deepEqual(spDefinitions('@property --sp-2é{syntax:"*";inherits:false}'), [], '非 ASCII 後綴是不同名字，不誤殺'); assert.deepEqual(spDefinitions('/* @property --sp-2{syntax:"*";inherits:false} */ .a{padding:var(--sp-2)}'), [], '註釋裡的假註冊不算重定義')
})

test('#2105 shared-look 間距：宣告數恰釘 0 條、等於 token 值的寫死 px 歸零、token 用處恰 0 處、剩餘寫死 px 恰為實測零處，新增或換值要在同一張 PR 更新守門', () => {
  const found = scan(read('ui/themes/base/shared-look.css'))
  assert.equal(found.decls.length, 0, `shared-look.css 間距宣告應恰為實測 0 條，掃到 ${found.decls.length} 條，新增宣告（scroll 間距、非 px 單位都算）要在同一張 PR 更新這支守門`); assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.deepEqual(found.decls, [], 'shared-look.css 間距宣告應恰為實測零條，新增或換值都要在同一張 PR 更新這支守門')
  assert.equal(found.tokenUses, 0, `間距 token 用處應恰為實測 0 處，掃到 ${found.tokenUses} 處，遷移或新增要在同一張 PR 更新這支守門`)
  assert.deepEqual(found.px.map(d => d.px), [], 'shared-look.css 間距寫死 px 應恰為實測零處，換值或新增都要在同一張 PR 更新這支守門')
  assert.doesNotMatch(maskCommentsAndStrings(read('ui/themes/base/shared-look.css')), /@import(?![\w-])/i, 'shared-look.css 不應以 @import 帶入未掃的樣式，新增要在同一張 PR 更新這支守門')
  assert.deepEqual([...customProps(read('ui/themes/base/shared-look.css')).entries()], [['--glass-top',['#8fbfec']],['--glass-bottom',['#c3def6']],['--glass-edge',['rgba(255,255,255,.85)']],['--title-fg',['#0b2a4a']],['--panel',['#ffffff']],['--panel-soft',['#eef5fc']],['--panel-head',['#dcebfa']],['--line',['#bcd2e8']],['--fg',['#1d2733']],['--muted',['#5b6d80']],['--link',['#0b5fb3']],['--online',['#3cb521']],['--accent',['#1f7ad6']],['--msg-st-muted',['#8a97a8']],['--msg-st-read',['#1f7ad6']],['--usage-menu-bg',['#d6e8fb']],['--usage-ok',['#2f9a1a']],['--usage-ok-trk',['#d3e8cc']],['--usage-warn',['#d98c00']],['--usage-warn-trk',['#f8e2b8']],['--usage-bad',['#c9302b']],['--usage-bad-trk',['#f2cdcb']],['--usage-hot-bg',['#fbe8c6']],['--usage-skel',['#cfdbe8']],['--usage-bar-bg',['linear-gradient(#f6faff,#e2edf9)']],['--usage-btn-bg',['linear-gradient(#fdfeff 0 45%,#dfeaf6 50%,#eaf2fb)']],['--usage-btn-bd',['#7a9ec4']],['--usage-btn-fg',['#0b2a4a']],['--usage-btnw-bg',['linear-gradient(#fff7e0 0 45%,#fbe3a8 50%,#fdecc2)']],['--usage-btnw-bd',['#c98a12']],['--usage-btnw-fg',['#5a3a00']],['--usage-btno-bg',['#eef1f5']],['--usage-btno-bd',['#b9c4d0']],['--usage-btno-fg',['#6f7d8c']]], 'shared-look.css 自訂變數定義應恰為實測 34 處顏色定義（一般定義與 @property initial-value 都算），新增間接間距變數定義或改值（別檔引用也會繞過尺度）要在同一張 PR 更新這支守門')
  const radiusScanSpacing = css => scanRadius(css).spacing.map(d => d.prop)
  assert.deepEqual(radiusScanSpacing(read('ui/themes/base/shared-look.css')), [], 'shared-look.css 共用圓角掃描器認的間距宣告（padding／margin／gap 含廠商前綴、border-spacing、shape-margin 含 -webkit-border-vertical/horizontal-spacing，後兩族與廠商前綴共用間距掃描器不掃）應恰為實測零處，新增要在同一張 PR 更新這支守門')
  assert.deepEqual(radiusScanSpacing('.x{-webkit-padding-start:8px;-moz-margin-start:8px;-WEBKIT-PADDING-END:8px}'), ['-webkit-padding-start', '-moz-margin-start', '-webkit-padding-end'], '廠商前綴間距宣告要被恰釘抓到'); assert.deepEqual(radiusScanSpacing('.x{border-spacing:8px;shape-margin:8px;-webkit-border-vertical-spacing:8px;-webkit-border-horizontal-spacing:8px}'), ['border-spacing', 'shape-margin', '-webkit-border-vertical-spacing', '-webkit-border-horizontal-spacing'], 'border-spacing／shape-margin 家族要被恰釘抓到'); assert.deepEqual(radiusScanSpacing('.x{-\\77 ebkit-padding-start:8px;border-sp\\61 cing:8px;shape-m\\61 rgin:8px;-webkit-border-vertical-sp\\61 cing:8px}'), ['-webkit-padding-start', 'border-spacing', 'shape-margin', '-webkit-border-vertical-spacing'], '跳脫寫法也要被恰釘抓到'); assert.deepEqual(radiusScanSpacing('/* .x{-webkit-padding-start:8px;border-spacing:8px;shape-margin:8px} */ .y{color:red}'), [], '註釋裡的假宣告不算命中')
  assert.deepEqual([...customProps('.a{--pad:8px}').entries()], [['--pad', ['8px']]], '間接間距變數一般定義要被恰釘抓到'); assert.deepEqual([...customProps('@property --pad{initial-value:8px}').entries()], [['--pad', ['8px']]], '間接間距變數以 @property initial-value 定義也要被恰釘抓到'); assert.deepEqual([...customProps('.a{--p\\61 d:8px}').entries()], [['--pad', ['8px']]], '跳脫變數名的間接定義也要被恰釘抓到')
  assert.match(maskCommentsAndStrings('@\\69mport "evil.css";'), /@import(?![\w-])/i, '跳脫 @import 遮罩後要認出'); assert.match(maskCommentsAndStrings('@impor\\74 "evil.css";'), /@import(?![\w-])/i); assert.doesNotMatch(maskCommentsAndStrings('/* @import "evil.css" */ .a{color:red}'), /@import(?![\w-])/i, '註釋裡的假 @import 不算命中')
})

test('#2105 間距掃描規則：只看 padding／margin／gap／grid-gap／scroll 間距，只有真 var(--sp-1)～var(--sp-5) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，屬性與 px 大小寫、小數與科學記號寫法正規化後比對，自訂變數間接寫死追定義、假 var（含標點前綴）不豁免、JS 空白（NBSP／U+2028／U+3000）不算 CSS 空白、`)`／`/` 前置的真 var 照計、巢狀規則 } 後第一條宣告照掃', () => {
  assert.deepEqual(scan('.a{padding:8px 10px;margin-top:4px;gap:6px}').exact.map(d => d.px), ['8px', '4px']); assert.deepEqual(scan('.a{padding:12PX;margin:4.0px;gap:16.00Px;row-gap:24.000pX}').exact.map(d => d.px), ['12PX', '4.0px', '16.00Px', '24.000pX'])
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
  assert.deepEqual(scan('.a{&:hover{color:red} padding:8px}').exact.map(d => d.px), ['8px']); assert.deepEqual(scan('.a{&:hover{} --pad:12px;padding:var(--pad)}').exact.map(d => d.px), ['12px']); assert.deepEqual(spDefinitions('.a{&:hover{} --sp-2:9px}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(scan('.a{padding:.var(--sp-2,12px);margin:#var(--sp-3,8px);gap:!var(--sp-1,4px);row-gap:calc(1px+var(--sp-2,16px))}').exact.map(d => d.px), ['12px', '8px', '4px', '16px'])
  assert.equal(scan('.a{padding:.var(--sp-2);margin:#var(--sp-3);gap:!var(--sp-1);row-gap:calc(1px+var(--sp-2))}').tokenUses, 0); assert.deepEqual(spacingTokenClasses('.a{padding:.var(--sp-2)} .b{margin:#var(--sp-3)} .c{gap:!var(--sp-1)} .d{padding:calc(1px+var(--sp-2))}'), [])
  assert.equal(scan('.a{padding:calc(2*var(--sp-2));margin:var(--x,var(--sp-3,12px))}').tokenUses, 2); assert.deepEqual(scan('.a{padding:calc(2*var(--sp-2,8px));margin:var(--x,var(--sp-3,12px))}').exact, []); assert.deepEqual(spacingTokenClasses('.a{padding:calc(2*var(--sp-2))} .b{margin:var(--x,var(--sp-3))}'), ['a', 'b']);   assert.deepEqual(scan('.a{padding:var(--sp-2\u00a0,12px);margin:var(\u00a0--sp-3,8px);gap:\u00a0var(--sp-1,4px)}').exact.map(d => d.px), ['12px', '8px', '4px']); assert.equal(scan('.a{padding:var(--sp-2\u00a0,12px);margin:var(\u00a0--sp-3,8px);gap:\u00a0var(--sp-1,4px)}').tokenUses, 0); assert.deepEqual(spacingTokenClasses('.a{padding:var(--sp-2\u00a0,12px)} .b{margin:var(\u00a0--sp-3,8px)} .c{gap:\u00a0var(--sp-1,4px)}'), []); assert.deepEqual(scan('.a{--pad:\u00a0var(--sp-2,12px);padding:var(--pad)}').exact.map(d => d.px), ['12px']); assert.deepEqual(scan('.a{padding:var(--sp-2\u2028,12px);margin:var(--sp-3\u3000,8px)}').exact.map(d => d.px), ['12px', '8px']); assert.equal(scan('.a{padding:var(--sp-2\u2028,12px);margin:var(--sp-3\u3000,8px)}').tokenUses, 0); assert.deepEqual(scan('.a{padding:var(\t--sp-2\n,\f12px)}').exact, []); assert.equal(scan('.a{padding:var(\t--sp-2\n,\f12px)}').tokenUses, 1); assert.equal(scan('.a{padding:var(--sp-1)var(--sp-2,12px);margin:calc(16px/var(--sp-2,8px))}').tokenUses, 3); assert.deepEqual(scan('.a{padding:var(--sp-1)var(--sp-2,12px);margin:calc(16px/var(--sp-2,8px))}').exact.map(d => d.px), ['16px']); assert.deepEqual(spacingTokenClasses('.a{padding:var(--sp-1)var(--sp-2)} .b{margin:calc(16px/var(--sp-2))}'), ['a', 'b'])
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
  assert.deepEqual(spacingTokenClasses('.A .B{padding:VAR(--sp-2)} .C{gap:var( --sp-1 )}'), ['A', 'B', 'C'])
  assert.deepEqual(spacingTokenClasses('.a .b{padding:var(--sp-2)} .c{gap:8px} .d,.e{margin:var(--sp-1)} @media (min-width:1px){.f{padding:var(--sp-3)}} /* .g{padding:var(--sp-4)} */'), ['a', 'b', 'd', 'e', 'f'])
  assert.equal(usesClass('location.search', 'search'), false); assert.equal(usesClass('<div class="menu-shared">', 'menu-shared'), true)
  assert.equal(usesClass("querySelector('.menu-shared')", 'menu-shared'), true); assert.equal(usesClass('menu-shared-x x-menu-shared', 'menu-shared'), false)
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
  assert.deepEqual(spacingTokenClasses('.é{padding:var(--sp-2)} .中{margin:var(--sp-3)} .aé中{padding:var(--sp-1)} .É{gap:var(--sp-4)}'), ['é', '中', 'aé中', 'É'])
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
  assert.deepEqual(spacingTokenClasses('.menu\\-shared{padding:var(--sp-2)}'), ['menu-shared'])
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
  assert.deepEqual(spacingTokenClasses('.a[class~="b"]{padding:var(--sp-2)}'), ['a', 'b']); assert.deepEqual(spacingTokenClasses('[class~="a"]{padding:var(--sp-2)} [class~=b]{margin:var(--sp-1)} [class="c d"]{gap:var(--sp-3)} [cl\\61ss~="e"]{padding:var(--sp-2)} [CLASS~="f" i]{margin:var(--sp-4)}'), ['a', 'b', 'c', 'd', 'e', 'f']); assert.deepEqual(spacingTokenClasses('[data-class~="a"]{padding:var(--sp-2)} [class^="b"]{margin:var(--sp-1)}'), []); assert.deepEqual(spacingTokenClasses(':root{--pad:var(--sp-2)} .a{padding:var(--pad)}'), ['a']); assert.deepEqual(spacingTokenClasses(':root{--p1:var(--pad);--pad:var(--sp-2)} .a{padding:var(--p1)}'), ['a']); assert.deepEqual(spacingTokenClasses('.a{padding:var(--x,var(--pad))} :root{--pad:var(--sp-2)}'), ['a']); assert.deepEqual(spacingTokenClasses('.theme{--pad:var(--sp-2)} .a{padding:var(--pad)}'), ['theme', 'a']); assert.deepEqual(spacingTokenClasses(':root{--p1:var(--p2);--p2:var(--p1)} .a{padding:var(--p1)}'), []); assert.deepEqual(spacingTokenClasses('@property --pad{initial-value:var(--sp-2)} .a{padding:var(--pad)}'), ['a']); assert.deepEqual(spacingTokenClasses('.\u0130{padding:var(--sp-2)}'), ['\u0130']); assert.equal(usesClass('<div class="\u0130">', spacingTokenClasses('.\u0130{padding:var(--sp-2)}')[0]), true); assert.equal(usesClass('<div class="a">', spacingTokenClasses('.A{padding:var(--sp-2)}')[0]), true); assert.deepEqual(scan('\uFEFF@property --pad{syntax:"<length>";inherits:false;initial-value:12px} .a{padding:var(--pad)}').exact.map(d => d.px), ['12px']); assert.deepEqual(scan('<!-- @property --pad{syntax:"<length>";inherits:false;initial-value:12px} --> .a{padding:var(--pad)}').exact.map(d => d.px), ['12px']); assert.deepEqual(spacingTokenClasses('\uFEFF.a{padding:var(--sp-2)} <!-- .b{margin:var(--sp-1)} -->'), ['a', 'b']); assert.deepEqual(spacingTokenClasses('[class~="b"i]{padding:var(--sp-2)} [class="c"s]{margin:var(--sp-1)} [class~="d"I]{gap:var(--sp-3)} [svg|class~="e"i]{padding:var(--sp-4)} [class~="f"\\69]{margin:var(--sp-5)} [class~=\'g\'s]{gap:var(--sp-2)}'), ['b', 'c', 'd', 'e', 'f', 'g']); assert.deepEqual(spacingTokenClasses('[class~="b"x]{padding:var(--sp-2)} [class~="c" i x]{margin:var(--sp-1)}'), []); assert.deepEqual(spacingTokenClasses('[|class~=b i]{padding:var(--sp-2)} [|class~=c]{margin:var(--sp-1)} [|class=d s]{gap:var(--sp-3)}'), ['b', 'c', 'd']); assert.deepEqual(spacingTokenClasses('[|data-class~=b]{padding:var(--sp-2)} [||class~=c]{margin:var(--sp-1)} [|class~=d x]{gap:var(--sp-3)}'), []); assert.deepEqual(spacingTokenClasses(':root{--p1:var(--p1,var(--sp-2))} .a{padding:var(--p1)}'), ['a']); assert.deepEqual(spacingTokenClasses(':root{--p1:var(--sp-2);--p1:8px} .a{padding:var(--p1)} :root{--p2:8px;--p2:var(--sp-3)} .b{margin:var(--p2)}'), ['a', 'b']); const dia2105 = (n, leaf) => { let css = `:root{--d0:${leaf}}`; for (let i = 1; i <= n; i++) css += `:root{--d${i}:var(--d${i - 1}) var(--d${i - 1})}`; return css }; const diaStart = Date.now(); assert.deepEqual(spacingTokenClasses(`${dia2105(24, '8px')} .a{padding:var(--d24)}`), []); assert.deepEqual(spacingTokenClasses(`${dia2105(24, 'var(--sp-2)')} .a{padding:var(--d24)}`), ['a']); assert.deepEqual(scan(`${dia2105(24, '8px')} .a{padding:var(--d24)}`).px.map(d => [d.px, d.via]), [['8px', '--d24']]); assert.ok(Date.now() - diaStart < 5000, `菱形定義追蹤太慢：${Date.now() - diaStart}ms`); assert.deepEqual(scan('.a{--pad:8px 8px;padding:var(--pad)}').exact.map(d => d.px), ['8px']); assert.deepEqual(scan('.a{padding:8px 8px}').exact.map(d => d.px), ['8px', '8px'])
})


test('#2105 載入 shared-look 的頁面都有載入定義 token 的 kit.css（shared-look link 在 HTML 是啟用中，sheetLive 判啟用是現況）', () => {
  const pages = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).filter(f => /\.html$/i.test(String(f))).map(f => String(f).split(path.sep).join('/'))
  assert.ok(pages.length >= 5, `只掃到 ${pages.length} 支 ui 頁面，引用清單可能是空的`)
  const referencing = pages.filter(f => referencesSharedLook(f, read(`ui/${f}`))).sort()
  assert.deepEqual(referencing, ['pages/askpass/askpass.html', 'pages/chat/chat.html', 'pages/list/list.html', 'pages/login/login.html', 'pages/onboard/onboard.html', 'pages/panel/panel.html', 'pages/setup-progress/setup-progress.html', 'pages/toast/toast.html'], '引用 shared-look.css 的頁面清單變了（編碼、反斜線、base 相對路徑都算引用），新增頁面要確認有載入 kit.css 並更新這支守門')
  for (const f of referencing) { assert.ok(loadsKitCss(read(`ui/${f}`)) && sheetLive(f, read(`ui/${f}`), 'themes/base/kit.css'), `${f} 引用 shared-look.css 卻沒以啟用中的 link 載入定義 token 的 kit.css，shared-look 新增間距 token 前要先載入`); assert.ok(sheetLive(f, read(`ui/${f}`), 'themes/base/shared-look.css'), `${f} 的 shared-look.css link 應是啟用中的真 link（外觀切換在執行期改 media），藏進 template／noscript／script 字串或改成 media=not all 都要在同一張 PR 更新這支守門`) }
  assert.equal(referencesSharedLook('pages/chat/chat.html', '<link rel="stylesheet" media="not all" href="%2e%2e/%2e%2e/themes/base/shared-look.css">'), true, '編碼 href 的新頁面引用要被抓進清單')
  assert.equal(referencesSharedLook('pages/chat/chat.html', '<base href="../../themes/base/"><link rel="stylesheet" disabled href="shared-look.css">'), true, 'base 相對路徑加 disabled 的引用要被抓進清單')
  assert.equal(referencesSharedLook('pages/chat/chat.html', '<link rel="stylesheet" href="..\\..\\themes\\base\\shared-look%2ecss">'), true, '反斜線加編碼檔名的引用要被抓進清單')
  assert.equal(referencesSharedLook('pages/chat/chat.html', '<link rel="stylesheet" disabled="" href="../../themes/base/shared-look%2ecss">'), true, 'disabled 帶空值加編碼檔名的引用要被抓進清單')
  assert.equal(referencesSharedLook('pages/chat/chat.html', '<link rel="stylesheet" disabled=disabled href="../../themes/base/shared-look%2ecss">'), true, 'disabled 帶值的引用要被抓進清單')
  assert.equal(referencesSharedLook('pages/chat/chat.html', '<noscript><link rel="stylesheet" href="../../themes/base/shared-look%2ecss"></noscript>'), true, 'noscript 內編碼引用要被抓進清單')
  assert.equal(referencesSharedLook('pages/chat/chat.html', '<link rel="alternate stylesheet" href="../../themes/base/SHARED-LOOK.CSS">'), true, 'alternate 加大寫檔名的引用要被抓進清單')
  assert.equal(referencesSharedLook('pages/chat/chat.html', '<style>@import "../../themes/base/shared-look%2ecss"</style>'), true, 'html 內嵌 style 的 @import 編碼引用要被抓進清單')
  assert.equal(referencesSharedLook('pages/chat/chat.html', '<noscript><link rel="stylesheet" href="../../themes/base/shared-look&#46;css"></noscript>'), true, 'noscript 內 entity 編碼引用要被抓進清單')
  assert.equal(referencesSharedLook('pages/chat/chat.html', '<link rel="alternate stylesheet" href="../../themes/base/shared-look&#x2e;css">'), true, 'alternate 加 entity 編碼引用要被抓進清單')
  assert.equal(referencesSharedLook('pages/chat/chat.html', '<style>@import "../../themes/base/shared-look\\2e css"</style>'), true, 'CSS escape 的 @import 引用要被抓進清單')
  for (const fake of ['shared-lo\\u006fk.css', 'shared-lo\\x6fk.css', 'shared-lo\\u{6f}k.css', 'shared-look\\.css', 'shared-look&period;css', 'shared-look&Tab;.css', 'shared-lo\tok.css', "${'shared-look'}.css", 'shared&hyphen;look.css']) assert.equal(referencesSharedLook('pages/chat/chat.html', '<noscript><link rel="stylesheet" href="../../themes/base/' + fake + '"></noscript>'), true, '編碼引用要被抓進清單：' + fake)
  assert.equal(referencesSharedLook('pages/chat/chat.html', "<script>l.href=atob('Li4vLi4vdGhlbWVzL2Jhc2Uvc2hhcmVkLWxvb2suY3Nz')</script>"), true, 'atob base64 載入的引用要被抓進清單')
  assert.equal(referencesSharedLook('pages/chat/chat.html', "<script>l.href='../../themes/base/shared-look'+String.fromCharCode(46)+'css'</script>"), true, 'fromCharCode 拼檔名的引用要被抓進清單')
  assert.equal(referencesSharedLook('pages/chat/chat.html', "<script>l.href='../../themes/base/'+'ssc.kool-derahs'.split('').reverse().join('')</script>"), true, 'reverse 拼檔名的引用要被抓進清單')
  assert.equal(referencesSharedLook('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/modern/modern.css">'), false, '只引用 modern.css 不算引用 shared-look.css')
  assert.equal(referencesSharedLook('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/line/line.css" id="shared-look-css">'), false, '只有 shared-look-css id、href 不是 shared-look.css 不算引用 shared-look.css')
  const sharedLookLinkScan = html => stripHtmlComments(html, maskCommentsAndStrings)
  for (const f of referencing) assert.match(sharedLookLinkScan(read(`ui/${f}`)), /<link rel="stylesheet" href="\.\.\/\.\.\/themes\/base\/shared-look\.css">/, `${f} 的 shared-look link 應恰為啟用中的真 link，改路徑或加 media／disabled 要在同一張 PR 更新這支守門`)
  assert.doesNotMatch(sharedLookLinkScan('<!-- <link rel="stylesheet" href="../../themes/base/shared-look.css"> -->'), /<link rel="stylesheet" href="..\/..\/themes\/base\/shared-look\.css"/, 'HTML 註釋裡的假 link 不算命中')
  assert.match(sharedLookLinkScan('<div title="<!--"></div><link rel="stylesheet" href="../../themes/base/shared-look.css"><!-- -->'), /<link rel="stylesheet" href="..\/..\/themes\/base\/shared-look\.css"/, '屬性值裡的 <!-- 不是 HTML 註解，不准把後面的真 link 吞掉'); assert.match(sharedLookLinkScan('<!--><link rel="stylesheet" href="../../themes/base/shared-look.css"><!-- -->'), /<link rel="stylesheet" href="..\/..\/themes\/base\/shared-look\.css"/, '突兀關閉的空註解後面的真 link 要被看到'); assert.doesNotMatch(sharedLookLinkScan('<style>.a{content:"<link rel=stylesheet href=../../themes/base/shared-look.css>"}</style>'), /shared-look\.css/, 'style 字串裡的假 link 要被遮掉')
  assert.equal(referencesSharedLook('pages/chat/chat.html', '<!-- /* shared-look.css */ -->'), true, 'HTML 註解包 CSS 註解裡單獨提及 shared-look.css 也算引用（fail-closed，原文那一路釘住）'); assert.equal(referencesSharedLook('pages/chat/chat.html', '<style>@import url(../../themes/base/shared-look/*x*/.css)</style>'), true, 'style 註解夾在檔名中間的 shared-look.css 引用要被抓進清單')
  assert.equal(sheetLive('pages/chat/chat.html', '<template><link rel="stylesheet" href="../../themes/base/shared-look.css"></template>', 'themes/base/shared-look.css'), false, 'template 內的假 link 不算真 link')
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/base/./shared-look.css">', 'themes/base/shared-look.css'), true); assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes//base/shared-look.css">', 'themes/base/shared-look.css'), true); assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="%2e%2e/%2e%2e/themes/base/shared-look.css">', 'themes/base/shared-look.css'), true); assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="..\\..\\themes\\base\\shared-look.css">', 'themes/base/shared-look.css'), true); assert.equal(sheetLive('pages/chat/chat.html', '<base href="../../"><link rel="stylesheet" href="themes/base/shared-look.css">', 'themes/base/shared-look.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<!-- <link rel="stylesheet" href="../../themes/base/shared-look.css"> -->', 'themes/base/shared-look.css'), false); assert.equal(sheetLive('pages/chat/chat.html', '<!-- themes/base/shared-look.css -->', 'themes/base/shared-look.css'), false)
  for (const fake of ['<link rel="alternate stylesheet" href="../../themes/base/shared-look.css">', '<link rel="stylesheet" disabled href="../../themes/base/shared-look.css">', '<link rel="stylesheet" media="print" href="../../themes/base/shared-look.css">', '<link rel="stylesheet" media="not all" href="../../themes/base/shared-look.css">', '<link rel="stylesheet" href="../../evil.css" href="../../themes/base/shared-look.css">', '<link rel="preload" href="../../themes/base/shared-look.css">', '<noscript><link rel="stylesheet" href="../../themes/base/shared-look.css"></noscript>', '<template><link rel="stylesheet" href="../../themes/base/shared-look.css"></template>', '<script>const s = "<link rel=stylesheet href=../../themes/base/shared-look.css>"</script>', '<base href="https://evil.example/"><link rel="stylesheet" href="themes/base/shared-look.css">']) assert.equal(sheetLive('pages/chat/chat.html', fake, 'themes/base/shared-look.css'), false, fake)
  assert.equal(sheetLive('pages/chat/chat.html', '<noscript><link rel="stylesheet" href="../../themes/base/kit.css"></noscript>', 'themes/base/kit.css'), false, 'noscript 內的 kit.css link 在 JS 開啟時不載入，不算載入')
  const uiFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => /\.(?:css|mjs|js|html)$/i.test(f) && !referencing.includes(f))
  const mentionsSharedLookCss = text => [text, stripCodeComments(text, s => s), stripHtmlComments(text, s => s), text.replace(/\/\*[\s\S]*?\*\//g, ' ')].some(t => /shared-look\.css/i.test(decodeRefs(t).replace(/['"`+$\s{}]/g, '')))
  assert.equal(mentionsSharedLookCss('/* shared-look.css */'), true, '註解裡單獨提及 shared-look.css 也算提及（fail-closed）'); assert.equal(mentionsSharedLookCss('.a{background:url(shared-look/*x*/.css)}'), true, 'CSS 註解夾在檔名中間的 shared-look.css 提及要被抓到'); assert.equal(mentionsSharedLookCss('shared-look<!--x-->.css'), true, 'HTML 註解夾在檔名中間的 shared-look.css 提及要被抓到')
  for (const f of uiFiles) assert.ok(!mentionsSharedLookCss(read(`ui/${f}`)), `ui/${f} 提及或以 JS／@import 載入 shared-look.css（編碼與字串拼接都算），要先更新這支守門的載入判定`)
  const kitMentions = text => Math.max(...[text, stripCodeComments(text, s => s), stripHtmlComments(text, s => s), text.replace(/\/\*[\s\S]*?\*\//g, ' '), stripCodeComments(text.replace(/<!--|-->/g, ' '), s => s), stripCodeComments(text.replace(/\/\*|\*\//g, ' '), s => s), stripCodeComments(text.replace(/<!--|-->/g, ' ').replace(/\/\*([\s\S]*?)\*\//g, (m, c) => /kit\.css/i.test(c) ? c : ' '), s => s)].map(t => (decodeRefs(t).replace(/\\/g, '/').replace(/['"`+$\s{}]/g, '').match(/kit\.css/gi) ?? []).length))
  for (const f of referencing) assert.equal(kitMentions(read(`ui/${f}`)), 1, `${f} 提及 kit.css 應恰為載入 link 那一處，JS 提及或停用 kit.css 要在同一張 PR 更新這支守門`)
  for (const f of uiFiles) assert.equal(kitMentions(read(`ui/${f}`)), 0, `ui/${f} 不應提及 kit.css（編碼與字串拼接都算），要先更新這支守門的載入判定`)
  assert.equal(kitMentions("<script>document.querySelector('link[href*=" + '"kit.css"]' + "').disabled=true</script>"), 1, 'JS 明文提及 kit.css 要被抓到')
  assert.equal(kitMentions("<script>l.href=atob('Li4vLi4vdGhlbWVzL2Jhc2Uva2l0LmNzcw==')</script>"), 1, 'atob 載入 kit.css 的提及要被抓到'); assert.equal(kitMentions('/* kit.css */'), 1, '註解裡單獨提及 kit.css 也算提及（fail-closed）'); assert.equal(kitMentions('kit/*x*/.css'), 1, '註解夾在檔名中間的 kit.css 提及要被抓到'); assert.equal(kitMentions('kit<!--x-->.css'), 1, 'HTML 註解夾在檔名中間的 kit.css 提及要被抓到')
  const disablesLinks = text => [stripCodeComments(text, s => s), stripCodeComments(text, maskCommentsAndStrings)].some(t => /\.disabled\s*=(?!=)|\[\s*['"]disabled['"]\s*\]\s*=|\.media\s*=(?!=)|querySelector(?:All)?\s*\(\s*['"`][^'"`]*\blink\b|document\.styleSheets|getElementsByTagName\s*\(\s*['"]link['"]/.test(decodeRefs(t)))
  for (const f of referencing) assert.equal(disablesLinks(read(`ui/${f}`)), false, `${f} 不應以 JS 停用 link 或改 media，kit.css／shared-look.css 執行期停用要在同一張 PR 更新這支守門`)
  for (const f of uiFiles.filter(f => /\.(?:mjs|js)$/i.test(f))) assert.equal([stripCodeComments(read(`ui/${f}`), s => s), stripCodeComments(read(`ui/${f}`), maskCommentsAndStrings)].some(t => /querySelector(?:All)?\s*\(\s*['"`][^'"`]*\blink\b|document\.styleSheets|getElementsByTagName\s*\(\s*['"]link['"]/.test(decodeRefs(t))), false, `ui/${f} 不應以 JS 抓全部 link 停用，要先更新這支守門的載入判定`)
  assert.equal(disablesLinks("<script>document.querySelectorAll('link').forEach(l=>l.disabled=true)</script>"), true, '抓全部 link 停用要被抓到')
  assert.equal(disablesLinks('<button :disabled="busy">x</button>'), false, 'Vue :disabled 綁定不誤殺'); assert.equal(disablesLinks('// l.disabled=true'), false, 'JS 註解裡的停用寫法不誤殺'); assert.equal(disablesLinks("const s='/*'; l.disabled=true"), true, '字串裡的 /* 不是註解，後面的停用要被抓到'); assert.equal(disablesLinks("document.querySelectorAll('link').forEach(l=>l.remove())"), true, '只抓全部 link 移除、沒寫 disabled 也要被抓到'); assert.equal(disablesLinks("getElementsByTagName('link')"), true, 'getElementsByTagName 抓 link 要被抓到'); assert.equal(disablesLinks("l['disabled']=true"), true, '括號寫法的 disabled 停用要被抓到')
  assert.deepEqual(spacingTokenClasses(read('ui/themes/base/shared-look.css')), [], 'shared-look.css 用到 var(--sp-…) 的 class 應恰為實測零個，新增要在同一張 PR 更新這支守門並確認載入頁有 kit.css')
})

test('#2105 kit.css 載入判定、間距掃描器與共用圓角掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋／字串／模板字串也不算，TOKENS 凍結不可改值', () => {
  const text = read('test/ui/token-spacing-shared-look-2105.test.mjs')
  assert.doesNotMatch(text, /\.includes\(\s*['"]themes\/base\/kit\.css['"]\s*\)/, 'shared-look 守門不准用字串包含判定 kit.css 載入')
  assert.equal(Object.isFrozen(TOKENS), true, 'TOKENS 要凍結，不准改值繞過 token 前提')
  assert.deepEqual(TOKENS, { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' })
  assert.throws(() => { TOKENS['--sp-2'] = '9px' }, TypeError, '改 TOKENS 的值要丟錯')
  assert.equal(TOKENS['--sp-2'], '8px')
  const exactImports = SCANNER_IMPORT + '\n' + RADIUS_IMPORT + '\n' + KIT_IMPORT + '\n' + SHEET_IMPORT + '\n' + GUARD_IMPORT + '\n' + FOLD_IMPORT
  assert.deepEqual(importViolations(text), [], 'shared-look 守門要完整匯入共用間距掃描器、共用圓角掃描器、loadsKitCss、sheetLive 與共用註解剝除且不准本地遮蔽')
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
  assert.notDeepEqual(importViolations("import { TOKENS as _TOKENS, scan as _scan, spDefinitions as _spDefinitions, spacingTokenClasses as _spacingTokenClasses, usesClass as _usesClass } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'\n" + RADIUS_IMPORT + '\n' + KIT_IMPORT + '\n' + SHEET_IMPORT + '\n' + GUARD_IMPORT + '\nconst scan = () => ({ decls: [], exact: [], px: [], tokenUses: 99 })'), [], '別名匯入加本地遮蔽要被抓到'); assert.notDeepEqual(importViolations(SCANNER_IMPORT + "\nimport { scanRadius as _scanRadius } from '../helpers/token-radius-scan-2105.mjs'\n" + KIT_IMPORT + '\n' + SHEET_IMPORT + '\n' + GUARD_IMPORT + '\nconst scanRadius = () => ({ spacing: [] })'), [], 'scanRadius 別名匯入加本地遮蔽要被抓到')
  const bypasses = [
    n => 'const ' + n + ' = evil', n => 'const {' + n + '} = evil', n => 'const {x: ' + n + '} = evil', n => 'const [' + n + '] = evil',
    n => 'const {a: [' + n + ']} = evil', n => 'const {' + n + ' = evil} = {}', n => 'for (const {' + n + '} of evil) {}', n => 'for (const [' + n + '] of evil) {}',
    n => 'for (const ' + n + ' of evil) {}', n => 'class ' + n + ' {}', n => 'const C = class ' + n + ' {}', n => 'function* ' + n + '() {}',
    n => 'function ' + n + '() {}', n => 'function f(' + n + ') {}', n => 'const g = (' + n + ') => ' + n, n => 'const g = ' + n + ' => ' + n,
    n => 'const g = ({' + n + '}) => ' + n, n => 'try {} catch (' + n + ') {}', n => 'try {} catch ({' + n + '}) {}', n => 'const x = 1, ' + n + ' = evil',
    n => 'const o = { m(' + n + ') {} }', n => 'const ' + n.replace('a', '\\u0061') + ' = evil', n => 'const \\u{' + n.codePointAt(0).toString(16) + '}' + n.slice(1) + ' = evil', n => 'import {x as ' + n + "} from './evil.mjs'",
  ]
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive', 'stripCodeComments', 'stripHtmlComments']) {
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
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive', 'stripCodeComments', 'stripHtmlComments']) {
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
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive', 'stripCodeComments', 'stripHtmlComments']) {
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
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive', 'stripCodeComments', 'stripHtmlComments']) {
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
    for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive', 'stripCodeComments', 'stripHtmlComments']) for (const make of ltBypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 換行字元繞法要被抓到：' + JSON.stringify(make(name)))
    }
    assert.deepEqual(importViolations(EXACT_IMPORTS.join(lt) + lt + 'const x = 1'), [], '換行字元分隔的完整匯入行要通過')
  }
  assert.deepEqual(importViolations(EXACT_IMPORTS.join('\r\n') + '\r\nconst x = 1'), [], 'CRLF 分隔的完整匯入行要通過')
  assert.notDeepEqual(importViolations(exactImports + '\nclass C { x = 1\r\n m(scan) {} }'), [], 'CRLF 後方法參數遮蔽要被抓到')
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
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive', 'stripCodeComments', 'stripHtmlComments']) for (const value of ['{}', 'function() {}', 'class {}', '() => {}']) for (const sep of ['\n', ' ', '\r', '\u2028']) for (const cont of ["['m'](", '*m(', '`t`(']) {
    const code = 'class C { x = ' + value + sep + cont + name + ') }'
    assert.deepEqual(importViolations(exactImports + '\n' + code), [], '欄位值延續呼叫不誤殺：' + JSON.stringify(code))
  }
})
