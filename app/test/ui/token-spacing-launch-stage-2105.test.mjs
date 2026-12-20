import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'
import { sheetLive } from '../helpers/sheet-live-2105.mjs'
import { TOKENS, customProps, maskCommentsAndStrings, scan, spDefinitions, spacingTokenClasses, usesClass } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { scanRadius } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const decodePct = text => text.replace(/%([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
const decodeRefs = text => decodePct(decodePct(text.replace(/['"`]\s*\+\s*['"`]/g, '').replace(/\batob\(\s*['"`]([A-Za-z0-9+/=]+)['"`]\s*\)/g, (_, b64) => { try { return Buffer.from(b64, 'base64').toString('latin1') } catch { return _ } }).replace(/(?:String\.)?fromCharCode\(\s*([0-9,\s]+)\)/g, (_, nums) => nums.split(',').map(n => String.fromCharCode(Number(n.trim()))).join('')).replace(/(?:String\.)?fromCodePoint\(\s*([0-9,\s]+)\)/g, (_, nums) => nums.split(',').map(n => String.fromCodePoint(Number(n.trim()))).join('')).replace(/\[\s*((?:['\"`][^'\"`]*['\"`]\s*,\s*)*['\"`][^'\"`]*['\"`])\s*\]\s*\.join\(\s*(['\"`])([^'\"`]*)\2\s*\)/g, (_, items, _q, sep) => [...items.matchAll(/['\"`]([^'\"`]*)['\"`]/g)].map(m => m[1]).join(sep)).replace(/['"`]([^'"`]+)['"`]\s*\.\s*split\(\s*(['"`])\2\s*\)\s*\.\s*reverse\(\)\s*\.\s*join\(\s*(['"`])\3\s*\)/g, (_, str) => [...str].reverse().join(''))).replace(/&#x([0-9a-fA-F]+);?/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/&#(\d+);?/g, (_, dec) => String.fromCharCode(Number(dec))).replace(/&hyphen;/gi, '-').replace(/&colon;/gi, ':').replace(/&percnt;/gi, '%').replace(/&period;/gi, '.').replace(/&Tab;/g, '\t').replace(/&NewLine;/g, '\n').replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\(.)/g, '$1').replace(/[\t\n\r]/g, ''))
const spJsHit = text => { const bare = decodeRefs(text.replace(/(?<!\\)\\[tnrfv]/g, ' ').replace(/(https?|ftp|file|blob|data):\/\//g, '$1:\u0001\u0001').replace(/(^|[^\/])\/\/[^\n\r\u2028\u2029]*/g, '$1')).replace(/\/\*[\s\S]*?\*\//g, ''); const flat = bare.replace(/\$\{/g, '').replace(/['"`+\s{}]/g, ''); return /(?:(?<![\w$\u0080-\uFFFF-])setProperty\]?\)*\??\.?\(\(*|(?<![\w$\u0080-\uFFFF-])registerProperty\]?\)*\??\.?\(.{0,500}?(?:(?<![\w$\u0080-\uFFFF-])\[?name\]?:\(*|(?:(?<![\w$\u0080-\uFFFF-])name|(?<![\w$\u0080-\uFFFF-])get(?:name|\[name\]))\(\)return\(*))--sp-[1-5](?![\w\u0080-\uFFFF-])/.test(flat) || /(?<![\w\u0080-\uFFFF-])--sp-[1-5](?![\w\u0080-\uFFFF-])\s*:|@property(?:\s|\/\*[\s\S]*?\*\/)*--sp-[1-5](?![\w\u0080-\uFFFF-])/i.test(bare) || (/(?<![\w$\u0080-\uFFFF-])setProperty(?![\w$\u0080-\uFFFF])/.test(bare) && /(?<!var\(\s*)--sp-[1-5](?![\w\u0080-\uFFFF-])/i.test(bare)) || (/(?<![\w$\u0080-\uFFFF-])registerProperty(?![\w$\u0080-\uFFFF])/.test(bare) && /(?<!var\(\s*)--sp-[1-5](?![\w\u0080-\uFFFF-])/.test(bare.replace(/(?:rename|\$name|éname)['"`]?\s*:\s*['"`]--sp-[1-5]['"`]/g, '').replace(/(?:\$getname|égetname|'-getname'|\$get\['name'\])\s*\(\)\s*\{\s*return\s*['"`]--sp-[1-5]['"`]\s*\}/g, ''))) }
const referencesLaunchStage = (page, html) => /launch-stage\.css/i.test(decodeRefs(html).replace(/\\/g, '/').replace(/['"`+$\s{}]/g, '')) || sheetLive(page, decodePct(html).replace(/\smedia\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '').replace(/\sdisabled(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?(?=[\s/>])/gi, ''), 'parts/launch-stage.css')
const kitlessClassViolations = (html, files, classes) => loadsKitCss(html) ? [] : files.flatMap(({ file, text }) => classes.filter(cls => usesClass(text, cls)).map(cls => `${file} 用到 ${cls}`))
const SCANNER_IMPORT = "import { TOKENS, customProps, maskCommentsAndStrings, scan, spDefinitions, spacingTokenClasses, usesClass } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'"; const RADIUS_IMPORT = "import { scanRadius } from '../helpers/token-radius-scan-2105.mjs'"
const KIT_IMPORT = "import { loadsKitCss } from '../helpers/kit-css-load.mjs'"; const SHEET_IMPORT = "import { sheetLive } from '../helpers/sheet-live-2105.mjs'"; const GUARD_IMPORT = "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'"; const EXACT_IMPORTS = [SCANNER_IMPORT, RADIUS_IMPORT, KIT_IMPORT, SHEET_IMPORT, GUARD_IMPORT]
const BANNED_NAMES = ['TOKENS', 'scan', 'spDefinitions', 'spacingTokenClasses', 'usesClass', 'scanRadius', 'radiusDecls', 'RADIUS_TOKENS', 'radiusDefinitions', 'tokenPropertyRegistrations', 'loadsKitCss', 'sheetLive', 'linkTags', 'tagAttrs', 'resolveHref', 'decodeEntities', 'entityChar', 'NAMED_ENTITIES', 'RAW_TEXT', 'BREAKOUT', 'INTEGRATION', 'stripComments', 'maskCommentsAndStrings', 'customProps', 'spacingDecls', 'varSpans', 'hardcodedPx', 'cssTrim', 'propertyInitialValues', 'pxByProp', 'boundNames', 'lexJs']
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
test('#2105 token 前提：kit.css 的間距變數值與畫面規範第五節一致，ui 全樹 CSS、頁面內嵌 style 與 JS setProperty／registerProperty 都不重定義（含 entity／跳脫／字串拼接繞法）', () => {
  const kit = read('ui/themes/base/kit.css'); const defs = spDefinitions(kit)
  for (const [tokenName, value] of Object.entries(TOKENS)) {
    assert.deepEqual(defs.filter(d => d.token === tokenName).map(d => d.value), [value], `${tokenName} 應在 kit.css 恰定義一次且為 ${value}`)
  }
  const cssFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => /\.css$/i.test(f) && f !== 'themes/base/kit.css')
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 支其他 CSS，守門可能是空的`)
  for (const f of cssFiles) assert.deepEqual(spDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --sp-1～--sp-5`)
  const uiFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')); const pageFiles = uiFiles.filter(f => /\.html$/i.test(f))
  assert.ok(pageFiles.length >= 5, `只掃到 ${pageFiles.length} 支頁面，內嵌 style 前提可能是空的`)
  for (const f of pageFiles) { const text = read(`ui/${f}`); assert.deepEqual(spDefinitions(text), [], `ui/${f} 內嵌 style 不應重定義 --sp-1～--sp-5`); for (const m of text.matchAll(/(?<![\w-])style\s*=\s*"([^"]*)"|(?<![\w-])style\s*=\s*'([^']*)'|(?<![\w-])style\s*=\s*([^\s>]+)/gi)) assert.deepEqual(spDefinitions('.x{' + decodeRefs(m[1] ?? m[2] ?? m[3]) + '}'), [], `ui/${f} style 屬性不應重定義 --sp-1～--sp-5`) }
  for (const f of uiFiles.filter(f => /\.(?:mjs|js|html)$/i.test(f))) assert.equal(spJsHit(read(`ui/${f}`)), false, `ui/${f} 不應用 setProperty／registerProperty／cssText 重定義 --sp-1～--sp-5（entity、跳脫、字串拼接都算）`)
  for (const hit of ["el.style.setProperty('--sp-2','9px')", "el.style.setProperty('--sp'+'-2','9px')", 'el.style.setProperty(`--sp-${2}`,"9px")', String.raw`el.style.setProperty('\u002d\u002dsp-2','9px')`, String.raw`el.style.setProperty('\x2d\x2dsp\x2d2','9px')`, "el.style.setProperty('&#45;&#45;sp-2','9px')", "el.style.setProperty('&#x2d;&#x2d;sp&#45;2','9px')", "CSS.registerProperty({name:'--sp-2',syntax:'*',inherits:false})", "el.style.cssText='--sp-2:9px'", "sheet.insertRule(':root{--sp-2:9px}',0)", 'sheet.insertRule("@property --sp-2{syntax:*;inherits:false}",0)', "el.style['setProperty']('--sp-2','9px')", "el.style.setProperty/*x*/('--sp-2','9px')", "el.style.cssText='color:red;--sp-2:9px'", "sheet.insertRule('.a{color:red;--sp-2:9px}',0)", "CSS.registerProperty({syntax:'*',inherits:false,name:'--sp-2'})", "CSS.registerProperty({['name']:'--sp-2',syntax:'*'})", "el.style.setProperty?.('--sp-2','9px')", "el.style.setProperty//x\n('--sp-2','9px')", "el.setAttribute('style','--sp-2:9px')", "el.style='--sp-2:9px'", "sheet.replace(':root{--sp-2:9px}')", "sheet.addRule(':root','--sp-2:9px')", "styleEl.textContent=':root{--sp-2:9px}'", "el.innerHTML='<style>:root{--sp-2:9px}</style>'", "el.style='color:red;--sp-2:9px'", "el.setAttribute?.('style','--sp-2:9px')", "el.style['setProperty']//x\n('--sp-2','9px')", "el.style.setProperty?.//x\n('--sp-2','9px')", "el.style.setProperty//x\r\n('--sp-2','9px')", "styleEl.textContent='@property --sp-2{syntax:\"*\";inherits:false}'", "el.innerHTML='<style>@property --sp-2{syntax:\"*\";inherits:false}</style>'", 'sheet.insertRule("@PROPERTY --sp-2{syntax:*}",0)', 'sheet.insertRule("@property/**/--sp-2{syntax:*}",0)', "el.insertAdjacentHTML('beforeend','<style>:root{--sp-2:9px}</style>')", "el.outerHTML='<div style=\"--sp-2:9px\">'", "document.write('<style>:root{--sp-2:9px}</style>')", "styleEl.innerText=':root{--sp-2:9px}'", "styleEl.append(':root{--sp-2:9px}')", "el.setAttribute('STYLE','--sp-2:9px')", "el.setAttributeNS(null,'style','--sp-2:9px')", "el.style.cssText='" + 'color:red;'.repeat(40) + "--sp-2:9px'", "CSS.registerProperty({syntax:'" + 'x'.repeat(220) + "',name:'--sp-2'})", "(el.style.setProperty)('--sp-2','9px')", "(CSS.registerProperty)({name:'--sp-2',syntax:'*'})", "CSS.registerProperty({get name(){return '--sp-2'},syntax:'*',inherits:false})", "CSS.registerProperty({name:('--sp-2'),syntax:'*'})", "CSS.registerProperty({['name']:('--sp-2')})", "CSS.registerProperty({get name(){return('--sp-2')}})", "CSS.registerProperty({get ['name'](){return '--sp-2'}})", "CSS.registerProperty({syntax:'*',get ['na'+'me'](){return '--sp-2'}})", "((el.style.setProperty))('--sp-2','9px')", "((el.style['setProperty']))?.('--sp-2','9px')", "CSS.registerProperty({name://x\n'--sp-2',syntax:'*'})", String.raw`sheet.insertRule('@property\t--sp-2{syntax:"*"}',0)`, String.raw`el.style.cssText='--sp-2\t:9px'`, String.raw`el.style.cssText='--sp-2\f:9px'`, "const n='--sp-2';el.style.setProperty(n,'9px')", "el.style.setProperty.call(el.style,'--sp-2','9px')", "el.style.setProperty(...['--sp-2','9px'])", "const f=el.style.setProperty.bind(el.style);f('--sp-2','9px')", "const o={name:'--sp-2',syntax:'*'};CSS.registerProperty(o)", "Reflect.apply(el.style.setProperty,el.style,['--sp-2','9px'])", "const n='--sp-2';CSS.registerProperty({name:n,syntax:'*'})", "const o={syntax:'*'};o.name='--sp-2';CSS.registerProperty(o)", "CSS.registerProperty({name:['--sp','2'].join('-'),syntax:'*'})", "CSS.registerProperty({name:'--sp'+String.fromCodePoint(45)+'2',syntax:'*'})"]) assert.equal(spJsHit(hit), true, 'JS 重定義 --sp-2 要被抓到：' + hit)
  for (const miss of ["el.style.setProperty('--sp-22','9px')", "el.style.setProperty('--brand','var(--sp-2)')", "const x = 'padding:var(--sp-2)'", "el.style.setProperty('--sp-2é','9px')", "CSS.registerProperty({name:'--sp-2é',syntax:'*'})", 'sheet.insertRule("@property --sp-2é{syntax:*}",0)', 'sheet.insertRule("@property --sp-2-foo{syntax:*}",0)', "el.style.cssText='color:red;--sp-2é:9px'", "el.style.cssText='---sp-2:9px'", "el.style.cssText='--x--sp-2:9px'", "// el.style.setProperty('--sp-2','9px') 說明", "resetProperty('--sp-2')", "unregisterProperty({name:'--sp-2'})", "CSS.registerProperty({rename:'--sp-2'})", "const s='x'// --sp-2:9px 說明", "el.$setProperty('--sp-2','9px')", "el.$registerProperty({name:'--sp-2'})", "CSS.registerProperty({$name:'--sp-2'})", "ésetProperty('--sp-2','9px')", "CSS.registerProperty({éname:'--sp-2'})", "el['-setProperty']('--sp-2','9px')", "CSS.registerProperty({$getname(){return '--sp-2'}})", "CSS.registerProperty({égetname(){return '--sp-2'}})", "CSS.registerProperty({'-getname'(){return '--sp-2'}})", "CSS.registerProperty({$get['name'](){return '--sp-2'}})", "el.style.getPropertyValue('--sp-2')", "el.style.setProperty('--brand','var( --sp-2 )')"]) assert.equal(spJsHit(miss), false, '不是重定義 --sp-1～--sp-5 不誤殺：' + miss)
  assert.equal(spDefinitions(':root{--sp-2:8px;--sp-2:9px}').length, 2); assert.deepEqual(spDefinitions('/* --sp-2:9px */ .a{padding:var(--sp-2)}'), [])
  assert.deepEqual(spDefinitions('@property --sp-2{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('@property --sp-2{syntax:"<length>";inherits:false;initial-value:8px;initial-value:9px}'), [{ token: '--sp-2', value: '8px' }, { token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('/* @property --sp-2{initial-value:9px} */ .a{padding:var(--sp-2)}'), []); assert.deepEqual(spDefinitions('.a{content:"/*"} :root{--sp-2:9px} .b{content:"*/"}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions(".a{content:'/*'} @property --sp-2{initial-value:9px} .b{content:'*/'}"), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('/* " */ :root{--sp-2:9px} /* \' */'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('.a{content:";--sp-2:9px"}'), []); assert.deepEqual(spDefinitions('.a{background:url(/*)} :root{--sp-2:9px} .b{background:url(*/)}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions(':root{--sp\\-2:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('@property --sp\\-2{initial\\-value:9px}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('@property/**/--sp-2{initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('\uFEFF@property --sp-2{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('<!--@property --sp-2{syntax:"<length>";inherits:false;initial-value:9px}-->'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('.x{} --> @property --sp-2{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('.a{content:"<!-- @property --sp-2{initial-value:9px} -->"}'), []); assert.deepEqual(spDefinitions('/* <!-- --> */ @property --sp-2{initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('@property --sp-2{syntax:"*";inherits:false}'), [{ token: '--sp-2', value: '' }], '無 initial-value 的 @property 註冊會掏空間距 token，算重定義'); assert.deepEqual(spDefinitions('@property --sp\\-2{syntax:"*";inherits:false}'), [{ token: '--sp-2', value: '' }], '跳脫寫法的無 initial-value @property 註冊也算重定義'); assert.deepEqual(spDefinitions('@property --sp-2é{syntax:"*";inherits:false}'), [], '非 ASCII 後綴是不同名字，不誤殺'); assert.deepEqual(spDefinitions('/* @property --sp-2{syntax:"*";inherits:false} */ .a{padding:var(--sp-2)}'), [], '註釋裡的假註冊不算重定義')
})
test('#2105 launch-stage 間距：宣告數恰釘 13 條、等於 token 值的寫死 px 歸零、token 用處恰 10 處、剩餘寫死 px 恰四處，新增或換值要在同一張 PR 更新守門', () => {
  const found = scan(read('ui/parts/launch-stage.css'))
  assert.equal(found.decls.length, 13, `launch-stage.css 間距宣告應恰為實測 13 條，掃到 ${found.decls.length} 條，新增宣告（scroll 間距、非 px 單位都算）要在同一張 PR 更新這支守門`); assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.deepEqual(found.decls, [{'prop': 'margin', 'value': '0'}, {'prop': 'padding', 'value': '6px 0 var(--sp-1)'}, {'prop': 'gap', 'value': 'var(--sp-1)'}, {'prop': 'margin', 'value': '0'}, {'prop': 'padding', 'value': 'var(--sp-1) var(--sp-3) 0'}, {'prop': 'margin', 'value': '2px 0 0'}, {'prop': 'padding', 'value': '0 var(--sp-3)'}, {'prop': 'gap', 'value': '6px'}, {'prop': 'margin', 'value': 'var(--sp-2) 0 0'}, {'prop': 'padding', 'value': '0 var(--sp-3)'}, {'prop': 'padding', 'value': '3px var(--sp-3)'}, {'prop': 'margin', 'value': 'var(--sp-2) 0 0'}, {'prop': 'padding', 'value': '0 var(--sp-3)'}], 'launch-stage.css 間距宣告清單應恰為實測 13 條，選擇器搬移或換值要在同一張 PR 更新這支守門')
  assert.equal(found.tokenUses, 10, `間距 token 用處應恰為實測 10 處，掃到 ${found.tokenUses} 處，遷移或新增要在同一張 PR 更新這支守門`)
  assert.deepEqual(found.px.map(d => [d.px, d.via ?? null]), [['6px', null], ['2px', null], ['6px', null], ['3px', null]], 'launch-stage.css 間距寫死 px 應恰為實測四處，新增或換值要在同一張 PR 更新這支守門')
  assert.doesNotMatch(maskCommentsAndStrings(read('ui/parts/launch-stage.css')), /@import(?![\w-])/i, 'launch-stage.css 不應以 @import 帶入未掃的樣式，新增要在同一張 PR 更新這支守門'); assert.doesNotMatch(maskCommentsAndStrings(read('ui/parts/launch-stage.css')), /@property(?![\w-])/i, 'launch-stage.css 不應以 @property 註冊間接變數（無 initial-value 會改繼承、customProps 恰釘看不到），新增要在同一張 PR 更新這支守門'); assert.doesNotMatch(maskCommentsAndStrings('/* @property --pad{syntax:"*";inherits:false} */ .a{padding:0}'), /@property(?![\w-])/i, '註釋裡的假 @property 不誤殺'); assert.match(maskCommentsAndStrings('@\\70roperty --pad{syntax:"*";inherits:false}'), /@property(?![\w-])/i, '跳脫 @property 遮罩後要認出'); assert.doesNotMatch(maskCommentsAndStrings(read('ui/parts/launch-stage.css')), /(?<![\w-])all\s*:\s*(?:unset|initial|inherit|revert(?:-layer)?)(?![\w-])/i, 'launch-stage.css 不應以 all:unset／initial／inherit／revert 清掉間距宣告，新增要在同一張 PR 更新這支守門'); assert.match(maskCommentsAndStrings('.lst-title{\\61ll:unset}'), /(?<![\w-])all\s*:\s*unset(?![\w-])/i, '跳脫 all:unset 要被認出'); assert.doesNotMatch(maskCommentsAndStrings(read('ui/parts/launch-stage.css')), /@property(?![\w-])/i, 'launch-stage.css 不應以 @property 註冊自訂變數（含無 initial-value 者），新增要在同一張 PR 更新這支守門'); assert.match(maskCommentsAndStrings('@\\70roperty --lst-bulb{syntax:"*";inherits:false}'), /@property(?![\w-])/i, '跳脫 @property 無 initial-value 要被認出')
  assert.deepEqual([...customProps(read('ui/parts/launch-stage.css')).entries()], [['--lst-bulb', ['var(--accent)', 'var(--away)', 'var(--online)', 'var(--busy)']]], 'launch-stage.css 自訂變數定義應恰為實測 --lst-bulb 四值（一般定義與 @property initial-value 都算），新增間接間距變數要在同一張 PR 更新這支守門')
  const radiusScanSpacing = css => scanRadius(css).spacing.map(d => d.prop)
  assert.deepEqual(radiusScanSpacing(read('ui/parts/launch-stage.css')), ['margin', 'padding', 'gap', 'margin', 'padding', 'margin', 'padding', 'gap', 'margin', 'padding', 'padding', 'margin', 'padding'], 'launch-stage.css 共用圓角掃描器認的間距宣告應恰為實測 13 條，新增要在同一張 PR 更新這支守門'); assert.deepEqual([...maskCommentsAndStrings(read('ui/parts/launch-stage.css')).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => [m[1].trim(), scan(m[2]).decls]).filter(([, d]) => d.length), [['.lst-steps', [{'prop': 'margin', 'value': '0'}, {'prop': 'padding', 'value': '6px 0 var(--sp-1)'}]], ['.lst-steps li', [{'prop': 'gap', 'value': 'var(--sp-1)'}]], ['.lst-title', [{'prop': 'margin', 'value': '0'}, {'prop': 'padding', 'value': 'var(--sp-1) var(--sp-3) 0'}]], ['.lst-sub', [{'prop': 'margin', 'value': '2px 0 0'}, {'prop': 'padding', 'value': '0 var(--sp-3)'}]], ['.lst-sum', [{'prop': 'gap', 'value': '6px'}, {'prop': 'margin', 'value': 'var(--sp-2) 0 0'}, {'prop': 'padding', 'value': '0 var(--sp-3)'}]], ['.lst-sum li', [{'prop': 'padding', 'value': '3px var(--sp-3)'}]], ['.lst-reason', [{'prop': 'margin', 'value': 'var(--sp-2) 0 0'}, {'prop': 'padding', 'value': '0 var(--sp-3)'}]]], 'launch-stage.css 間距宣告與選擇器的綁定應恰為實測七組，對調選擇器名或搬宣告要在同一張 PR 更新這支守門')
  assert.deepEqual(radiusScanSpacing('.x{-webkit-padding-start:8px;-moz-margin-start:8px;-WEBKIT-PADDING-END:8px}'), ['-webkit-padding-start', '-moz-margin-start', '-webkit-padding-end'], '廠商前綴間距宣告要被恰釘抓到'); assert.deepEqual(radiusScanSpacing('.x{border-spacing:8px;shape-margin:8px;-webkit-border-vertical-spacing:8px;-webkit-border-horizontal-spacing:8px}'), ['border-spacing', 'shape-margin', '-webkit-border-vertical-spacing', '-webkit-border-horizontal-spacing'], 'border-spacing／shape-margin 家族要被恰釘抓到'); assert.deepEqual(radiusScanSpacing('.x{-\\77 ebkit-padding-start:8px;border-sp\\61 cing:8px;shape-m\\61 rgin:8px;-webkit-border-vertical-sp\\61 cing:8px}'), ['-webkit-padding-start', 'border-spacing', 'shape-margin', '-webkit-border-vertical-spacing'], '跳脫寫法也要被恰釘抓到'); assert.deepEqual(radiusScanSpacing('/* .x{-webkit-padding-start:8px;border-spacing:8px;shape-margin:8px} */ .y{color:red}'), [], '註釋裡的假宣告不算命中')
  assert.deepEqual([...customProps('.a{--pad:8px}').entries()], [['--pad', ['8px']]], '間接間距變數一般定義要被恰釘抓到'); assert.deepEqual([...customProps('@property --pad{initial-value:8px}').entries()], [['--pad', ['8px']]], '間接間距變數以 @property initial-value 定義也要被恰釘抓到'); assert.deepEqual([...customProps('.a{--p\\61 d:8px}').entries()], [['--pad', ['8px']]], '跳脫變數名的間接定義也要被恰釘抓到')
  assert.match(maskCommentsAndStrings('@\\69mport "evil.css";'), /@import(?![\w-])/i, '跳脫 @import 遮罩後要認出'); assert.match(maskCommentsAndStrings('@impor\\74 "evil.css";'), /@import(?![\w-])/i); assert.doesNotMatch(maskCommentsAndStrings('/* @import "evil.css" */ .a{color:red}'), /@import(?![\w-])/i, '註釋裡的假 @import 不算命中')
})
test('#2105 間距掃描規則：只看 padding／margin／gap／grid-gap／scroll 間距與廠商前綴邏輯別名／border-spacing／shape-margin，只有真 var(--sp-1)～var(--sp-5) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，屬性與 px 大小寫、小數與科學記號寫法正規化後比對，自訂變數間接寫死追定義、假 var（含標點前綴）不豁免、JS 空白（NBSP／U+2028／U+3000）不算 CSS 空白、`)`／`/` 前置的真 var 照計、巢狀規則 } 後第一條宣告照掃', () => {
  assert.deepEqual(scan('.probe{-webkit-padding-start:8px;-moz-padding-start:12px;border-spacing:16px}').decls.map(d => d.prop), ['-webkit-padding-start', '-moz-padding-start', 'border-spacing'], '廠商前綴邏輯別名與 border-spacing 要進宣告恰釘'); assert.deepEqual(scan('.a{-webkit-margin-before:4px;-ms-margin-start:12px;-o-padding-end:16px;-webkit-border-vertical-spacing:8px;shape-margin:16px;-webkit-shape-margin:4px}').exact.map(d => d.px), ['4px', '12px', '16px', '8px', '16px', '4px'], '通用廠商前綴、border-spacing 家族與 shape-margin 都要掃'); assert.deepEqual(scan('.a{-webkit-padding-st\\61rt:8px}').exact.map(d => d.px), ['8px'], '跳脫寫法的廠商前綴間距別名也要掃'); assert.deepEqual(scan('.a{--webkit-padding-start:8px;--border-spacing:12px}').decls, [], '自訂變數不是間距宣告，不誤殺')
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
  assert.equal(usesClass('location.search', 'search'), false); assert.equal(usesClass('<div class="asn-btn">', 'asn-btn'), true)
  assert.equal(usesClass("querySelector('.asn-btn')", 'asn-btn'), true); assert.equal(usesClass('asn-btn-x x-asn-btn', 'asn-btn'), false)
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
  assert.deepEqual(spacingTokenClasses('.asn\\-btn{padding:var(--sp-2)}'), ['asn-btn'])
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
test('#2105 載入 launch-stage 的頁面都有以啟用中的 link 載入定義 token 的 kit.css（toast 也載入；它若拿掉 kit.css 就不准用遷移的間距 class）', () => {
  const pages = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).filter(f => /\.html$/i.test(String(f))).map(f => String(f).split(path.sep).join('/'))
  assert.ok(pages.length >= 5, `只掃到 ${pages.length} 支 ui 頁面，引用清單可能是空的`)
  const referencing = pages.filter(f => referencesLaunchStage(f, read(`ui/${f}`))).sort()
  assert.deepEqual(referencing, ['pages/list/list.html'], '引用 launch-stage.css 的頁面清單變了（編碼、反斜線、base 相對路徑都算引用），新增頁面要確認有載入 kit.css 並更新這支守門')
  for (const f of referencing) { assert.ok(loadsKitCss(read(`ui/${f}`)) && sheetLive(f, read(`ui/${f}`), 'themes/base/kit.css'), `${f} 引用 launch-stage.css 卻沒以啟用中的 link 載入定義 token 的 kit.css，launch-stage 新增間距 token 前要先載入`); assert.ok(sheetLive(f, read(`ui/${f}`), 'parts/launch-stage.css'), `${f} 的 launch-stage.css link 應是啟用中的真 link，藏進 template／noscript／script 字串或改成 media=not all 都要在同一張 PR 更新這支守門`) }
  assert.equal(referencesLaunchStage('pages/list/list.html', '<link rel="stylesheet" media="not all" href="%2e%2e/%2e%2e/parts/launch-stage.css">'), true, '編碼 href 的新頁面引用要被抓進清單')
  assert.equal(referencesLaunchStage('pages/list/list.html', '<base href="../../parts/"><link rel="stylesheet" disabled href="launch-stage.css">'), true, 'base 相對路徑加 disabled 的引用要被抓進清單')
  assert.equal(referencesLaunchStage('pages/list/list.html', '<link rel="stylesheet" href="..\\..\\parts\\launch%2dstage.css">'), true, '反斜線加編碼檔名的引用要被抓進清單')
  assert.equal(referencesLaunchStage('pages/list/list.html', '<link rel="stylesheet" disabled="" href="../../parts/launch%2dstage.css">'), true, 'disabled 帶空值加編碼檔名的引用要被抓進清單')
  assert.equal(referencesLaunchStage('pages/list/list.html', '<link rel="stylesheet" disabled=disabled href="../../parts/launch%2dstage.css">'), true, 'disabled 帶值的引用要被抓進清單')
  assert.equal(referencesLaunchStage('pages/list/list.html', '<noscript><link rel="stylesheet" href="../../parts/launch%2dstage.css"></noscript>'), true, 'noscript 內編碼引用要被抓進清單')
  assert.equal(referencesLaunchStage('pages/list/list.html', '<link rel="alternate stylesheet" href="../../parts/LAUNCH-STAGE.CSS">'), true, 'alternate 加大寫檔名的引用要被抓進清單')
  assert.equal(referencesLaunchStage('pages/list/list.html', '<style>@import "../../parts/launch%2dstage.css"</style>'), true, 'html 內嵌 style 的 @import 編碼引用要被抓進清單')
  assert.equal(referencesLaunchStage('pages/list/list.html', '<noscript><link rel="stylesheet" href="../../parts/launch&#45;stage.css"></noscript>'), true, 'noscript 內 entity 編碼引用要被抓進清單')
  assert.equal(referencesLaunchStage('pages/list/list.html', '<link rel="alternate stylesheet" href="../../parts/launch&#x2d;stage.css">'), true, 'alternate 加 entity 編碼引用要被抓進清單')
  assert.equal(referencesLaunchStage('pages/list/list.html', '<style>@import "../../parts/launch\\2d stage.css"</style>'), true, 'CSS escape 的 @import 引用要被抓進清單')
  for (const fake of ['launch\\u002dstage.css', 'launch\\x2dstage.css', 'launch\\u{2d}stage.css', 'launch\\-stage.css', 'launch-stage\\.css', 'launch&hyphen;stage.css', 'launch-stage&period;css', 'launch-&Tab;stage.css', 'launch-st\tage.css', "${'launch-stage'}.css", 'launch-stage%2Ecss', 'launch-stage&percnt;2ecss']) assert.equal(referencesLaunchStage('pages/list/list.html', '<noscript><link rel="stylesheet" href="../../parts/' + fake + '"></noscript>'), true, '編碼引用要被抓進清單：' + fake)
  assert.equal(referencesLaunchStage('pages/list/list.html', "<script>l.href=atob('Li4vLi4vcGFydHMvbGF1bmNoLXN0YWdlLmNzcw==')</script>"), true, 'atob base64 載入的引用要被抓進清單')
  assert.equal(referencesLaunchStage('pages/list/list.html', "<script>l.href='../../parts/launch-stage'+String.fromCharCode(46)+'css'</script>"), true, 'fromCharCode 拼檔名的引用要被抓進清單')
  assert.equal(referencesLaunchStage('pages/list/list.html', "<script>l.href='../../parts/'+'ssc.egats-hcnual'.split('').reverse().join('')</script>"), true, 'reverse 拼檔名的引用要被抓進清單'); assert.equal(referencesLaunchStage('pages/list/list.html', "<script>l.href='../../parts/launch'+String.fromCodePoint(45)+'stage.css'</script>"), true, 'fromCodePoint 拼檔名的引用要被抓進清單'); assert.equal(referencesLaunchStage('pages/list/list.html', "<script>l.href='../../parts/'+['launch','stage'].join('-')+'.css'</script>"), true, 'Array.join 拼檔名的引用要被抓進清單')
  assert.equal(referencesLaunchStage('pages/list/list.html', '<link rel="stylesheet" href="../../parts/launch.css">'), false, '只引用 launch.css 不算引用 launch-stage.css')
  assert.equal(referencesLaunchStage('pages/list/list.html', '<link rel="stylesheet" href="../../themes/line/line.css" id="launch-stage-css">'), false, '只有 launch-stage-css id、href 不是 launch-stage.css 不算引用 launch-stage.css')
  for (const f of referencing) { assert.match(read(`ui/${f}`).replace(/<!--[\s\S]*?-->/g, ''), /<link rel="stylesheet" href="\.\.\/\.\.\/parts\/launch-stage\.css">/, `${f} 的 launch-stage link 應恰為啟用中的真 link，改路徑或加 media／disabled 要在同一張 PR 更新這支守門`); assert.match(read(`ui/${f}`).replace(/<!--[\s\S]*?-->/g, ''), /<link rel="stylesheet" href="\.\.\/\.\.\/themes\/base\/kit\.css">/, `${f} 的 kit.css link 應恰為啟用中的真 link（不加 id 供 JS 移除），改路徑或加 media／disabled／id 要在同一張 PR 更新這支守門`) }
  assert.doesNotMatch('<!-- <link rel="stylesheet" href="../../parts/launch-stage.css"> -->'.replace(/<!--[\s\S]*?-->/g, ''), /<link rel="stylesheet" href="..\/..\/parts\/launch-stage\.css"/, 'HTML 註釋裡的假 link 不算命中')
  assert.equal(sheetLive('pages/list/list.html', '<template><link rel="stylesheet" href="../../parts/launch-stage.css"></template>', 'parts/launch-stage.css'), false, 'template 內的假 link 不算真 link')
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../parts/./launch-stage.css">', 'parts/launch-stage.css'), true); assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../parts//launch-stage.css">', 'parts/launch-stage.css'), true); assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="%2e%2e/%2e%2e/parts/launch-stage.css">', 'parts/launch-stage.css'), true); assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="..\\..\\parts\\launch-stage.css">', 'parts/launch-stage.css'), true); assert.equal(sheetLive('pages/list/list.html', '<base href="../../"><link rel="stylesheet" href="parts/launch-stage.css">', 'parts/launch-stage.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<!-- <link rel="stylesheet" href="../../parts/launch-stage.css"> -->', 'parts/launch-stage.css'), false); assert.equal(sheetLive('pages/list/list.html', '<!-- parts/launch-stage.css -->', 'parts/launch-stage.css'), false)
  for (const fake of ['<link rel="alternate stylesheet" href="../../parts/launch-stage.css">', '<link rel="stylesheet" disabled href="../../parts/launch-stage.css">', '<link rel="stylesheet" media="print" href="../../parts/launch-stage.css">', '<link rel="stylesheet" media="not all" href="../../parts/launch-stage.css">', '<link rel="stylesheet" href="../../evil.css" href="../../parts/launch-stage.css">', '<link rel="preload" href="../../parts/launch-stage.css">', '<noscript><link rel="stylesheet" href="../../parts/launch-stage.css"></noscript>', '<template><link rel="stylesheet" href="../../parts/launch-stage.css"></template>', '<script>const s = "<link rel=stylesheet href=../../parts/launch-stage.css>"</script>', '<base href="https://evil.example/"><link rel="stylesheet" href="parts/launch-stage.css">']) assert.equal(sheetLive('pages/list/list.html', fake, 'parts/launch-stage.css'), false, fake)
  assert.equal(sheetLive('pages/list/list.html', '<noscript><link rel="stylesheet" href="../../themes/base/kit.css"></noscript>', 'themes/base/kit.css'), false, 'noscript 內的 kit.css link 在 JS 開啟時不載入，不算載入')
  const uiFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => /\.(?:css|mjs|js|html)$/i.test(f) && !referencing.includes(f))
  for (const f of uiFiles) assert.ok(!/launch-stage\.css/i.test(decodeRefs(read(`ui/${f}`)).replace(/['"`+$\s{}]/g, '')), `ui/${f} 提及或以 JS／@import 載入 launch-stage.css（編碼與字串拼接都算），要先更新這支守門的載入判定`)
  const kitMentions = text => (decodeRefs(text).replace(/\\/g, '/').replace(/['"`+$\s{}]/g, '').match(/kit\.css/gi) ?? []).length
  for (const f of referencing) assert.equal(kitMentions(read(`ui/${f}`)), 1, `${f} 提及 kit.css 應恰為載入 link 那一處，JS 提及或停用 kit.css 要在同一張 PR 更新這支守門`)
  assert.equal(kitMentions("<script>document.querySelector('link[href*=" + '"kit.css"]' + "').disabled=true</script>"), 1, 'JS 明文提及 kit.css 要被抓到'); assert.equal(kitMentions("<script>l.href=atob('Li4vLi4vdGhlbWVzL2Jhc2Uva2l0LmNzcw==')</script>"), 1, 'atob 載入 kit.css 的提及要被抓到')
  const disablesLinks = (text, page = true) => new RegExp("\\.disabled\\s*=(?!=)|\\[\\s*['\\\"`]disabled['\\\"`]\\s*\\]\\s*=|querySelector(?:All)?\\s*\\(\\s*['\\\"`][^'\\\"`]*\\b(?:link|head)\\b|document\\.styleSheets|getElementsByTagName\\s*\\(\\s*['\\\"`]link['\\\"`]|getElementsByClassName\\s*\\(\\s*['\\\"`][^'\\\"`]*\\b(?:lst-steps|lst-title|lst-sub|lst-sum|lst-reason)\\b[^'\\\"`]*['\\\"`]\\s*\\)[^;]*\\.style\\b|document\\s*(?:\\.\\s*links|\\[\\s*['\\\"`]links['\\\"`]\\s*\\])|document\\s*(?:\\.\\s*head|\\[\\s*['\\\"`]head['\\\"`]\\s*\\])\\s*\\.\\s*(?:replaceChildren|remove|innerHTML|textContent|innerText)|document\\.head\\.children[\\s\\S]*?\\.remove\\(\\)|getElementById\\([^)]*\\)\\s*(?:\\?\\.)?\\s*\\.\\s*remove\\(\\)|querySelectorAll\\(\\s*['\\\"`]\\*['\\\"`]\\)[\\s\\S]*?tagName\\s*===\\s*['\\\"`]LINK['\\\"`][\\s\\S]*?\\.remove\\(\\)|=\\s*(?:window\\.)?document\\s*(?:\\.\\s*head|\\[\\s*['\\\"`]head['\\\"`]\\s*\\])(?![\\w$.])|=\\s*(?:window\\.)?document(?![\\w$.])|\\{\\s*[^}]*\\b(?:head|links|styleSheets)\\b[^}]*\\}\\s*=|\\b\\w+\\.innerHTML\\s*=\\s*(['\\\"`])\\1|querySelector(?:All)?\\s*\\(\\s*['\\\"`][^'\\\"`]*\\b(?:lst-steps|lst-title|lst-sub|lst-sum|lst-reason)\\b[^'\\\"`]*['\\\"`]\\s*\\)\\s*(?:\\?\\.)?\\s*\\.\\s*style\\b|\\b\\w+\\s*\\.\\s*(?:padding|margin|gap|rowGap|columnGap)\\w*\\s*=(?!=)|\\.style\\s*\\[\\s*['\\\"`](?:padding|margin|gap|rowGap|columnGap)|\\[\\s*['\\\"`]style['\\\"`]\\s*\\]\\s*\\[\\s*['\\\"`](?:padding|margin|gap|rowGap|columnGap)|(?:setProperty|\\[\\s*['\\\"`]setProperty['\\\"`]\\s*\\])\\s*\\(\\s*['\\\"`](?:(?:padding|margin|scroll-padding|scroll-margin)(?:-[a-z]+)*|gap|row-gap|column-gap|border-spacing|shape-margin|all)\\b|(?:cssText|\\[\\s*['\\\"`]cssText['\\\"`]\\s*\\])\\s*\\+?=\\s*['\\\"`][^'\\\"`]*\\b(?:(?:padding|margin|scroll-padding|scroll-margin)(?:-[a-z]+)*|gap|row-gap|column-gap|border-spacing|shape-margin|all)\\s*:|(?:setAttribute\\w*|\\[\\s*['\\\"`]setAttribute\\w*['\\\"`]\\s*\\])\\s*\\([^)]*?['\\\"`]style['\\\"`]\\s*,\\s*['\\\"`][^'\\\"`]*\\b(?:(?:padding|margin|scroll-padding|scroll-margin)(?:-[a-z]+)*|gap|row-gap|column-gap|border-spacing|shape-margin|all)\\s*:|(?:setAttribute\\w*|\\[\\s*['\\\"`]setAttribute\\w*['\\\"`]\\s*\\])\\s*\\([^)]*?['\\\"`]disabled['\\\"`]\\s*,|\\.style\\s*=\\s*['\\\"`][^'\\\"`]*\\b(?:(?:padding|margin|scroll-padding|scroll-margin)(?:-[a-z]+)*|gap|row-gap|column-gap|border-spacing|shape-margin|all)\\s*:|Object\\.assign\\s*\\([^;]*?\\.style\\b[^;]*?\\{[^}]*\\b(?:padding|margin|gap|rowGap|columnGap)\\w*\\s*:|(?:insertRule|replaceSync|replace|addRule)\\s*\\(\\s*['\\\"`][^;]{0,300}?\\b(?:lst-steps|lst-title|lst-sub|lst-sum|lst-reason)\\b[^;]{0,300}?\\{[^;]{0,300}?\\b(?:(?:padding|margin|scroll-padding|scroll-margin)(?:-[a-z]+)*|gap|row-gap|column-gap|border-spacing|shape-margin|all)\\s*:|(?:textContent|innerHTML|innerText)\\s*\\+?=\\s*['\\\"`][^'\\\"`]*\\b(?:lst-steps|lst-title|lst-sub|lst-sum|lst-reason)\\b[^'\\\"`]*\\{[^'\\\"`]*\\b(?:(?:padding|margin|scroll-padding|scroll-margin)(?:-[a-z]+)*|gap|row-gap|column-gap|border-spacing|shape-margin|all)\\s*:|adoptedStyleSheets").test(decodeRefs(text)) || (() => { const d = decodeRefs(text); const flat = d.replace(/\/\*[\s\S]*?\*\//g, '').replace(/['"`+\s[\]${}]/g, ''); const varTag = [...d.matchAll(/\b(\w+)\s*=\s*['"`]?style['"`]?(?![\w/-])/gi)].some(m => new RegExp('createElement(?:NS)?\\([^)]*\\b' + m[1] + '\\b', 'i').test(d)); const alias = [...d.matchAll(/\b(\w+)\s*=\s*(?:document\s*\.\s*)?createElement\b/gi)].some(m => new RegExp('\\b' + m[1] + '\\s*\\(\\s*[\'"`]style[\'"`]', 'i').test(d)); return varTag || alias || /createElement[^;]{0,80}[(,]\.*style(?![\w/-])(?:[,)]|\.toString)/i.test(flat) || /createElement(?:NS)?\s*`style`/i.test(d) || /\b(?:h|createVNode|createElementVNode)\s*\(\s*['"`]style['"`]/i.test(d) })() || (page && /\.media\s*=(?!=)|\[\s*['"`]media['"`]\s*\]\s*=|setAttribute\w*\s*\([^)]*?['"`]media['"`]\s*,/.test(decodeRefs(text)))
  for (const f of referencing) { assert.equal(disablesLinks(read(`ui/${f}`)), false, `${f} 不應以 JS 停用 link 或改 media，kit.css／launch-stage.css 執行期停用要在同一張 PR 更新這支守門`); assert.equal(/<meta\b[^>]*http-equiv\s*=\s*[\"']?Content-Security-Policy/i.test(decodeRefs(read(`ui/${f}`))), false, `${f} 不應以 CSP meta（屬性順序、default-src／style-src 寫法都算）擋掉 kit.css，要在同一張 PR 更新這支守門`) }; for (const hit of ['<meta http-equiv=\"Content-Security-Policy\" content=\"default-src \'none\'\">', '<meta http-equiv=\"Content-Security-Policy\" content=\"style-src \'unsafe-inline\'\">', '<meta content=\"style-src \'none\'\" http-equiv=\"Content-Security-Policy\">']) assert.ok(/<meta\b[^>]*http-equiv\s*=\s*[\"']?Content-Security-Policy/i.test(hit), 'CSP meta 變體要被認出：' + hit)
  assert.deepEqual(uiFiles.filter(f => f.startsWith('vendor/') && /\.(?:mjs|js)$/i.test(f)).sort(), ['vendor/dicebear-big-ears-neutral.mjs', 'vendor/dicebear-bottts.mjs', 'vendor/dicebear-lorelei.mjs', 'vendor/dicebear-notionists.mjs', 'vendor/dicebear-open-peeps.mjs', 'vendor/dicebear-pixel-art.mjs', 'vendor/dicebear-thumbs.mjs', 'vendor/dicebear.mjs', 'vendor/relay-url.mjs', 'vendor/vue.global.prod.js', 'vendor/xterm.js'], 'vendor JS 清單變了，新增 vendor 要先確認它注入 style／停用 link 不會改遷移 class 間距再更新這支守門'); for (const f of uiFiles.filter(f => /\.(?:mjs|js)$/i.test(f) && !['vendor/vue.global.prod.js', 'vendor/xterm.js'].includes(f))) assert.equal(disablesLinks(read(`ui/${f}`), false), false, `ui/${f} 不應以 JS 抓全部 link 停用、清空 head 或改遷移 class 間距（雙引號、別名、解構、setProperty／cssText／setAttribute 都算），只有 vendor 的 Vue／xterm 兩支合法注入 style 排除自家判定、vendor 清單恰釘如上、其餘 vendor 照掃，要先更新這支守門的載入判定`)
  assert.equal(disablesLinks("<script>document.querySelectorAll('link').forEach(l=>l.disabled=true)</script>"), true, '抓全部 link 停用要被抓到'); for (const hit of ["<script>const h=document.head;h.innerHTML='' </script>", "<script>document['head'].innerHTML='' </script>", '<script>document.head.remove()</script>', "<script>[...document.links].forEach(l=>l.remove())</script>", "<script>document.querySelector('.lst-title').style.padding='99px'</script>", "<script>el.style.cssText='padding-top:99px'</script>", "<script>el.style='margin-inline:99px'</script>", "<script>sheet.insertRule('.lst-title{padding-top:99px}',0)</script>", "<script>sheet.insertRule('[class~=\"lst-title\"]{padding:99px}',0)</script>", "<script>Object.assign(el.style,{paddingTop:'99px'})</script>", "<script>el.style.setProperty('all','unset')</script>", "<script>el['style']['padding']='99px'</script>", "<script>el.style['setProperty']('padding','99px')</script>", "<script>el.style['cssText']='padding:99px'</script>", "<script>el['setAttribute']('style','padding:99px')</script>", "<script>const s=document.createElement('style');s.textContent='.lst-title{padding:99px}';document.head.append(s)</script>", "<script>const s=el.style;s.padding='99px'</script>", "<script>const {style}=el;style.marginTop='99px'</script>"]) assert.equal(disablesLinks(hit), true, '停用 link／清空 head／改遷移 class 間距要被抓到：' + hit); for (const hit of ["<script>document.querySelectorAll(\"link\").forEach(l=>l.disabled=true)</script>", "<script>const {head}=document;head.replaceChildren()</script>", "<script>const {head:h}=window.document;h.innerHTML=''</script>", "<script>const {links}=document;[...links].forEach(l=>l.remove())</script>", "<script>const s=document.querySelector('.lst-title').style;s.setProperty('padding','99px')</script>", "<script>el.style.setProperty('padding','99px')</script>", "<script>el.style.setProperty(\"margin-top\",\"99px\")</script>", "<script>const s=el.style;s.cssText='padding:99px'</script>", "<script>el.style.cssText+=';gap:99px'</script>", "<script>el.setAttribute('style','padding:99px')</script>", "<script>el.setAttributeNS(null,\"style\",\"padding:99px\")</script>", "<script>const {style}=el;style.padding='99px'</script>", "<script>el.style['padding']='99px'</script>", "<script>document.querySelector('[class~=\"lst-title\"]').style.padding='99px'</script>", "<script>document.getElementsByClassName('lst-title')[0].style.padding='99px'</script>", "<script>sheet.insertRule('.lst-title{padding:99px}',0)</script>", "<script>Object.assign(el.style,{padding:'99px'})</script>", "<script>l.setAttribute('disabled','')</script>"]) assert.equal(disablesLinks(hit), true, '停用 link／清空 head／別名改間距要被抓到：' + hit); assert.equal(disablesLinks('document.querySelectorAll("link").forEach(l=>l.disabled=true)', false), true, '外部 JS 雙引號抓 link 停用要被抓到'); assert.equal(disablesLinks("el.style.setProperty('padding','99px')", false), true, '外部 JS 別名 setProperty 改 padding 要被抓到')
  assert.equal(disablesLinks("<script>const x='style';document.createElement('div')</script>"), false, '變數 style 未傳入 createElement 不誤殺'); assert.equal(disablesLinks('<button :disabled="busy">x</button>'), false, 'Vue :disabled 綁定不誤殺'); assert.equal(disablesLinks("<script>document.head.querySelectorAll('*').forEach(e=>{if(e.tagName==='LINK')e.remove()})</script>"), true, '掃全部元素移除 LINK 要被抓到'); assert.equal(disablesLinks('<script>document.head.replaceChildren()</script>'), true, 'replaceChildren 清空 head 要被抓到'); assert.equal(disablesLinks("<script>document.head.innerHTML=''</script>"), true, 'head innerHTML 清空要被抓到'); assert.equal(disablesLinks("<script>document.head.textContent=''</script>"), true, 'head textContent 清空要被抓到'); assert.equal(disablesLinks('<script>[...document.head.children].forEach(e=>e.remove())</script>'), true, 'head.children 逐一移除要被抓到'); assert.equal(disablesLinks("<script>document.getElementById('k').remove()</script>"), true, '照 id 移除 link 要被抓到'); assert.equal(disablesLinks("el.style.setProperty('--brand','red')"), false, 'setProperty 非間距不誤殺'); assert.equal(disablesLinks("el.style.cssText='position:fixed;top:0'"), false, 'cssText 非間距不誤殺'); assert.equal(disablesLinks("el.setAttribute('data-x','1')"), false, 'setAttribute 非 style 不誤殺'); assert.equal(disablesLinks('const s=el.style;s.transform="translateX(9px)"'), false, 'style 別名只改 transform 不在間距守門範圍不誤殺'); assert.equal(disablesLinks("el.setAttribute('style','color:red')"), false, 'setAttribute style 非間距不誤殺'); assert.equal(disablesLinks("l.media='print'", false), false, '外部 JS media 切換為 skin 合法使用、只在引用頁擋'); assert.equal(disablesLinks("l.setAttribute('media','print')"), true, '引用頁 setAttribute media 要被抓到'); for (const hit of ['<script>document.createElement("style")</script>', "<script>const s=document.createElement('style');s.textContent='.other{color:red}';document.head.append(s)</script>", "<script>const s=document.createElement('style');s.textContent='.lst-title{padding/**/:99px}'</script>", '<script>const s=document.createElement(\'style\');s.textContent=`.lst-title{pad${\'ding\'}:99px}`</script>', "<script>const p='padding';const s=document.createElement('style');s.textContent='.lst-title{'+p+':99px}'</script>", "<script>const s=document.createElement('style');s.textContent='.lst-title{'+['pad','ding'].join('')+':99px}'</script>", "<script>const s=document.createElement('style');s.textContent='.lst-title{'+String.fromCharCode(112,97,100,100,105,110,103)+':99px}'</script>", "<script>document.createElement?.('style')</script>", "<script>document.createElement('style',{})</script>", '<script>document.createElement(`sty${\'le\'}`)</script>', "<script>document.createElement(('style'))</script>", "<script>document.createElement(/*x*/'style')</script>", "<script>document.createElement(...['style'])</script>", "<script>document.createElement.call(document,'style')</script>", "<script>document.createElement.apply(document,['style'])</script>", "<script>const ce=document.createElement;ce('style')</script>", "<script>const t='style';document.createElement(t)</script>", "<script>document.createElement(String('style'))</script>", "<script>document.createElement('style'.toString())</script>", "<script>document.createElement`style`</script>", "<script>Reflect.apply(document.createElement,document,['style'])</script>", "<script>const t=atob('c3R5bGU=');document.createElement(t)</script>", "<script>const t='sty'+'le';document.createElement(t)</script>", "<script>h('style',{},{default:()=>'.lst-title{padding:99px}'})</script>", "<script>createVNode('style')</script>"]) assert.equal(disablesLinks(hit), true, '自家程式 createElement style 一律擋（payload 拆字／註釋／插值／變數都不放行，vendor 清單恰釘後排除）：' + hit); for (const hit of ["<script>const s=document.createElement('style');s.innerHTML='.lst-title{padding:99px}';document.head.append(s)</script>", "<script>const s=document.createElement('style');s.append('.lst-title{padding:99px}');document.head.append(s)</script>", "<script>const s=document.createElement('style');s.appendChild(document.createTextNode('.lst-title{padding:99px}'))</script>", "<script>const css='.lst-title{padding:99px}';const s=document.createElement('style');s.textContent=css</script>", "<script>const s=document.createElement('style');s.append(\".lst-title{content:'';padding:99px}\")</script>", '<script>const s=document.createElement(\'style\');s.append(\'[class~="lst-title"]{padding:99px}\')</script>', "<script>const s=document.createElement('style');s.append('.lst-title{PADDING:99px}')</script>", "<script>const s=document.createElement('style');s.textContent='html:root body *{padding:99px!important}';document.head.append(s)</script>", "<script>const s=document.createElement('style');s.append('div{margin:99px}')</script>", "<script>const s=document.createElement('sty'+'le');s.textContent='*{padding:99px!important}';document.head.append(s)</script>", "<script>const s=document.createElement('STYLE');s.textContent='*{padding:99px!important}'</script>", "<script>const s=document['createElement']('style');s.replaceChildren('*{padding:99px!important}');document.head.append(s)</script>", "<script>const s=document.createElementNS('http://www.w3.org/1999/xhtml','style');s.textContent='*{padding:99px!important}'</script>"]) assert.equal(disablesLinks(hit), true, 'createElement style 寫遷移 class 間距要被抓到：' + hit)
  const spClasses = spacingTokenClasses(read('ui/parts/launch-stage.css')); const overrideHits = css => [...maskCommentsAndStrings(css.replace(/(\[\s*(?:[-\w]+\s*\|\s*)?class\s*)([\^$*|])=\s*["']([^"']*)["'](\s*[isIS]?\s*\])/gi, (m, pre, op, val, post) => ['lst-steps', 'lst-title', 'lst-sub', 'lst-sum', 'lst-reason'].some(c => op === '^' ? c.startsWith(val) && val : op === '$' ? c.endsWith(val) && val : op === '|' ? c === val || c.startsWith(val + '-') : val && c.includes(val)) ? pre + '~="lst-title"' + post : m)).matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => /\.(?:lst-steps|lst-title|lst-sub|lst-sum|lst-reason)(?![\w-])|\[\s*(?:[-\w]+\s*\|\s*)?class\s*(?:(?:~=|\|=|=)\s*(?:\"[^\"]*(?<![\w-])(?:lst-steps|lst-title|lst-sub|lst-sum|lst-reason)(?![\w-])[^\"]*\"|'[^']*(?<![\w-])(?:lst-steps|lst-title|lst-sub|lst-sum|lst-reason)(?![\w-])[^']*'|(?:lst-steps|lst-title|lst-sub|lst-sum|lst-reason)(?![\w-]))|[\^$*]=\s*(?:\"[^\"]*lst-[^\"]*\"|'[^']*lst-[^']*'|lst-[\w-]*))/i.test(m[1]) && (scan(m[2]).decls.length || /(?<![\w-])all\s*:/i.test(m[2]))).map(m => m[1].trim()); for (const f of uiFiles.filter(f => /\.css$/i.test(f) && f !== 'parts/launch-stage.css')) assert.deepEqual(overrideHits(read(`ui/${f}`)), [], `ui/${f} 不應覆寫 launch-stage 遷移 class 的間距或 all，要在同一張 PR 更新這支守門`); for (const f of pages) for (const m of decodeRefs(read(`ui/${f}`)).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) assert.deepEqual(overrideHits(m[1]), [], `ui/${f} inline style 不應覆寫 launch-stage 遷移 class 的間距或 all，要在同一張 PR 更新這支守門`); assert.deepEqual(overrideHits('.lst-title{padding:99px}'), ['.lst-title']); assert.deepEqual(overrideHits('.lst-title{all:unset}'), ['.lst-title']); assert.deepEqual(overrideHits('.lst-title{color:red}'), []); assert.deepEqual(overrideHits('[class~="lst-title"]{padding:99px}'), ['[class~="lst-title"]']); assert.deepEqual(overrideHits("[class='x lst-sub']{margin:99px}"), ['[class="x lst-sub"]']); assert.deepEqual(overrideHits('[CLASS~=lst-sum i]{gap:99px}'), ['[CLASS~=lst-sum i]']); assert.deepEqual(overrideHits('[|class~="lst-reason"]{all:unset}'), ['[class~="lst-reason"]']); assert.deepEqual(overrideHits('[class*="lst-titl"]{padding:99px}'), ['[class~="lst-title"]']); assert.deepEqual(overrideHits('[data-class~="lst-title"]{padding:99px}'), []); assert.deepEqual(overrideHits('[class~="lst-title-x"]{padding:99px}'), []); assert.deepEqual(overrideHits('[class~="other"]{padding:99px}'), []); const inlineStyleHits = (text, anyTag) => [...decodeRefs(text).matchAll(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g)].filter(m => { const style = m[0].match(/(?<![\w:-])(?:v-bind:style|:style|style)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i)?.[1] ?? ''; return (anyTag || /\b(?:lst-steps|lst-title|lst-sub|lst-sum|lst-reason)\b/.test(m[0])) && /(?<![\w-])(?:(?:padding|margin|scroll-padding|scroll-margin)(?:-[a-z]+)*|gap|row-gap|column-gap|border-spacing|shape-margin|all)\s*[:=]|(?<![\w-])(?:padding|margin|rowGap|columnGap)[A-Z]\w*\s*:/i.test(style) }).map(m => m[0].slice(0, 80)); for (const f of referencing) assert.deepEqual(inlineStyleHits(read(`ui/${f}`), true), [], `ui/${f} 引用頁元素 style 屬性不應寫間距或 all，要在同一張 PR 更新這支守門`); for (const f of uiFiles.filter(f => /\.(?:html|mjs|js)$/i.test(f))) assert.deepEqual(inlineStyleHits(read(`ui/${f}`), false), [], `ui/${f} 遷移 class 元素 style／:style 屬性不應寫間距或 all，要在同一張 PR 更新這支守門`); assert.equal(inlineStyleHits('<div class="lst-title" style="padding:99px">', true).length, 1, '引用頁 style 屬性間距要被抓到'); assert.equal(inlineStyleHits("<p class='lst-sub' :style=\"{margin:'99px'}\">", false).length, 1, '遷移 class :style 間距要被抓到'); assert.deepEqual(inlineStyleHits('<div class="lst-title" style="color:red">', false), [], '遷移 class style 非間距不誤殺'); assert.deepEqual(inlineStyleHits('<div class="other" style="padding:99px">', false), [], '非遷移 class style 間距不在本守門範圍'); assert.deepEqual(overrideHits('[class*="lst"]{padding:99px}'), ['[class~="lst-title"]']); assert.deepEqual(overrideHits('[class$="title"]{padding:99px}'), ['[class~="lst-title"]']); assert.deepEqual(overrideHits('[class|="lst"]{padding:99px}'), ['[class~="lst-title"]']); assert.deepEqual(overrideHits('[class*="lst-other"]{padding:99px}'), []); assert.deepEqual(overrideHits('[class*="other"]{padding:99px}'), []); assert.equal(inlineStyleHits('<div class="lst-title" style="padding-top:99px">', false).length, 1, 'style 長邊間距要被抓到'); assert.equal(inlineStyleHits('<div class="lst-title" style=padding:99px>', false).length, 1, 'style 無引號間距要被抓到'); assert.equal(inlineStyleHits('<p class="lst-sub" v-bind:style="{paddingTop:\'99px\'}">', false).length, 1, 'v-bind:style camelCase 間距要被抓到'); assert.equal(inlineStyleHits('<div class="lst-title" title=">" style="padding:99px">', false).length, 1, '屬性值含 > 時 style 間距仍要被抓到'); assert.deepEqual(inlineStyleHits('<div class="lst-title" style="--padding:99px">', false), [], '自訂變數 --padding 不誤殺')
  assert.deepEqual(spClasses, ['lst-steps', 'lst-title', 'lst-sub', 'lst-sum', 'lst-reason'], 'launch-stage.css 用到 var(--sp-…) 的 class 應恰為實測五個，新增要在同一張 PR 更新這支守門並確認載入頁有 kit.css')
  const toastDir = path.join(root, 'ui/pages/toast'); const toastFiles = fs.readdirSync(toastDir, { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => fs.statSync(path.join(toastDir, f)).isFile()).map(f => `ui/pages/toast/${f}`)
  assert.ok(toastFiles.includes('ui/pages/toast/toast.html') && toastFiles.length >= 2, `只找到 ${toastFiles.length} 個 toast 檔`)
  assert.deepEqual(kitlessClassViolations(read('ui/pages/toast/toast.html'), toastFiles.map(file => ({ file, text: read(file) })), spClasses), [], 'toast 還沒載入 kit.css，要先讓 toast 載入 kit.css 才能用遷移的間距規則')
  const toastProbe = [{ file: 'ui/pages/toast/sub/probe.js', text: '<div class="lst-title">' }]; const toastExpected = ['ui/pages/toast/sub/probe.js 用到 lst-title']
  assert.deepEqual(kitlessClassViolations('<!-- themes/base/kit.css -->', toastProbe, ['lst-title']), toastExpected); assert.deepEqual(kitlessClassViolations('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->', toastProbe, ['lst-title']), toastExpected)
  assert.equal(loadsKitCss('themes/base/kit.css'), false); assert.equal(loadsKitCss('<link data-href="../../themes/base/kit.css">'), false); assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css.evil">'), false); assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css">'), true); assert.equal(loadsKitCss("<link rel='stylesheet' href='../../themes/base/kit.css'>"), true); assert.equal(loadsKitCss('<LINK REL=stylesheet HREF=../../themes/base/kit.css>'), true)
  assert.equal(loadsKitCss('<link rel=stylesheet href=../../themes/base/kit.css/>'), false); assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css"/>'), true); assert.equal(loadsKitCss('<link rel=stylesheet href=../../themes/base/kit.css />'), true); assert.deepEqual(kitlessClassViolations('<link rel="stylesheet" href="../../themes/base/kit.css">', toastProbe, ['lst-title']), [])
})
test('#2105 kit.css 載入判定、間距掃描器與共用圓角掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋／字串／模板字串也不算，TOKENS 凍結不可改值', () => {
  const text = read('test/ui/token-spacing-launch-stage-2105.test.mjs')
  assert.doesNotMatch(text, /\.includes\(\s*['"]themes\/base\/kit\.css['"]\s*\)/, 'launch-stage 守門不准用字串包含判定 kit.css 載入')
  assert.equal(Object.isFrozen(TOKENS), true, 'TOKENS 要凍結，不准改值繞過 token 前提')
  assert.deepEqual(TOKENS, { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' })
  assert.throws(() => { TOKENS['--sp-2'] = '9px' }, TypeError, '改 TOKENS 的值要丟錯')
  assert.equal(TOKENS['--sp-2'], '8px')
  const exactImports = SCANNER_IMPORT + '\n' + RADIUS_IMPORT + '\n' + KIT_IMPORT + '\n' + SHEET_IMPORT + '\n' + GUARD_IMPORT
  assert.deepEqual(importViolations(text), [], 'launch-stage 守門要完整匯入共用間距掃描器、共用圓角掃描器、loadsKitCss 與 sheetLive 且不准本地遮蔽')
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
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive']) {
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
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive']) {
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
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive']) {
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
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive']) {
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
    for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive']) for (const make of ltBypasses) {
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
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive']) for (const value of ['{}', 'function() {}', 'class {}', '() => {}']) for (const sep of ['\n', ' ', '\r', '\u2028']) for (const cont of ["['m'](", '*m(', '`t`(']) {
    const code = 'class C { x = ' + value + sep + cont + name + ') }'
    assert.deepEqual(importViolations(exactImports + '\n' + code), [], '欄位值延續呼叫不誤殺：' + JSON.stringify(code))
  }
})
