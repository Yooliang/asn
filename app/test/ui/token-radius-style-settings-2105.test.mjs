import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'
import { sheetLive } from '../helpers/sheet-live-2105.mjs'
import { RADIUS_TOKENS, radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs, stripHtmlComments, stripJsComments } from '../helpers/js-import-guard-2105.mjs'
import { TOKENS as SP_TOKENS, maskCommentsAndStrings, stripCssComments, spDefinitions } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const SCANNER_IMPORT = "import { RADIUS_TOKENS, radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'"
const KIT_IMPORT = "import { loadsKitCss } from '../helpers/kit-css-load.mjs'"
const SHEET_IMPORT = "import { sheetLive } from '../helpers/sheet-live-2105.mjs'"
const GUARD_IMPORT = "import { boundNames, lexJs, stripHtmlComments, stripJsComments } from '../helpers/js-import-guard-2105.mjs'"
const SPACING_IMPORT = "import { TOKENS as SP_TOKENS, maskCommentsAndStrings, stripCssComments, spDefinitions } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'"
const EXACT_IMPORTS = Object.freeze([SCANNER_IMPORT, KIT_IMPORT, SHEET_IMPORT, GUARD_IMPORT, SPACING_IMPORT])
const BANNED_NAMES = Object.freeze(['RADIUS_TOKENS', 'scanRadius', 'radiusDefinitions', 'tokenPropertyRegistrations', 'loadsKitCss', 'sheetLive', 'linkTags', 'tagAttrs', 'resolveHref', 'decodeEntities', 'entityChar', 'NAMED_ENTITIES', 'RAW_TEXT', 'BREAKOUT', 'INTEGRATION', 'boundNames', 'lexJs', 'stripJsComments', 'stripHtmlComments', 'scan', 'declsOf', 'radiusDecls', 'maskCommentsAndStrings', 'stripCssComments', 'customProps', 'hardcodedPx', 'pxByProp', 'varSpans', 'plainPx', 'propertyInitialValues', 'cssTrim', 'SP_TOKENS', 'spDefinitions', 'TOKENS', 'EXACT', 'RADIUS_NAME', 'TOKEN_NAME', 'RADIUS_VAR', 'SP_NAME'])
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
const radiusVarRefs = css => scanRadius(css).radius.flatMap(d => [...d.value.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc).matchAll(/(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/g)].map(m => m[1]))
const cssUnescape = text => text.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc)
const LOOSE_ENTITIES = { sol: '/', bsol: '\\', period: '.', colon: ':', percnt: '%', hyphen: '-', Tab: '\t', NewLine: '\n', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decodeLooseEntities = text => text.replace(/&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|(sol|bsol|period|colon|percnt|hyphen|Tab|NewLine|amp|lt|gt|quot|apos);)/g, (_, hex, dec, named) => named ? LOOSE_ENTITIES[named] : String.fromCodePoint(parseInt(hex ?? dec, hex ? 16 : 10)))
const decodePct = text => text.replace(/%([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
const decodeRefs = text => { const vars = {}; for (const m of text.matchAll(/(?:^|[;\n{>,(])\s*(?:let|const|var)?\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*(\+?=)\s*(['"`])((?:\\.|(?!\3)[^\\])*)\3/g)) (vars[m[1]] ??= []).push(m[2] === '+=' ? (vars[m[1]].at(-1) ?? '') + m[4] : m[4]); let joined = text.replace(/\\(?:\r\n|[\n\r\u2028\u2029])/g, ''); for (const [name, values] of Object.entries(vars)) for (const value of values) joined += ';' + text.replace(new RegExp('(?<![\\w$])' + name.replace(/[.$]/g, '\\$&') + '(?![\\w$])', 'g'), "'" + value.replace(/'/g, '') + "'"); return decodePct(decodePct(joined.replace(/['"`]\s*\+\s*['"`]/g, '').replace(/\batob\(\s*['"`]\s*([A-Za-z0-9+/=_-]+(?:\s+[A-Za-z0-9+/=_-]+)*)\s*['"`]\s*\)/g, (_, b64) => { try { const clean = b64.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/'); return Buffer.from(clean + '='.repeat((4 - clean.length % 4) % 4), 'base64').toString('latin1') } catch { return _ } }).replace(/(?:String\.)?fromCharCode\(\s*((?:0[xX][0-9a-fA-F]+|[0-9]+)(?:\s*,\s*(?:0[xX][0-9a-fA-F]+|[0-9]+))*)\)/g, (_, nums) => nums.split(',').map(n => String.fromCharCode(Number(n.trim()))).join('')).replace(/(?:String\.)?fromCodePoint\(\s*((?:0[xX][0-9a-fA-F]+|[0-9]+)(?:\s*,\s*(?:0[xX][0-9a-fA-F]+|[0-9]+))*)\)/g, (_, nums) => nums.split(',').map(n => String.fromCodePoint(Number(n.trim()))).join('')).replace(/\[\s*((?:['\"`][^'\"`]*['\"`]\s*,\s*)*['\"`][^'\"`]*['\"`])\s*\]\s*\.join\(\s*(['\"`])([^'\"`]*)\2\s*\)/g, (_, items, _q, sep) => [...items.matchAll(/['\"`]([^'\"`]*)['\"`]/g)].map(m => m[1]).join(sep)).replace(/['"`]([^'"`]+)['"`]\s*\.\s*split\(\s*(['"`])\2\s*\)\s*\.\s*reverse\(\)\s*\.\s*join\(\s*(['"`])\3\s*\)/g, (_, str) => [...str].reverse().join(''))).replace(/&#x([0-9a-fA-F]+);?/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/&#(\d+);?/g, (_, dec) => String.fromCharCode(Number(dec))).replace(/&hyphen;/gi, '-').replace(/&colon;/gi, ':').replace(/&percnt;/gi, '%').replace(/&period;/gi, '.').replace(/&Tab;/g, '\t').replace(/&NewLine;/g, '\n').replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\(.)/g, '$1').replace(/[\t\n\r]/g, '')) }
const stripLineComments = (text, maskCss = maskCommentsAndStrings) => /^\s*</.test(text) ? stripHtmlComments(text, maskCss) : stripJsComments(text)
const referencesSheet = (page, html) => /style-settings\.css/i.test(decodeRefs(stripLineComments(html, stripCssComments)).replace(/\\/g, '/').replace(/['"`+$\s{}]/g, '')) || sheetLive(page, decodePct(html).replace(/\smedia\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '').replace(/\sdisabled(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?(?=[\s/>])/gi, ''), 'parts/style-settings.css')
const redefinesToken = text => { const bare = decodeRefs(stripLineComments(text.replace(/(?<!\\)\\[tnrfv]/g, ' '))); const flat = bare.replace(/\$\{/g, '').replace(/['\"`+\s{}]/g, ''); return /(?:(?<![\w$\u0080-\uFFFF-])setProperty\]?\)*\??\.?\(\(*|(?<![\w$\u0080-\uFFFF-])registerProperty\]?\)*\??\.?\(.{0,500}?(?:(?<![\w$\u0080-\uFFFF-])\[?name\]?:\(*|(?:(?<![\w$\u0080-\uFFFF-])name|(?<![\w$\u0080-\uFFFF-])get(?:name|\[name\]))\(\)return\(*))--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])/.test(flat) || /(?<![\w\u0080-\uFFFF-])--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])(?:\s|\/\*[\s\S]*?\*\/)*:|@property(?:\s|\/\*[\s\S]*?\*\/)*--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])/i.test(bare) || (/(?<![\w$\u0080-\uFFFF-])setProperty(?![\w$\u0080-\uFFFF])/.test(bare) && /(?<!var\(\s*)--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])/i.test(bare)) || (/(?<![\w$\u0080-\uFFFF-])registerProperty(?![\w$\u0080-\uFFFF])/.test(bare) && /(?<!var\(\s*)--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])/i.test(bare.replace(/(?:rename|\$name|éname)['\"`]?\s*:\s*['\"`]--(?:radius-1|sp-[1-5])['\"`]/g, '').replace(/(?:\$getname|égetname|'-getname'|\$get\['name'\])\s*\(\)\s*\{\s*return\s*['\"`]--(?:radius-1|sp-[1-5])['\"`]\s*\}/g, ''))) || /['\"`]--(?:radius-1|sp-[1-5])['\"`]\s*\]\s*=(?!=)/.test(bare) }
const allCornerShapeProps = css => [...cssUnescape(maskCommentsAndStrings(css)).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(all|(?:-[a-z]+-)?corner(?:-[a-z]+)*-shape)[ \t\n\r\f]*:/gi)].map(m => m[1].toLowerCase())
test('#2105 token 前提：kit.css 的 --radius-1 恰定義一處、在 :root 且為 4px，全樹其他 CSS 不重定義，間距 token 定義恰釘', () => {
  const defs = radiusDefinitions(read('ui/themes/base/kit.css'))
  assert.deepEqual(defs, [{ token: '--radius-1', value: '4px' }], 'kit.css 的 --radius-1 應恰定義一處且為 4px')
  const kitRoot = { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px', '--radius-1': '4px' }
  assert.deepEqual(kitScopeDefs(read('ui/themes/base/kit.css')), { root: kitRoot, mBody: {} }, 'kit.css 的 --radius-1 與 --sp-1～--sp-5 要定義在頂層 :root，搬錯選擇器或作用域不算')
  assert.notDeepEqual(kitScopeDefs('.never{--radius-1:4px}'), { root: kitRoot, mBody: {} })
  assert.notDeepEqual(kitScopeDefs('.m-body{--radius-1:4px}'), { root: kitRoot, mBody: {} })
  assert.notDeepEqual(kitScopeDefs('@media print{:root{--radius-1:4px}}'), { root: kitRoot, mBody: {} })
  assert.notDeepEqual(kitScopeDefs('@property --radius-1{initial-value:4px}'), { root: kitRoot, mBody: {} })
  for (const fake of ['/* :root{--radius-1:4px} */', '.a{content:":root{--radius-1:4px}"}', 'html:root{--radius-1:4px}', ':root:hover{--radius-1:4px}', ':root,.never{--radius-1:4px}']) assert.notDeepEqual(kitScopeDefs(fake + ':root{--sp-1:4px;--sp-2:8px;--sp-3:12px;--sp-4:16px;--sp-5:24px}'), { root: kitRoot, mBody: {} }, fake); assert.equal(radiusDefinitions(':root{--radius-1:9px}:root{--radius-1:4px}').length, 2, '重複 :root 定義靠定義數恰釘擋')
  assert.notDeepEqual(kitScopeDefs(':root{--radius-1:4px}.never{--sp-1:4px;--sp-2:8px;--sp-3:12px;--sp-4:16px;--sp-5:24px}'), { root: kitRoot, mBody: {} })
  const cssFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css') && f !== 'themes/base/kit.css')
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 支其他 CSS，守門可能是空的`)
  assert.deepEqual(tokenPropertyRegistrations(read('ui/themes/base/kit.css')), [], 'kit.css 不應以 @property 註冊 --radius-1／--sp-1～--sp-5，註冊會改變繼承、掏空 token 前提')
  assert.doesNotMatch(maskCommentsAndStrings(read('ui/themes/base/kit.css')), /@import(?![\w-])/i, 'kit.css 不應以 @import 帶入未掃的樣式重定義 token')
  for (const f of cssFiles) {
    assert.deepEqual(radiusDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --radius-1`)
    assert.deepEqual(spDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --sp-1～--sp-5，間距 token 備援豁免靠這組定義`)
    assert.deepEqual(tokenPropertyRegistrations(read(`ui/${f}`)), [], `ui/${f} 不應以 @property 註冊 --radius-1／--sp-1～--sp-5，沒給 initial-value 的註冊也會改變繼承`)
    assert.doesNotMatch(maskCommentsAndStrings(read(`ui/${f}`)), /@import(?![\w-])/i, `ui/${f} 不應以 @import 帶入未掃的樣式重定義 token`)
  }
  assert.deepEqual(tokenPropertyRegistrations('@property --radius-1{syntax:"*";inherits:false}'), ['--radius-1'])
  assert.deepEqual(tokenPropertyRegistrations('@property --sp-2{syntax:"*";inherits:false}'), ['--sp-2'])
  assert.deepEqual(tokenPropertyRegistrations('/* @property --radius-1{inherits:false} */ .a{border-radius:var(--radius-1)}'), [])
  assert.deepEqual(tokenPropertyRegistrations('.a{content:"@property --radius-1"}'), [])
  assert.deepEqual(tokenPropertyRegistrations('@property --radius\\-1{inherits:false}'), ['--radius-1'])
  assert.deepEqual(tokenPropertyRegistrations('@property --radius-10{inherits:false}'), [])
  assert.deepEqual(tokenPropertyRegistrations('@propert\\79 --radius-1{inherits:false}'), ['--radius-1'], '跳脫 @property 關鍵字字尾遮罩後與變數名黏連，也要認出 token 註冊')
  assert.deepEqual(tokenPropertyRegistrations('@propert\\79\t--sp-2{inherits:false}'), ['--sp-2']); assert.deepEqual(tokenPropertyRegistrations('@property --radius-1{syntax:"<length>";inherits:false;initial-value:9px}'), ['--radius-1'], '改值註冊也要擋'); assert.deepEqual(tokenPropertyRegistrations('@property--radius-10{inherits:false}'), []); assert.deepEqual(tokenPropertyRegistrations('@propertyx--radius-1{inherits:false}'), [])
  assert.match(maskCommentsAndStrings('@import url("evil.css");'), /@import(?![\w-])/i); assert.match(maskCommentsAndStrings('@\\69mport url("evil.css");'), /@import(?![\w-])/i, '跳脫 @import 也要認')
  assert.doesNotMatch(maskCommentsAndStrings('/* @import url("evil.css"); */ .a{border-radius:6px}'), /@import(?![\w-])/i)
  const uiFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/'))
  const pageFiles = uiFiles.filter(f => /\.html$/i.test(f))
  assert.ok(pageFiles.length >= 5, `只掃到 ${pageFiles.length} 支頁面，內嵌 style 前提可能是空的`)
  for (const f of pageFiles) { const text = read(`ui/${f}`), bare = text.replace(/<!--|-->/g, ';').replace(/[<>]/g, ';'); assert.deepEqual(radiusDefinitions(bare), [], `ui/${f} 內嵌 style 不應重定義 --radius-1`); assert.deepEqual(spDefinitions(bare), [], `ui/${f} 內嵌 style 不應重定義 --sp-1～--sp-5`); assert.deepEqual(tokenPropertyRegistrations(bare), [], `ui/${f} 內嵌 style 不應以 @property 註冊 --radius-1／--sp-1～--sp-5`); for (const m of text.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) { const decl = decodeLooseEntities(m[1] ?? m[2] ?? m[3]); assert.deepEqual(radiusDefinitions('.x{' + decl + '}'), [], `ui/${f} style 屬性不應重定義 --radius-1`); assert.deepEqual(spDefinitions('.x{' + decl + '}'), [], `ui/${f} style 屬性不應重定義 --sp-1～--sp-5`) } }
  for (const f of uiFiles.filter(f => /\.(?:mjs|js|html)$/i.test(f))) assert.equal(redefinesToken(read(`ui/${f}`)), false, `ui/${f} 不應以 setProperty／registerProperty／括號賦值等在執行期重定義 --radius-1／--sp-1～--sp-5（字串拼接、編碼、實體都算），新增要在同一張 PR 更新這支守門`); assert.equal(redefinesToken('const a = 1\n"//"; el.style.setProperty(\'--radius-1\',\'9px\')'), true, 'ASI 字串後接真碼要被抓到'); assert.equal(redefinesToken('import "//x"; el.style.setProperty(\'--radius-1\',\'9px\')'), true, 'import 字串後接真碼要被抓到'); assert.equal(redefinesToken("fn()`//`; el.style.setProperty('--radius-1','9px')"), true, '標籤範本後接真碼要被抓到'); assert.equal(redefinesToken('const x = 1 + +"//"; el.style.setProperty(\'--radius-1\',\'9px\')'), true, '一元加號字串後接真碼要被抓到'); assert.equal(redefinesToken('const n = ({ a: 1 } / 2); const t = "/*"; el.style.setProperty(\'--radius-1\',\'9px\'); const u = "*/"'), true, '物件除號後接真碼要被抓到'); assert.equal(redefinesToken('<p>don\'t</p><div style="--radius-1/*x*/:9px">'), true, 'HTML inline style 夾註解要被抓到'); assert.equal(redefinesToken('<script>const t = "//"; el.style.setProperty(\'--radius-1\',\'9px\')</script>'), true, 'script 字串後接真碼要被抓到'); assert.equal(redefinesToken("el.style['--radius-1'] === '9px'"), false, '括號讀取比對不誤殺'); assert.equal(redefinesToken("<!-- el.style.setProperty('--radius-1','9px') -->"), false, 'HTML 註解不誤殺'); assert.equal(redefinesToken('<style>/* --radius-1:9px */ .a{border-radius:var(--radius-1)}</style>'), false, 'style 註解不誤殺'); assert.equal(redefinesToken("<script>// el.style.setProperty('--radius-1','9px')</script>"), false, 'script 行註解不誤殺'); for (const hit of ['<script data-x=">">const a="/*";el.style.setProperty(\'--radius-1\',\'9px\');const b="*/"</script>', '<style>.a{content:"/*"}:root{--radius-1:9px}.b{content:"*/"}</style>', '<button onclick="const a=&quot;/*&quot;;el.style.setProperty(atob(\'LS1yYWRpdXMtMQ==\'),\'9px\');const b=&quot;*/&quot;">x</button>', '<a title="<!--"></a><script>el.style.setProperty(\'--radius-1\',\'9px\')</script><a title="-->"></a>', '<textarea><!--</textarea><script>el.style.setProperty(\'--radius-1\',\'9px\')</script><textarea>--></textarea>', '<button onclick="// c&NewLine;el.style.setProperty(\'--radius-1\',\'9px\')">x</button>', "(n='--radius-');n+='1';el.style.setProperty(n,'9px')", "o={};o.n='--radius-';o.n+='1';el.style.setProperty(o.n,'9px')"]) assert.equal(redefinesToken(hit), true, 'HTML 分支重定義 --radius-1 要被抓到：' + hit); assert.equal(redefinesToken('<style>.a{content:"/* --radius-1:9px */"}</style>'), false, 'content 字串內註解樣式不誤殺')
  assert.equal(redefinesToken('<style>:root{--radius-1:9px}</style>'), true, '頁面 style 區塊重定義要被抓到'); assert.equal(redefinesToken('el.style.cssText = "--radius-1/*x*/:9px"'), true, 'cssText 內 token 名夾 CSS 註解重定義要被抓到'); assert.equal(redefinesToken("if (x)/\\//.test(s);el.style.setProperty('--radius-1','9px')"), true, '控制括號後正規式同行 setProperty 要被抓到'); assert.equal(redefinesToken("const n=a++ / b;const t='/*';el.style.setProperty('--radius-1','9px');const u='*/'"), true, '後置 ++ 接除號後字串夾真碼要被抓到'); assert.equal(redefinesToken("<p>don't</p><script>const a='//';el.style.setProperty('--radius-1','9px')</script>"), true, 'HTML 撇號後 script 重定義要被抓到'); assert.equal(redefinesToken("const a='x',p='--radius-';el.style.setProperty(p+'1','9px')"), true, '逗號宣告變數拼接要被抓到'); assert.equal(redefinesToken("const $p='--radius-';el.style.setProperty($p+'1','9px')"), true, '$ 識別字變數拼接要被抓到'); assert.equal(redefinesToken("let p='--radius-';el.style.setProperty(p+'1','9px');p='safe'"), true, '事後重新賦值變數拼接要被抓到'); assert.equal(redefinesToken("document.documentElement.style.setProperty(atob(' LS1yYWRpdXMtMQ== '),'9px')"), true, 'atob 引號內前後空白要被抓到')
  assert.equal(redefinesToken('<body style="--radius-1:9px">'), true, 'style 屬性重定義要被抓到')
  assert.equal(redefinesToken('<body style="--radius-1&#58;9px">'), true, '實體編碼冒號重定義要被抓到')
  assert.equal(redefinesToken('<body style="--radius&#45;1:9px">'), true, '實體編碼連字號重定義要被抓到')
  assert.equal(redefinesToken('<body style="--radius&#x2d;1:9px">'), true, '十六進位實體重定義要被抓到')
  assert.equal(redefinesToken("el.style.setProperty('--radius'+'-1','9px')"), true, '字串拼接 setProperty 重定義要被抓到'); assert.equal(redefinesToken("const a='//';document.documentElement.style.setProperty('--radius-1','9px')"), true, '字串含 // 後接 setProperty 要被抓到'); assert.equal(redefinesToken("const a='/*';document.documentElement.style.setProperty('--radius-1','9px');const b='*/'"), true, '字串含 /* 後接 setProperty 要被抓到'); assert.equal(redefinesToken("const p='--radius';document.documentElement.style.setProperty(p+'-1','9px')"), true, '變數拼接組 token 名要被抓到'); assert.equal(redefinesToken('document.documentElement.style.setProperty(String.fromCharCode(0x2d,0x2d,0x72,0x61,0x64,0x69,0x75,0x73,0x2d,0x31),"9px")'), true, 'fromCharCode 十六進位組 token 名要被抓到'); assert.equal(redefinesToken("document.documentElement.style.setProperty(atob('LS1y YWRpdXMtMQ=='),'9px')"), true, 'atob 含空白組 token 名要被抓到'); assert.equal(redefinesToken("document.documentElement.style.setProperty('--radius-\\\n1','9px')"), true, '字串續行組 token 名要被抓到'); assert.equal(redefinesToken("const p='--radius-1';document.documentElement.setAttribute('style',p+':9px')"), true, '變數加 setAttribute style 重定義要被抓到')
  const spDefs = spDefinitions(read('ui/themes/base/kit.css'))
  for (const [tok, value] of Object.entries(SP_TOKENS)) {
    assert.deepEqual(spDefs.filter(d => d.token === tok).map(d => d.value), [value], `${tok} 應在 kit.css 恰定義一次且為 ${value}`)
  }
  assert.deepEqual(radiusDefinitions(':root{--radius-1:9px;--radius-1:10px}').map(d => d.value), ['9px', '10px'])
  assert.deepEqual(radiusDefinitions('/* --radius-1:9px */ .a{border-radius:var(--radius-1)}'), [])
  assert.deepEqual(radiusDefinitions('@property --radius-1{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--radius-1', value: '9px' }])
  assert.deepEqual(radiusDefinitions('/* @property --radius-1{initial-value:9px} */ .a{border-radius:var(--radius-1)}'), [])
  assert.deepEqual(radiusDefinitions('.a{content:";--radius-1:9px"}'), [])
  assert.deepEqual(radiusDefinitions(':root{--radius\\-1:9px}'), [{ token: '--radius-1', value: '9px' }])
  assert.deepEqual(radiusDefinitions('@property --radius\\-1{initial\\-value:9px}'), [{ token: '--radius-1', value: '9px' }]); assert.deepEqual(radiusDefinitions('@propert\\79 --radius-1{initial-value:9px}'), [{ token: '--radius-1', value: '9px' }])
  assert.match(maskCommentsAndStrings(read('ui/themes/base/mobile.css')), /--btn-radius[ \t\n\r\f]*:[ \t\n\r\f]*8px\b/, '--btn-radius 在 mobile.css 覆寫為 8px，所以是語意 token、不是 --radius-1 的別名')
  assert.match(maskCommentsAndStrings(read('ui/themes/shared/skin-common.css')), /--btn-radius[ \t\n\r\f]*:[ \t\n\r\f]*10px\b/, '--btn-radius 在 skin-common.css 覆寫為 10px，所以是語意 token、不是 --radius-1 的別名')
})

test('#2105 style-settings 圓角：宣告數恰釘（圓角 67 條、間距 349 條）、圓角屬性／值恰為實測、寫死 px 恰五十處、等值 4px 寫死零處、token 用處恰 7、間距寫死恰一百三十六處，新增寫死／非 px／間接引用都要更新守門', () => {
  const css = read('ui/parts/style-settings.css')
  const found = scanRadius(css)
  assert.equal(found.decls.length, 416, `style-settings.css 圓角／間距宣告應恰為實測 416 條，掃到 ${found.decls.length} 條，新增宣告（非 px 圓角、scroll 間距都算）要在同一張 PR 更新這支守門`)
  assert.equal(found.radius.length, 67, `style-settings.css 圓角宣告應恰為實測 67 條，掃到 ${found.radius.length} 條`)
  assert.equal(found.spacing.length, 349, `style-settings.css 間距宣告應恰為實測 349 條，掃到 ${found.spacing.length} 條`)
  assert.deepEqual(found.radius.map(d => `${d.prop}:${d.value}`), ["border-radius:10px", "border-radius:10px", "border-radius:6px", "border-radius:10px", "border-radius:6px", "border-radius:50%", "border-radius:6px", "border-radius:6px", "border-radius:6px", "border-radius:5px", "border-radius:6px", "border-radius:6px", "border-radius:5px", "border-radius:6px", "border-radius:var(--radius-1)", "border-radius:3px", "border-radius:var(--radius-1)", "border-radius:5px", "border-radius:3px", "border-radius:3px", "border-radius:3px", "border-radius:8px", "border-radius:11px", "border-radius:50%", "border-radius:8px", "border-radius:50%", "border-radius:6px", "border-radius:var(--sp-2)", "border-radius:6px", "border-radius:2px", "border-radius:3px", "border-radius:3px 3px 0 0", "border-radius:var(--radius-1)", "border-radius:6px", "border-radius:9px", "border-radius:5px", "border-radius:3px", "border-radius:6px", "border-radius:2px", "border-radius:2px", "border-radius:6px", "border-radius:50%", "border-radius:10px", "border-radius:var(--radius-1)", "border-radius:var(--radius-1)", "border-radius:6px", "border-radius:var(--radius-1)", "border-radius:50%", "border-radius:6px", "border-radius:var(--radius-1)", "border-radius:8px", "border-radius:7px", "border-radius:10px", "border-radius:14px", "border-radius:9px", "border-radius:6px", "border-radius:50%", "border-radius:0", "border-radius:9px", "border-radius:16px", "border-radius:8px", "border-radius:8px", "border-radius:8px", "border-radius:8px", "border-radius:50%", "border-radius:50%", "border-radius:0"], 'style-settings.css 圓角宣告屬性與值應恰為實測六十七處，換值、換成四角分寫或廠商前綴、新增都要在同一張 PR 更新這支守門')
  assert.deepEqual(found.px.map(d => d.px), ["10px", "10px", "6px", "10px", "6px", "6px", "6px", "6px", "5px", "6px", "6px", "5px", "6px", "3px", "5px", "3px", "3px", "3px", "8px", "11px", "8px", "6px", "6px", "2px", "3px", "3px", "3px", "6px", "9px", "5px", "3px", "6px", "2px", "2px", "6px", "10px", "6px", "6px", "8px", "7px", "10px", "14px", "9px", "6px", "9px", "16px", "8px", "8px", "8px", "8px"], 'style-settings.css 寫死圓角 px 應恰為實測五十處，換值或新增都要在同一張 PR 更新這支守門')
  assert.deepEqual(found.exact, [], '等於 --radius-1 的寫死 4px 應恰為零處，新增的要改 var(--radius-1)')
  assert.equal(found.tokenUses, 7, `圓角 token 用處應恰為實測 7 處，掃到 ${found.tokenUses} 處，遷移時要在同一張 PR 更新這支守門`)
  assert.deepEqual(found.spacingPx.map(d => d.px), ["10px", "10px", "7px", "2px", "6px", "6px", "10px", "6px", "10px", "10px", "1px", "10px", "10px", "10px", "6px", "10px", "2px", "7px", "10px", "6px", "7px", "10px", "6px", "6px", "6px", "10px", "6px", "10px", "5px", "6px", "6px", "6px", "10px", "2px", "2px", "10px", "6px", "2px", "2px", "6px", "2px", "6px", "5px", "10px", "10px", "10px", "6px", "10px", "6px", "6px", "2px", "6px", "2px", "3px", "10px", "6px", "3px", "1px", "9px", "10px", "6px", "10px", "10px", "6px", "6px", "7px", "7px", "14px", "6px", "22px", "14px", "6px", "10px", "14px", "14px", "10px", "10px", "6px", "5px", "3px", "2px", "2px", "3px", "5px", "6px", "1px", "9px", "2px", "2px", "1px", "6px", "6px", "10px", "2px", "2.5px", "6px", "14px", "10px", "14px", "2px", "10px", "7px", "10px", "2px", "14px", "6px", "14px", "14px", "6px", "6px", "48px", "10px", "6px", "10px", "10px", "10px", "6px", "10px", "6px", "6px", "2px", "2px", "3px", "3px", "10px", "6px", "6px", "10px", "2px", "10px", "10px", "14px", "5px", "6px", "10px", "2px"], 'style-settings.css 間距寫死 px 應恰為實測一百三十六處，換值、換成非 px 單位或新增都要在同一張 PR 更新這支守門')
  assert.deepEqual(found.spacing.map(d => `${d.prop}:${d.value}`), ["gap:10px", "margin:var(--sp-2) 0 0", "padding-bottom:var(--sp-1)", "margin-top:0", "gap:var(--sp-2)", "margin:var(--sp-2) 0 0", "padding-bottom:var(--sp-1)", "margin-top:0", "margin:0", "padding:0", "margin:0", "padding:0", "gap:10px", "padding:7px 2px", "padding:0 var(--sp-2)", "margin-left:auto", "padding:0 var(--sp-2)", "margin-left:auto", "margin-left:auto", "margin-left:0", "gap:6px", "margin-left:auto", "gap:var(--sp-2)", "gap:var(--sp-2)", "margin:0", "padding:0", "gap:6px", "gap:10px", "padding:6px 10px", "margin-left:auto", "gap:var(--sp-3)", "margin:0 0 var(--sp-2) auto", "column-gap:10px", "margin-left:auto", "gap:var(--sp-1)", "gap:var(--sp-2)", "gap:var(--sp-2)", "margin:0", "padding:1px var(--sp-2)", "margin:0", "padding:0", "gap:var(--sp-2)", "padding:0 10px 0 0", "gap:var(--sp-2)", "padding:10px 0 10px var(--sp-3)", "padding:0", "padding:var(--sp-1) var(--sp-2)", "margin-right:6px", "gap:var(--sp-2)", "padding-bottom:10px", "gap:var(--sp-1)", "gap:var(--sp-3)", "margin-top:var(--sp-3)", "gap:var(--sp-2) var(--sp-4)", "margin:0", "margin:0", "gap:var(--sp-2)", "gap:var(--sp-2)", "margin:0", "gap:var(--sp-2)", "padding:var(--sp-3)", "margin:0", "margin:0", "margin:0", "padding:0", "gap:var(--sp-1)", "gap:var(--sp-2)", "padding:var(--sp-1) 0", "gap:var(--sp-2)", "margin:0", "padding:0", "gap:var(--sp-2)", "margin-top:var(--sp-3)", "padding:2px 0", "margin:var(--sp-2) 0 0", "padding:0", "gap:var(--sp-2)", "padding:0 var(--sp-3) 0 0", "gap:var(--sp-2)", "padding:7px var(--sp-3)", "margin-left:10px", "gap:var(--sp-2)", "margin:0", "gap:var(--sp-2)", "gap:var(--sp-2)", "margin:0", "padding:0", "gap:6px", "gap:var(--sp-2)", "padding:7px 10px", "gap:6px", "gap:var(--sp-2)", "margin:0 0 var(--sp-3)", "margin-top:var(--sp-1)", "gap:var(--sp-1)", "margin:0 0 var(--sp-2)", "margin:0 0 var(--sp-2)", "gap:var(--sp-1)", "margin-top:6px", "padding:var(--sp-2)", "gap:6px", "margin:0", "padding:0", "gap:var(--sp-3)", "gap:var(--sp-3)", "gap:var(--sp-1)", "margin-left:auto", "padding:var(--sp-2) 10px", "gap:6px", "padding:var(--sp-2) 10px", "margin:5px 0", "margin:6px 0", "padding:6px var(--sp-2)", "gap:var(--sp-1)", "margin-bottom:var(--sp-2)", "gap:var(--sp-2)", "margin:6px 0", "padding:0", "gap:10px", "padding:var(--sp-1) 2px", "padding:2px 10px", "gap:6px", "padding:2px 2px var(--sp-2)", "gap:6px", "padding:var(--sp-1) 2px var(--sp-2)", "margin-left:auto", "margin-left:6px", "padding:0 5px", "gap:var(--sp-2)", "padding:var(--sp-2) var(--sp-3)", "padding:10px var(--sp-3)", "padding:0", "margin:0 0 10px", "padding:0", "gap:var(--sp-2)", "padding:var(--sp-1) 0", "padding:var(--sp-2)", "margin:0 0 10px", "margin:0 0 var(--sp-2)", "margin:0 0 var(--sp-1)", "padding:var(--sp-2) var(--sp-3)", "padding:var(--sp-1)", "margin:0", "padding:6px 10px", "margin:6px var(--sp-2)", "gap:6px", "padding:var(--sp-3)", "margin:0", "margin:0", "margin:0", "padding:2px var(--sp-2)", "margin:6px var(--sp-2)", "margin-left:var(--sp-2)", "margin:var(--sp-1) var(--sp-2)", "padding:var(--sp-1) var(--sp-2)", "margin-left:var(--sp-2)", "margin:0", "gap:var(--sp-2)", "padding:var(--chat-gap) var(--chat-gap) 0", "margin-bottom:var(--chat-gap)", "margin:0 0 2px", "padding:0 3px", "padding:0", "gap:var(--sp-1)", "padding:var(--sp-2) 10px 6px", "margin-left:auto", "padding:3px var(--sp-2)", "padding:1px 9px", "margin:0", "padding:var(--sp-1) 0", "padding:var(--sp-2) var(--sp-3)", "padding-left:10px", "gap:6px", "margin-bottom:var(--sp-2)", "margin-top:var(--sp-3)", "padding:var(--sp-4) var(--sp-3)", "gap:10px", "margin:0 0 10px", "padding:0", "padding:0", "margin-bottom:6px", "gap:6px", "padding:var(--sp-2)", "gap:var(--sp-3)", "margin:0", "padding:7px 7px 0 14px", "gap:0", "margin:0", "margin-bottom:6px", "margin-right:var(--sp-1)", "margin:0", "margin:0 0 22px", "column-gap:var(--sp-2)", "margin-bottom:var(--sp-2)", "margin-top:var(--sp-1)", "margin:0", "margin-left:auto", "column-gap:var(--sp-3)", "padding:var(--sp-1) 0 var(--sp-1) 14px", "margin:0 0 0 calc(var(--look-chars,4)*var(--fs-2) + var(--sp-1))", "margin-top:var(--sp-1)", "padding:6px 10px", "padding-top:var(--sp-2)", "gap:var(--sp-2)", "padding:var(--sp-2) 0 0 calc(var(--sp-5)*4 + var(--sp-1) + 14px)", "gap:var(--sp-1)", "gap:var(--sp-1)", "margin-top:var(--sp-1)", "row-gap:var(--sp-1)", "padding-left:14px", "gap:10px", "padding:10px", "gap:6px", "padding:0 5px", "padding:0 var(--sp-1)", "gap:3px", "padding:var(--sp-1)", "gap:2px", "padding:2px 3px 0", "gap:var(--sp-1)", "padding:5px", "gap:6px", "padding:var(--sp-2)", "margin-top:1px", "padding:var(--sp-1) 9px", "padding:var(--sp-2) 0", "gap:2px", "gap:var(--sp-3)", "gap:2px", "gap:var(--sp-2)", "padding:1px var(--sp-2)", "gap:6px", "gap:var(--sp-2)", "gap:var(--sp-2)", "margin-left:var(--sp-4)", "padding-left:var(--sp-3)", "margin-left:0", "padding-left:0", "gap:var(--sp-2)", "padding:var(--sp-2) var(--sp-3)", "padding:0", "gap:var(--sp-1)", "gap:var(--sp-2)", "gap:var(--sp-1)", "gap:0 var(--sp-3)", "gap:var(--sp-2)", "margin:6px 0", "padding:0", "gap:var(--sp-1)", "gap:var(--sp-2)", "padding:var(--sp-2) 10px", "margin-bottom:var(--sp-2)", "margin:2px 0", "padding:2.5px", "padding:var(--sp-1)", "padding:6px 14px", "margin:var(--sp-3) 10px", "padding:var(--sp-3) 14px", "margin:0 0 var(--sp-2)", "margin:0", "padding:0", "gap:2px 10px", "padding:7px 0", "gap:10px", "margin-top:var(--sp-2)", "margin-top:0", "padding:2px 0", "padding:var(--sp-2) 14px", "gap:var(--sp-3)", "margin:0 0 var(--sp-1)", "gap:6px 14px", "margin:0", "margin:0", "gap:var(--sp-2)", "margin:0 0 var(--sp-3)", "padding:var(--sp-3)", "margin:0", "margin:14px 0 6px", "margin-top:var(--sp-1)", "gap:var(--sp-2,8px)", "padding:var(--sp-2) var(--sp-1) var(--sp-1)", "margin:var(--sp-1) 0 0", "margin:0", "padding:var(--sp-1) 0", "margin:0", "margin:0", "margin-top:6px", "padding-top:48px", "gap:10px", "padding:6px 10px", "gap:10px", "gap:var(--sp-3)", "gap:var(--sp-2)", "margin-left:auto", "margin:0", "gap:10px", "gap:6px", "padding:var(--sp-3) var(--sp-2) 10px", "gap:6px", "margin-left:var(--sp-1)", "padding:0 var(--sp-2)", "gap:var(--sp-1)", "margin:0", "padding:0 var(--sp-2)", "padding:6px var(--sp-2)", "gap:2px", "padding:var(--sp-3)", "gap:var(--sp-3)", "padding:var(--sp-1) 2px", "gap:var(--sp-3)", "padding:3px", "margin:-3px", "margin:0", "margin:0", "padding:10px var(--sp-3)", "gap:6px", "padding:0", "margin:0", "gap:6px", "gap:10px", "margin:0", "gap:var(--sp-2)", "gap:var(--sp-3)", "padding:var(--sp-1) 2px", "margin:0", "padding:0", "gap:var(--sp-1) var(--sp-2)", "padding:var(--sp-2) 0", "gap:var(--sp-1)", "padding:var(--sp-2) 10px", "margin:0", "padding:10px", "gap:var(--sp-2)", "gap:var(--sp-3)", "margin:0", "gap:var(--sp-2)", "gap:14px", "gap:5px", "margin:0", "padding:0", "gap:6px", "padding:0 0 var(--sp-4) var(--sp-5)", "gap:var(--sp-1)", "margin-left:auto", "padding:0", "padding:0 10px", "gap:var(--sp-2)", "padding:0", "padding:2px 0"], 'style-settings.css 間距宣告屬性與值應恰為實測三百四十九處，換成非 px 值、calc 縮放、引用其他變數或換屬性都要在同一張 PR 更新這支守門')
  assert.doesNotMatch(maskCommentsAndStrings(css), /@import(?![\w-])/i, 'style-settings.css 不應以 @import 帶入未掃的樣式')
  assert.deepEqual(allCornerShapeProps(css), [], 'style-settings.css all／corner-shape 宣告應恰為實測零處（all:unset 會清掉圓角、corner-shape 會改圓角形狀），新增要在同一張 PR 更新這支守門')
  assert.deepEqual(allCornerShapeProps('.a{all:unset}'), ['all']); assert.deepEqual(allCornerShapeProps('.a{corner-shape:squircle}'), ['corner-shape']); assert.deepEqual(allCornerShapeProps('.a{corner-top-left-shape:bevel}'), ['corner-top-left-shape'])
  assert.deepEqual(radiusVarRefs(css), ['--radius-1', '--radius-1', '--sp-2', '--radius-1', '--radius-1', '--radius-1', '--radius-1', '--radius-1'], 'style-settings 圓角宣告引用的變數應恰為實測八處（--radius-1 七處、--sp-2 一處），引用其他變數都算繞過圓角尺度')
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--brand-radius)}'), ['--brand-radius'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--radius\\-1)}'), ['--radius-1'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:xvar(--brand-radius)}'), [])
  assert.equal(scanRadius('.a{border-radius:1rem}').radius.length, 1, '非 px 圓角宣告也要被宣告數恰釘抓到')
  assert.deepEqual(scanRadius('.a{border-radius:1rem}').px, [], '非 px 圓角宣告不進寫死 px 清單，靠宣告數與宣告值恰釘擋')
  assert.equal(scanRadius('.a{scroll-margin-top:2rem}').spacing.length, 1, 'scroll 間距宣告也要被宣告數恰釘抓到')
})

test('#2105 圓角掃描規則：大小寫、小數、科學記號與開頭小數正規化，只有真 var(--radius-1) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，四角分寫與廠商前綴、間距宣告含 grid-gap／scroll 間距的 px 一併擋，自訂變數間接寫死追定義、假 var 不豁免', () => {
  assert.deepEqual(scanRadius('.a{border-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{BORDER-RADIUS:4PX}').exact.map(d => d.px), ['4PX'])
  assert.deepEqual(scanRadius('.a{border-radius:4.0px}').exact.map(d => d.px), ['4.0px'])
  assert.deepEqual(scanRadius('.a{border-radius:04px}').exact.map(d => d.px), ['04px'])
  assert.deepEqual(scanRadius('.a{border-radius:4.5px}').exact, [])
  assert.deepEqual(scanRadius('.a{border-radius:var(--radius-1,4px)}').exact, [])
  assert.deepEqual(scanRadius('.a{border-radius:VAR( --radius-1 , 4px )}').exact, [])
  assert.deepEqual(scanRadius('.a{border-radius:var(--x,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:var(--radius-2,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:var(--radius-10,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:var(--RADIUS-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:var(--sp-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:calc(4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('/* .a{border-radius:4px} */ .b{border-radius:var(--radius-1)}').exact, [])
  assert.equal(scanRadius('.a{border-radius:VAR(--radius-1,4px)}').tokenUses, 1)
  assert.equal(scanRadius('.a{border-radius:calc(var(--radius-1))}').tokenUses, 1)
  assert.equal(scanRadius('.a{border-radius:var(--radius-10)}').tokenUses, 0)
  assert.deepEqual(scanRadius('.a{border-radius:4e0px}').exact.map(d => d.px), ['4e0px'])
  assert.deepEqual(scanRadius('.a{border-radius:.4e1px}').exact.map(d => d.px), ['.4e1px'])
  assert.deepEqual(scanRadius('.a{border-radius:4.00e+0px}').exact.map(d => d.px), ['4.00e+0px'])
  assert.deepEqual(scanRadius('.a{border-radius:.5px}').px.map(d => d.px), ['.5px'])
  assert.deepEqual(scanRadius('.a{border-radius:.5px}').exact, [])
  assert.deepEqual(scanRadius('.a{border-radius:4px 6px / 4px}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scanRadius('.a{border-top-left-radius:4px;border-start-start-radius:4px}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scanRadius('.a{-webkit-border-radius:4px;-moz-border-radius:4px;-moz-border-radius-topleft:4px}').exact.map(d => d.px), ['4px', '4px', '4px'])
  assert.deepEqual(scanRadius('.a{-khtml-border-radius:4px;-o-border-radius:4px;-ms-border-radius:4px;-o-border-top-left-radius:4px;-ms-border-start-start-radius:4px;-khtml-border-radius-topleft:4px}').exact.map(d => d.px), ['4px', '4px', '4px', '4px', '4px', '4px'], '通用廠商前綴圓角（含四角分寫與舊角名）都要掃')
  assert.deepEqual(scanRadius('.a{-webkit-clip-path:inset(0 round 4px);-o-shape-outside:inset(0 round 4px)}').exact.map(d => d.px), ['4px', '4px'], '前綴 clip-path／shape-outside 的 round 歸圓角桶')
  assert.deepEqual(scanRadius('.a{-webkit-padding-start:8px;-ms-margin-top:8px;-khtml-gap:8px}').spacingPx.map(d => d.px), ['8px', '8px', '8px'], '前綴間距屬性也要掃'); assert.deepEqual(scanRadius('.a{border-spacing:8px;-webkit-border-vertical-spacing:8px;-webkit-border-horizontal-spacing:8px;shape-margin:8px}').spacingPx.map(d => d.px), ['8px', '8px', '8px', '8px'], 'border-spacing／shape-margin 也要掃')
  assert.deepEqual(scanRadius('.a{border:2px solid red;outline-offset:4px}').decls, [])
  assert.deepEqual(scanRadius('.a{clip-path:inset(0 round 4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{shape-outside:inset(0 round 4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(
    scanRadius('.a{grid-gap:8px;grid-row-gap:4px;grid-column-gap:12px;gap:16px}').decls.map(d => d.prop),
    ['grid-gap', 'grid-row-gap', 'grid-column-gap', 'gap'],
  )
  assert.deepEqual(scanRadius('.a{grid-gap:8px}').spacingPx.map(d => d.px), ['8px'])
  assert.deepEqual(scanRadius('.a{margin:8px}').spacingPx.map(d => d.px), ['8px'])
  assert.deepEqual(scanRadius('.a{margin-top:.5e1px;padding:var(--sp-2,8px)}').spacingPx.map(d => d.px), ['.5e1px'])
  assert.deepEqual(scanRadius('.a{margin:0;gap:var(--sp-2)}').spacingPx, [])
  assert.deepEqual(scanRadius('.a{scroll-padding-top:16px;scroll-margin:8PX;SCROLL-PADDING:4px}').spacingPx.map(d => d.px), ['16px', '8PX', '4px'])
  assert.deepEqual(scanRadius('.a{margin:var(--radius-1,4px)}').spacingPx.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{--x:4px;border-radius:var(--x)}').exact.map(d => [d.px, d.via]), [['4px', '--x']])
  assert.deepEqual(scanRadius('.a{--x:var(--y);--y:4e0px;border-radius:var(--x)}').exact.map(d => d.px), ['4e0px'])
  assert.deepEqual(scanRadius('.a{--x:6px}.b{--x:4px;border-radius:var(--x)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{--x:var(--x);border-radius:var(--x,6px)}').exact, [])
  assert.deepEqual(scanRadius('.a{--x:var(--radius-1,4px);border-radius:var(--x)}').exact, [])
  assert.deepEqual(scanRadius('.a{--x:4PX;border-radius:calc(VAR( --x ) + 2px)}').exact.map(d => d.px), ['4PX'])
  assert.deepEqual(scanRadius('@property --x{syntax:"<length>";inherits:false;initial-value:4px} .a{border-radius:var(--x)}').exact.map(d => d.px), ['4px']); assert.deepEqual(scanRadius('@propert\\79 --x{initial-value:4px} .a{border-radius:var(--x)}').exact.map(d => d.px), ['4px'], '黏連 @property 的 initial-value 間接寫死也要追')
  assert.deepEqual(scanRadius('/* @property --x{initial-value:4px} */ .a{border-radius:var(--x)}').exact, [])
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

test('#2105 載入 style-settings 的頁面清單恰釘，頁面都有以啟用中的 link 載入定義 token 的 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => sheetLive(`pages/${f}`, read(`ui/pages/${f}`), 'parts/style-settings.css')).sort()
  assert.deepEqual(loading, ['askpass/askpass.html', 'chat/chat.html', 'list/list.html', 'login/login.html', 'onboard/onboard.html', 'panel/panel.html', 'setup-progress/setup-progress.html', 'toast/toast.html'], '載入 style-settings.css 的頁面清單變了，新增頁面要確認有載入 kit.css 並更新這支守門')
  for (const f of loading) { assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--radius-1) 卻沒以 link href 載入 kit.css`); assert.ok(sheetLive(`pages/${f}`, read(`ui/pages/${f}`), 'themes/base/kit.css'), `${f} 的 kit.css 連結要是啟用中的 stylesheet`) }
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes/./base/kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes//base/kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="%2e%2e/%2e%2e/themes/base/kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="..\\..\\themes\\base\\kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', 'themes/base/kit.css'), true)
  for (const fake of ['<link rel="alternate stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" disabled href="../../themes/base/kit.css">', '<link rel="preload" href="../../themes/base/kit.css">', '<link rel="stylesheet" media="print" href="../../themes/base/kit.css">', '<link href="../../themes/base/kit.css">', '<link rel="stylesheet" href="../../evil/themes/base/kit.css">', '<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->', '<noscript><link rel="stylesheet" href="../../themes/base/kit.css"></noscript>', '<template><link rel="stylesheet" href="../../themes/base/kit.css"></template>', '<script>const s = "<link rel=stylesheet href=../../themes/base/kit.css>"</script>', '<base href="https://evil.example/"><link rel="stylesheet" href="themes/base/kit.css">', '<link rel="stylesheet" href="../../evil.css" href="../../themes/base/kit.css">']) {
    assert.equal(sheetLive('pages/list/list.html', fake, 'themes/base/kit.css'), false, fake)
  }
  const referencing = pages.filter(f => referencesSheet(`pages/${f}`, read(`ui/pages/${f}`))).sort()
  assert.deepEqual(referencing, loading, '引用 style-settings.css 的頁面清單（含 @import／編碼／字串拼接載入）應恰為 link 載入清單，新頁面以 @import 載入也要更新這支守門')
  assert.equal(referencesSheet('pages/list/list.html', '<style>@import "../../parts/style-settings.css"</style>'), true, '@import 載入要被引用清單抓到'); assert.equal(referencesSheet('pages/list/list.html', "<script>const a='//';loadSheet('style-settings.css')</script>"), true, '字串含 // 後載入 style-settings.css 要被引用清單抓到'); assert.equal(referencesSheet('pages/list/list.html', "<script>const p='style-';loadSheet(p+'settings.css')</script>"), true, '變數拼接組檔名載入要被引用清單抓到'); assert.equal(referencesSheet('pages/list/list.html', '<style>@import "style-settings\\\n.css"</style>'), true, 'CSS 字串續行 @import 載入要被引用清單抓到')
  assert.equal(referencesSheet('pages/list/list.html', '<style>@import "../../parts/style-settings\\2e css"</style>'), true, 'CSS 跳脫 @import 載入要被引用清單抓到')
  for (const f of pages) assert.ok(!/@import[^;]*style-settings\.css/i.test(decodeRefs(read(`ui/pages/${f}`))), `ui/pages/${f} 不應以 @import 載入 style-settings.css，載入清單只認 link`)
  const mentionFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => /\.(?:css|mjs|js|html)$/i.test(f) && !referencing.map(r => 'pages/' + r).includes(f))
  for (const f of mentionFiles) assert.ok(!/style-settings\.css/i.test(decodeRefs(stripLineComments(read(`ui/${f}`), stripCssComments)).replace(/['"`+$\s{}]/g, '')), `ui/${f} 提及或以 JS／@import 載入 style-settings.css（編碼與字串拼接都算），要先更新這支守門的載入判定`)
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
  assert.equal(loadsKitCss('<link href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href=../../themes/base/kit.css/>'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css"/>'), true)
  assert.equal(loadsKitCss('<link rel="stylesheet" href=../../themes/base/kit.css />'), true)
})

test('#2105 kit.css 載入判定與圓角掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋／字串／模板字串也不算，RADIUS_TOKENS 凍結不可改值', () => {
  const text = read('test/ui/token-radius-style-settings-2105.test.mjs')
  assert.doesNotMatch(text, /\.includes\(\s*['"]themes\/base\/kit\.css['"]\s*\)/, 'style-settings 圓角守門不准用字串包含判定 kit.css 載入')
  assert.equal(Object.isFrozen(RADIUS_TOKENS), true, 'RADIUS_TOKENS 要凍結，不准改值繞過 token 前提')
  assert.deepEqual(RADIUS_TOKENS, { '--radius-1': '4px' })
  assert.throws(() => { RADIUS_TOKENS['--radius-1'] = '9px' }, TypeError, '改 RADIUS_TOKENS 的值要丟錯')
  assert.equal(RADIUS_TOKENS['--radius-1'], '4px')
  const exactImports = SCANNER_IMPORT + '\n' + KIT_IMPORT + '\n' + SHEET_IMPORT + '\n' + GUARD_IMPORT + '\n' + SPACING_IMPORT
  assert.deepEqual(importViolations(text), [], 'style-settings 圓角守門要完整匯入共用掃描器、loadsKitCss 與 sheetLive 且不准本地遮蔽')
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
  assert.notDeepEqual(importViolations("import { RADIUS_TOKENS as _RADIUS_TOKENS, radiusDefinitions as _radiusDefinitions, scanRadius as _scanRadius, tokenPropertyRegistrations as _tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'\n" + KIT_IMPORT + '\nconst scanRadius = () => ({ decls: [], exact: [], px: [], tokenUses: 99 })'), [], '別名匯入加本地遮蔽要被抓到')
  const bypasses = [
    n => 'const ' + n + ' = evil', n => 'const {' + n + '} = evil', n => 'const {x: ' + n + '} = evil', n => 'const [' + n + '] = evil',
    n => 'const {a: [' + n + ']} = evil', n => 'const {' + n + ' = evil} = {}', n => 'for (const {' + n + '} of evil) {}', n => 'for (const [' + n + '] of evil) {}',
    n => 'for (const ' + n + ' of evil) {}', n => 'class ' + n + ' {}', n => 'const C = class ' + n + ' {}', n => 'function* ' + n + '() {}',
    n => 'function ' + n + '() {}', n => 'function f(' + n + ') {}', n => 'const g = (' + n + ') => ' + n, n => 'const g = ' + n + ' => ' + n,
    n => 'const g = ({' + n + '}) => ' + n, n => 'try {} catch (' + n + ') {}', n => 'try {} catch ({' + n + '}) {}', n => 'const x = 1, ' + n + ' = evil',
    n => 'const o = { m(' + n + ') {} }', n => 'const ' + n.replace('a', '\\u0061') + ' = evil', n => 'const \\u{' + n.codePointAt(0).toString(16) + '}' + n.slice(1) + ' = evil', n => 'import {x as ' + n + "} from './evil.mjs'",
  ]
  for (const banned of ['scanRadius', 'loadsKitCss', 'sheetLive']) {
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
  for (const banned of ['scanRadius', 'loadsKitCss', 'sheetLive']) {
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
  for (const banned of ['scanRadius', 'loadsKitCss', 'sheetLive']) {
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
  for (const banned of ['scanRadius', 'loadsKitCss', 'sheetLive']) {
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
    for (const banned of ['scanRadius', 'loadsKitCss', 'sheetLive']) for (const make of ltBypasses) {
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
  for (const banned of ['scanRadius', 'loadsKitCss', 'sheetLive']) for (const value of ['{}', 'function() {}', 'class {}', '() => {}']) for (const sep of ['\n', ' ', '\r', '\u2028']) for (const cont of ["['m'](", '*m(', '`t`(']) {
    const code = 'class C { x = ' + value + sep + cont + banned + ') }'
    assert.deepEqual(importViolations(exactImports + '\n' + code), [], '欄位值延續呼叫不誤殺：' + JSON.stringify(code))
  }
})
