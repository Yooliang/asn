import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'
import { sheetLive } from '../helpers/sheet-live-2105.mjs'
import { RADIUS_TOKENS, radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { TOKENS as SP_TOKENS, maskCommentsAndStrings, propertyInitialValues, spDefinitions } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { VENDOR_FILES } from '../../../build/lib/vendor-files.mjs'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const SCANNER_IMPORT = "import { RADIUS_TOKENS, radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'"
const KIT_IMPORT = "import { loadsKitCss } from '../helpers/kit-css-load.mjs'"
const SHEET_IMPORT = "import { sheetLive } from '../helpers/sheet-live-2105.mjs'"
const GUARD_IMPORT = "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'"
const SPACING_IMPORT = "import { TOKENS as SP_TOKENS, maskCommentsAndStrings, propertyInitialValues, spDefinitions } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'"
const VENDOR_IMPORT = "import { VENDOR_FILES } from '../../../build/lib/vendor-files.mjs'"
const isVendorPrep = f => f.startsWith('vendor/') && VENDOR_FILES.includes(f.slice(7))
const EXACT_IMPORTS = Object.freeze([SCANNER_IMPORT, KIT_IMPORT, SHEET_IMPORT, GUARD_IMPORT, SPACING_IMPORT, VENDOR_IMPORT])
const BANNED_NAMES = Object.freeze(['RADIUS_TOKENS', 'scanRadius', 'radiusDefinitions', 'tokenPropertyRegistrations', 'loadsKitCss', 'sheetLive', 'linkTags', 'tagAttrs', 'resolveHref', 'decodeEntities', 'entityChar', 'NAMED_ENTITIES', 'RAW_TEXT', 'BREAKOUT', 'INTEGRATION', 'blankForeign', 'boundNames', 'lexJs', 'scan', 'declsOf', 'radiusDecls', 'maskCommentsAndStrings', 'customProps', 'hardcodedPx', 'pxByProp', 'varSpans', 'plainPx', 'propertyInitialValues', 'cssTrim', 'SP_TOKENS', 'spDefinitions', 'TOKENS', 'EXACT', 'RADIUS_NAME', 'TOKEN_NAME', 'RADIUS_VAR', 'SP_NAME', 'hasImport', 'sheetLoaded', 'radiusVarRefs', 'kitScopeDefs', 'cssUnescape', 'resolveLoose', 'styleImportHrefs', 'decodePct', 'importViolations', 'assert', 'test', 'fs', 'read', 'root', 'decodeNamedEntities', 'NAMED_ENTITIES_2105', 'path', 'fileURLToPath', 'EXACT_IMPORTS', 'BANNED_NAMES', 'SCANNER_IMPORT', 'KIT_IMPORT', 'SHEET_IMPORT', 'GUARD_IMPORT', 'SPACING_IMPORT', 'VENDOR_FILES', 'VENDOR_IMPORT', 'isVendorPrep'])
const importViolations = source => {
  const { masked, tokens } = lexJs(source), maskedLines = masked.split(/\r\n|[\n\r\u2028\u2029]/), sourceLines = source.split(/\r\n|[\n\r\u2028\u2029]/)
  const skeleton = line => line.replace(/'[^']*'/, m => "'" + ' '.repeat(m.length - 2) + "'"), exactLines = new Set()
  maskedLines.forEach((line, idx) => { if (EXACT_IMPORTS.some(exact => skeleton(exact) === line && sourceLines[idx] === exact)) exactLines.add(idx) })
  const violations = EXACT_IMPORTS.filter(exact => !maskedLines.some((line, idx) => skeleton(exact) === line && sourceLines[idx] === exact)).map(exact => 'missing exact import: ' + exact)
  const bound = boundNames(tokens.filter(token => !exactLines.has(token.line)))
  const ownDefs = { hasImport: ['const hasImport = css =>', 1], sheetLoaded: ['const sheetLoaded = (pg, html, want) =>', 1], radiusVarRefs: ['const radiusVarRefs = css =>', 1], kitScopeDefs: ['const kitScopeDefs = css =>', 1], cssUnescape: ['const cssUnescape = text =>', 1], resolveLoose: ['const resolveLoose = (pg, href) =>', 1], styleImportHrefs: ['const styleImportHrefs = html =>', 1], decodePct: ['const decodePct = text =>', 1], importViolations: ['const importViolations = source =>', 1], assert: ["import assert from 'node:assert/strict'", 0], test: ["import { test } from 'node:test'", 0], fs: ["import fs from 'node:fs'", 0], read: ['const root = path.join', 0], root: ['const root = path.join', 1], decodeNamedEntities: ['const decodeNamedEntities = text =>', 1], NAMED_ENTITIES_2105: ['const NAMED_ENTITIES_2105 = {', 1], path: ["import path from 'node:path'", 0], fileURLToPath: ["import { fileURLToPath } from 'node:url'", 0], EXACT_IMPORTS: ['const EXACT_IMPORTS = Object.freeze', 1], BANNED_NAMES: ['const BANNED_NAMES = Object.freeze', 1], SCANNER_IMPORT: ['const SCANNER_IMPORT =', 1], KIT_IMPORT: ['const KIT_IMPORT =', 1], SHEET_IMPORT: ['const SHEET_IMPORT =', 1], GUARD_IMPORT: ['const GUARD_IMPORT =', 1], SPACING_IMPORT: ['const SPACING_IMPORT =', 1], VENDOR_IMPORT: ['const VENDOR_IMPORT =', 1], isVendorPrep: ['const isVendorPrep =', 1] }
  for (const banned of BANNED_NAMES) {
    if (!bound.has(banned)) continue
    const own = ownDefs[banned]
    if (own && sourceLines.filter(line => line.startsWith(own[0])).length === 1 && maskedLines.filter(line => new RegExp('\\b(?:const|let|var|function|class)\\s+' + banned + '\\b').test(line)).length === own[1]) continue
    violations.push('local redefinition: ' + banned)
  }
  return violations
}
const kitScopeDefs = css => {
  const bare = maskCommentsAndStrings(css), scopes = {}
  let depth = 0, start = 0, selector = ''
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === '{') { if (depth === 0) { selector = bare.slice(start, i).trim(); start = i + 1 } depth++ }
    else if (bare[i] === '}') { depth--; if (depth === 0) { scopes[selector] = (scopes[selector] ?? '') + bare.slice(start, i); start = i + 1 } } }
  const pick = body => Object.fromEntries([...(body ?? '').replace(/\{[^{}]*\}/g, '').matchAll(/(?:^|;)[ \t\n\r\f]*(--radius-1|--sp-[1-5])[ \t\n\r\f]*:([^;}]+)/g)].map(m => [m[1], m[2].trim()]))
  return { root: pick(scopes[':root']), mBody: pick(scopes['.m-body']) }
}
const radiusVarRefs = css => scanRadius(css).radius.flatMap(d => [...d.value.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc).matchAll(/(?<![^ \t\n\r\f(:,*/+-])[Vv][Aa][Rr]\([ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/g)].map(m => m[1]))
const cssUnescape = text => text.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc)
const hasImport = css => /@[\x00-\x1f]*import(?![\w-])/i.test(cssUnescape(maskCommentsAndStrings(css)))
const resolveLoose = (pg, href) => { const clean = href.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '').replace(/\\/g, '/').split(/[?#]/)[0]; if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean) || clean.startsWith('//')) return '\0' + clean; const parts = clean.startsWith('/') ? [] : pg.split('/').slice(0, -1); for (const seg of clean.split('/').flatMap(raw => raw.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\/g, '/').split('/'))) { if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg) } return parts.join('/') }
const styleImportHrefs = html => [...html.replace(/<!--[\s\S]*?(?:--!?>|$)/g, '').replace(/<(script|textarea|title|template|noscript|xmp|iframe|noembed|noframes)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1\s*>/gi, '').matchAll(/<style\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)(?:<\/style\s*>|$)/gi)].flatMap(m => [...cssUnescape(m[1].replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '').replace(/<!--|-->/g, '')).matchAll(/(?:^|[;}])[\s\x00-\x1f]*@[\x00-\x1f]*import[\s\x00-\x1f]*(?:url\([\s\x00-\x1f]*(?:"([^"]*)"|'([^']*)'|([^)]*?))[\s\x00-\x1f]*\)|"([^"]*)"|'([^']*)')/gi)].map(i => (i[1] ?? i[2] ?? i[3] ?? i[4] ?? i[5] ?? '').trim()))
const decodePct = text => text.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
const NAMED_ENTITIES_2105 = { colon: ':', Tab: '\t', NewLine: '\n', hyphen: '-', sol: '/', semi: ';', equals: '=', lpar: '(', rpar: ')', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }
const decodeNamedEntities = text => text.replace(/&([A-Za-z]+);/g, (m, name) => NAMED_ENTITIES_2105[name] ?? m)
const sheetLoaded = (pg, html, want) => sheetLive(pg, decodePct(html).replace(/\smedia\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, ''), want) || styleImportHrefs(html).some(href => resolveLoose(pg, href) === want)
test('#2105 token 前提：kit.css 的 --radius-1 恰定義一處、在 :root 且為 4px，全樹其他 CSS 不重定義，間距 token 定義恰釘', () => {
  const defs = radiusDefinitions(read('ui/themes/base/kit.css'))
  assert.deepEqual(defs, [{ token: '--radius-1', value: '4px' }], 'kit.css 的 --radius-1 應恰定義一處且為 4px')
  const kitRoot = { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px', '--radius-1': '4px' }
  assert.deepEqual(kitScopeDefs(read('ui/themes/base/kit.css')), { root: kitRoot, mBody: {} }, 'kit.css 的 --radius-1 與 --sp-1～--sp-5 要定義在頂層 :root，搬錯選擇器或作用域不算')
  assert.notDeepEqual(kitScopeDefs('.never{--radius-1:4px}'), { root: kitRoot, mBody: {} })
  assert.notDeepEqual(kitScopeDefs('.m-body{--radius-1:4px}'), { root: kitRoot, mBody: {} })
  assert.notDeepEqual(kitScopeDefs('@media print{:root{--radius-1:4px}}'), { root: kitRoot, mBody: {} }); assert.notDeepEqual(kitScopeDefs(':root{--x:1;.never{--radius-1:4px;--sp-1:4px;--sp-2:8px;--sp-3:12px;--sp-4:16px;--sp-5:24px}}'), { root: kitRoot, mBody: {} }, '巢在 :root 裡的 .never 定義不算 :root 定義')
  assert.notDeepEqual(kitScopeDefs('@property --radius-1{initial-value:4px}'), { root: kitRoot, mBody: {} })
  assert.notDeepEqual(kitScopeDefs(':root{--radius-1:4px}.never{--sp-1:4px;--sp-2:8px;--sp-3:12px;--sp-4:16px;--sp-5:24px}'), { root: kitRoot, mBody: {} })
  const cssFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => /\.css$/i.test(f) && f !== 'themes/base/kit.css' && !isVendorPrep(f))
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 支其他 CSS，守門可能是空的`); for (const f of VENDOR_FILES) assert.equal(isVendorPrep(`vendor/${f}`), true, `prep 產生的 vendor/${f} 要排除全樹掃描`); for (const f of ['vendor/evil.mjs', 'vendor/dicebear-evil.mjs', 'vendor/sub/vue.global.prod.js', 'lib/vendor/vue.global.prod.js', 'vendor2/vue.global.prod.js', 'Vendor/vue.global.prod.js', 'vendor//vue.global.prod.js', 'vendor/vue.global.prod.js.bak', 'themes/vendor/xterm.css']) assert.equal(isVendorPrep(f), false, `不是 prep 清單內的頂層 vendor 檔不排除、照掃：${f}`); assert.equal(Object.isFrozen(VENDOR_FILES), true, 'VENDOR_FILES 要凍結，不准改清單放行自家檔'); assert.deepEqual(VENDOR_FILES, ['vue.global.prod.js', 'relay-url.mjs', 'dicebear.mjs', 'dicebear-bottts.mjs', 'dicebear-thumbs.mjs', 'dicebear-lorelei.mjs', 'dicebear-notionists.mjs', 'dicebear-open-peeps.mjs', 'dicebear-pixel-art.mjs', 'dicebear-big-ears-neutral.mjs', 'xterm.js', 'xterm.css'], 'prep vendor 清單恰釘這十二檔，新增 vendor 檔要在同一張 PR 更新這支守門確認不是自家程式')
  assert.deepEqual(tokenPropertyRegistrations(read('ui/themes/base/kit.css')), [], 'kit.css 不應以 @property 註冊 --radius-1／--sp-1～--sp-5，註冊會改變繼承、掏空 token 前提')
  assert.equal(hasImport(read('ui/themes/base/kit.css')), false, 'kit.css 不應以 @import（含跳脫寫法）帶入未掃的樣式重定義 token')
  for (const f of cssFiles) {
    assert.deepEqual(radiusDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --radius-1`)
    assert.deepEqual(spDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --sp-1～--sp-5，間距 token 備援豁免靠這組定義`)
    assert.deepEqual(tokenPropertyRegistrations(read(`ui/${f}`)), [], `ui/${f} 不應以 @property 註冊 --radius-1／--sp-1～--sp-5，沒給 initial-value 的註冊也會改變繼承`)
    assert.equal(hasImport(read(`ui/${f}`)), false, `ui/${f} 不應以 @import（含跳脫寫法）轉一手載入 style／kit 或帶入未掃的樣式重定義 token，新增 @import 要在同一張 PR 更新這支守門`); assert.deepEqual([...cssUnescape(maskCommentsAndStrings(read(`ui/${f}`))).matchAll(/--usage-(?:rb|pop-r|in)\s*:[^;}]+/g)].map(m => m[0]), f === 'themes/base/style.css' ? ['--usage-rb:3px', '--usage-pop-r:5px', '--usage-in:5px'] : f === 'themes/line/line.css' ? ['--usage-rb:999px', '--usage-pop-r:10px'] : f === 'themes/modern/modern.css' ? ['--usage-rb:999px', '--usage-pop-r:10px'] : [], `ui/${f} 的 --usage-rb／--usage-pop-r 定義應恰為實測（style.css 3px／5px、line 與 modern 999px／10px、其他零處，跳脫寫法也算），新增覆寫要在同一張 PR 更新這支守門`); assert.doesNotMatch(cssUnescape(maskCommentsAndStrings(read(`ui/${f}`))), /@property(?:\s|\/\*[\s\S]*?\*\/)*--usage-(?:rb|pop-r|in)(?![\w-])/, `ui/${f} 不應以 @property 註冊 --usage-rb／--usage-pop-r`)
  }
  const usageScope = (css, want) => { const bare = maskCommentsAndStrings(css); let depth = 0, start = 0, selector = ''; const scopes = {}; for (let k = 0; k < bare.length; k++) { if (bare[k] === '{') { if (depth === 0) { selector = css.slice(start, k).replace(/\/\*[\s\S]*?\*\//g, '').trim(); start = k + 1 } depth++ } else if (bare[k] === '}') { depth--; if (depth === 0) { scopes[selector] = (scopes[selector] ?? '') + ';' + bare.slice(start, k); start = k + 1 } } } return Object.fromEntries([...(scopes[want] ?? '').replace(/\{[^{}]*\}/g, '').matchAll(/(?:^|;)[ \t\n\r\f]*(--usage-rb|--usage-pop-r|--usage-in)[ \t\n\r\f]*:([^;}]+)/g)].map(m => [m[1], m[2].trim()])) }
  assert.deepEqual(usageScope(read('ui/themes/base/style.css'), ':root'), { '--usage-rb': '3px', '--usage-pop-r': '5px' }, 'style.css 的 --usage-rb／--usage-pop-r 要定義在頂層 :root，搬到 .never 或包進 @media print 等作用域假象不算'); assert.deepEqual(usageScope('@media print{:root{--usage-rb:3px;--usage-pop-r:5px}}', ':root'), {}); assert.deepEqual(usageScope(':root{--x:1;.never{--usage-rb:3px;--usage-pop-r:5px}}', ':root'), {}, '巢在 :root 裡的 .never 定義不算 :root 定義'); assert.deepEqual([...cssUnescape(maskCommentsAndStrings(read('ui/themes/base/kit.css'))).matchAll(/--usage-(?:rb|pop-r|in)\s*:[^;}]+/g)].map(m => m[0]), [], 'kit.css 不應定義 --usage-rb／--usage-pop-r 跨檔覆寫'); assert.doesNotMatch(cssUnescape(maskCommentsAndStrings(read('ui/themes/base/kit.css'))), /@property(?:\s|\/\*[\s\S]*?\*\/)*--usage-(?:rb|pop-r|in)(?![\w-])/, 'kit.css 不應以 @property 註冊 --usage-rb／--usage-pop-r')
  assert.deepEqual(usageScope(read('ui/themes/line/line.css'), ':root[data-skin="line"]'), { '--usage-rb': '999px', '--usage-pop-r': '10px' }, 'line.css 的 --usage-rb／--usage-pop-r 覆寫都要在頂層 :root[data-skin="line"] 作用域，搬到 .never 或 @media 不算'); assert.deepEqual(usageScope(read('ui/themes/modern/modern.css'), ':root[data-skin="modern"]'), { '--usage-rb': '999px', '--usage-pop-r': '10px' }, 'modern.css 的 --usage-rb／--usage-pop-r 覆寫都要在頂層 :root[data-skin="modern"] 作用域，搬到 .never 或 @media 不算'); assert.deepEqual(usageScope(read('ui/themes/base/style.css'), '.usage-bar'), { '--usage-in': '5px' }, 'style.css 的 --usage-in 要恰定義一處在 .usage-bar 且為 5px，間距經它間接的四處靠這個值，搬到 .never／@media 或改值不算'); assert.deepEqual(usageScope('@media print{.usage-bar{--usage-in:5px}}', '.usage-bar'), {}); assert.deepEqual(usageScope('.never{--usage-in:5px}', '.usage-bar'), {})
  const uiFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => !isVendorPrep(f))
  const pageFiles = uiFiles.filter(f => /\.html$/i.test(f))
  assert.ok(pageFiles.length >= 5, `只掃到 ${pageFiles.length} 支頁面，內嵌 style 前提可能是空的`)
  for (const f of pageFiles) { const text = decodeNamedEntities(read(`ui/${f}`)).replace(/&#(\d+);?/g, (_, n) => String.fromCodePoint(Math.min(parseInt(n, 10), 0x10ffff))).replace(/&#[xX]([0-9a-fA-F]+);?/g, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff))); assert.deepEqual(radiusDefinitions(text), [], `ui/${f} 內嵌 style 不應重定義 --radius-1`); assert.deepEqual(spDefinitions(text), [], `ui/${f} 內嵌 style 不應重定義 --sp-1～--sp-5`); assert.deepEqual(tokenPropertyRegistrations(text), [], `ui/${f} 內嵌 style 不應以 @property 註冊 --radius-1／--sp-1～--sp-5`); assert.doesNotMatch(cssUnescape(text), /--usage-(?:rb|pop-r|in)(?:\s|\/\*[\s\S]*?\*\/)*:/, `ui/${f} 不應在內嵌 style 或 style 屬性重定義 --usage-rb／--usage-pop-r`); assert.doesNotMatch(cssUnescape(text), /@property(?:\s|\/\*[\s\S]*?\*\/)*--usage-(?:rb|pop-r|in)(?![\w-])/, `ui/${f} 不應在內嵌 style 以 @property 註冊 --usage-rb／--usage-pop-r`); assert.doesNotMatch(text, /registerProperty\s*\(\s*\{[^}]*name\s*:\s*['"`](?:--radius-1|--sp-[1-5]|--usage-(?:rb|pop-r|in))['"`]/, `ui/${f} 不應用 CSS.registerProperty 重定義 token／--usage-rb／--usage-pop-r`); assert.doesNotMatch(cssUnescape(text), /@property(?:\s|\/\*[\s\S]*?\*\/)*--usage-(?:rb|pop-r|in)(?![\w-])/, `ui/${f} 不應以字串 @property 註冊 --usage-rb／--usage-pop-r`); for (const m of text.matchAll(/\bstyle\s*=\s*"([^"]*)"|\bstyle\s*=\s*'([^']*)'|\bstyle\s*=\s*([^\s>]+)/gi)) { const decl = m[1] ?? m[2] ?? m[3]; assert.deepEqual(radiusDefinitions('.x{' + decl + '}'), [], `ui/${f} style 屬性不應重定義 --radius-1`); assert.deepEqual(spDefinitions('.x{' + decl + '}'), [], `ui/${f} style 屬性不應重定義 --sp-1～--sp-5`) } }
  const normJs = t => t.replace(/\\\\/g, '\\').replace(/['\x22`]\s*\+\s*['\x22`]/g, '').replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\-/g, '-')
  const flatJs = t => normJs(t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\$\{([^}]*)\}/g, '$1').replace(/['\x22`+()]/g, ''))
  const jsTokenHit = t => /(?<![\w$])(?:setProperty|registerProperty)(?![\w$])/.test(normJs(t)) || /(?<![\w$])(?:setProperty|registerProperty)(?![\w$])/.test(flatJs(t))
  const tokenDefRe = /--(?:radius-1|sp-[1-5]|usage-(?:rb|pop-r|in))(?:(?:\s|\/\*[\s\S]*?\*\/)*:|\s*(?:['\x22`]\s*\+|\$\{))/
  for (const f of uiFiles.filter(f => /\.(?:mjs|js|html)$/i.test(f))) { const text = normJs(read(`ui/${f}`)); assert.equal(jsTokenHit(read(`ui/${f}`)), false, `ui/${f} 不應用 setProperty／registerProperty（自家 ui 樹目前零出現、prep 清單內的 vendor 檔除外；變數／跨檔別名／bracket／call／模板拆名都算，新增合法用途要先更新這支守門並確認不重定義 token／--usage-*）`); assert.doesNotMatch(text, /setProperty\(\s*['"`](?:--(?:radius-1|sp-[1-5])|--usage-(?:rb|pop-r|in))['"`]/, `ui/${f} 不應用 setProperty 重定義 --radius-1／--sp-1～--sp-5`); assert.doesNotMatch(text, /--(?:radius|sp|usage)-?(?:['\x22`]?\s*\+|\$\{)|['\x22`]--['\x22`]\s*\+|\+\s*['\x22`](?:--)?(?:radius|sp|usage)-?/, `ui/${f} 不應用字串拼接組出 --radius-1／--sp-1～--sp-5 再 setProperty`); assert.doesNotMatch(text, /registerProperty\s*\(\s*\{[^}]*name\s*:\s*['"`](?:--radius-1|--sp-[1-5]|--usage-(?:rb|pop-r|in))['"`]/, `ui/${f} 不應用 CSS.registerProperty 重定義 token／--usage-rb／--usage-pop-r`); assert.doesNotMatch(cssUnescape(text), /@property(?:\s|\/\*[\s\S]*?\*\/)*--usage-(?:rb|pop-r|in)(?![\w-])/, `ui/${f} 不應以字串 @property 註冊 --usage-rb／--usage-pop-r`); assert.doesNotMatch(text, tokenDefRe, `ui/${f} 不應以 cssText／innerHTML 等字串定義 --radius-1／--sp-1～--sp-5／--usage-*`); assert.doesNotMatch(flatJs(read(`ui/${f}`)), tokenDefRe, `ui/${f} 不應以模板拆 token 的 cssText／innerHTML 字串定義 token／--usage-*`); if (/\.html$/i.test(f)) assert.equal(jsTokenHit(decodeNamedEntities(read(`ui/${f}`)).replace(/&#(\d+);?/g, (_, n) => String.fromCodePoint(Math.min(parseInt(n, 10), 0x10ffff))).replace(/&#[xX]([0-9a-fA-F]+);?/g, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))), false, `ui/${f} 屬性實體解碼後不應用 setProperty／registerProperty`) }
  assert.equal(radiusDefinitions('.x{' + decodeNamedEntities('--radius-1&colon;9px') + '}').length, 1, 'style 屬性命名實體 &colon; 重定義 --radius-1 要被掃到')
  assert.equal(spDefinitions('.x{' + decodeNamedEntities('--sp-2&Tab;&colon;9px') + '}').length, 1, 'style 屬性命名實體 &Tab; 重定義 --sp-2 要被掃到')
  assert.match("el.style.cssText='--radius-1:9px'", tokenDefRe, 'cssText 字串定義 --radius-1 要被掃到')
  assert.match("el.style.cssText='--sp-2:9px'", tokenDefRe, 'cssText 字串定義 --sp-2 要被掃到'); assert.match("el.style.cssText='--usage-in'+':9px'", tokenDefRe, 'cssText 拼接冒號定義 --usage-in 要被掃到'); assert.match('el.style.cssText=`--radius-1${\':\'}9px`', tokenDefRe, 'cssText 模板插值冒號定義 --radius-1 要被掃到'); assert.match(flatJs('el.style.cssText=`--${\'usage-in\'}:9px`'), tokenDefRe, 'cssText 模板拆 token 定義 --usage-in 要被掃到'); assert.match(flatJs('el.style.cssText=`--us${\'age-in\'}:9px`'), tokenDefRe, 'cssText 模板拆 token 中段定義 --usage-in 要被掃到'); assert.match("s.textContent='@property/*x*/--usage-in{inherits:false;initial-value:9px}'", /@property(?:\s|\/\*[\s\S]*?\*\/)*--usage-(?:rb|pop-r|in)(?![\w-])/, '@property 註釋夾註冊 --usage-in 要被掃到')
  assert.doesNotMatch("el.style.cssText='--radius-10:9px;--sp-9:9px'", tokenDefRe, 'cssText 字串定義 --radius-10／--sp-9 不誤殺')
  for (const hit of ["const n='--radius-1';el.style.setProperty(n,'9px')", "el.style['setProperty']('--sp-2','9px')", "el.style.setProperty.call(el.style,'--usage-rb','9px')", "CSS['registerProperty']({name:'--radius-1',syntax:'*'})", "const n='--usage-in';el.style.setProperty(n,'9px')", "const f=el.style.setProperty.bind(el.style);f('--sp-3','9px')", "el.style.setProperty(...['--usage-pop-r','9px'])", "import{R}from'./a.mjs';el.style.setProperty(R,'9px')", 'el.style.setProperty(`--${\'radius-1\'}`,\'9px\')', 'el.style[`set${\'Property\'}`](\'--sp-2\',\'9px\')', "el.style.setProperty('--brand','1px')", "el.style['set'+/*x*/'Property']('--radius-1','9px')", "el.style['set'+('Property')]('--radius-1','9px')", 'el.style[`set${(\'Property\')}`](\'--sp-2\',\'9px\')']) assert.equal(jsTokenHit(hit), true, 'JS 間接重定義 token 要被抓到：' + hit)
  for (const miss of ["el.style.getPropertyValue('--radius-1')", "resetProperty('--sp-2')", "const x='padding:var(--usage-in)'"]) assert.equal(jsTokenHit(miss), false, '不是重定義 token 不誤殺：' + miss)
  assert.match("setProperty('--radius'+'-1','9px')", /--(?:radius|sp)-?['"`]?\s*\+/, 'setProperty 拼接組 token 名要被掃到')
  assert.equal(radiusDefinitions('<style>:root{--radius-1:9px}</style>').length, 1, 'HTML 內嵌 style 重定義 --radius-1 要被掃到')
  assert.equal(spDefinitions('<style>:root{--sp-2:9px}</style>').length, 1, 'HTML 內嵌 style 重定義 --sp-2 要被掃到')
  assert.deepEqual(radiusDefinitions('.x{--radius-1:9px}'.replace('--radius-1', '--radius-10')), [], 'style 屬性掃描不誤殺 --radius-10')
  assert.deepEqual(tokenPropertyRegistrations('@property --radius-1{syntax:"*";inherits:false}'), ['--radius-1'])
  assert.deepEqual(tokenPropertyRegistrations('@property --sp-2{syntax:"*";inherits:false}'), ['--sp-2'])
  assert.deepEqual(tokenPropertyRegistrations('/* @property --radius-1{inherits:false} */ .a{border-radius:var(--radius-1)}'), [])
  assert.deepEqual(tokenPropertyRegistrations('.a{content:"@property --radius-1"}'), [])
  assert.deepEqual(tokenPropertyRegistrations('@property --radius\\-1{inherits:false}'), ['--radius-1'])
  assert.deepEqual(tokenPropertyRegistrations('@property --radius-10{inherits:false}'), [])
  assert.deepEqual(tokenPropertyRegistrations('@propert\\79 --radius-1{inherits:false}'), ['--radius-1'], '跳脫 @property 關鍵字字尾遮罩後與變數名黏連，也要認出 token 註冊')
  assert.deepEqual(tokenPropertyRegistrations('@propert\\79\t--sp-2{inherits:false}'), ['--sp-2'])
  assert.deepEqual(tokenPropertyRegistrations('@PROPERT\\59 --sp-3{inherits:false}'), ['--sp-3']); assert.deepEqual(tokenPropertyRegistrations('@propert\\79\r\n--radius-1{inherits:false}'), ['--radius-1']); assert.deepEqual(tokenPropertyRegistrations('@property--radius-10{inherits:false}'), []); assert.deepEqual(tokenPropertyRegistrations('@propertyx--radius-1{inherits:false}'), [])
  assert.equal(hasImport('@import url("evil.css");'), true); assert.equal(hasImport('@\\69mport url("evil.css");'), true, '跳脫 @import 關鍵字也要認出')
  assert.equal(hasImport('@impor\\74 "evil.css";'), true, '跳脫 @import 字尾也要認出'); assert.equal(hasImport('@\\000069mport "evil.css";'), true, '六位跳脫 @import 也要認出')
  assert.equal(hasImport('/* @import url("evil.css"); */ .a{border-radius:6px}'), false); assert.equal(hasImport('.a{content:"@import"}'), false, '字串裡的 @import 不算載入')
  assert.equal(hasImport('@importx "evil.css";'), false, '@importx 不是 @import')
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
  assert.deepEqual(radiusDefinitions('@property --radius\\-1{initial\\-value:9px}'), [{ token: '--radius-1', value: '9px' }])
  assert.deepEqual(radiusDefinitions('@propert\\79 --radius-1{initial-value:9px}'), [{ token: '--radius-1', value: '9px' }], '黏連形的 @property initial-value 也算 --radius-1 重定義')
  assert.deepEqual(propertyInitialValues('@propert\\79 --x{initial-value:4px}'), [{ name: '--x', value: '4px' }])
})

test('#2105 style.css 圓角：宣告數恰釘（圓角 52 條、間距 179 條）、圓角值恰釘實測五十二處、寫死 px 恰三十六處、等值 4px 寫死零處、token 用處恰 7 處、間距寫死恰 101 處，新增寫死／非 px／間接引用都要更新守門', () => {
  const css = read('ui/themes/base/style.css')
  const found = scanRadius(css)
  assert.equal(found.decls.length, 231, `style.css 圓角／間距宣告應恰為實測 231 條，掃到 ${found.decls.length} 條，新增宣告（非 px 圓角、scroll 間距都算）要在同一張 PR 更新這支守門`)
  assert.equal(found.radius.length, 52, `style.css 圓角宣告應恰為實測 52 條，掃到 ${found.radius.length} 條，新增非 px 圓角宣告（rem／%／關鍵字／calc 縮放）也要在同一張 PR 更新這支守門`)
  assert.equal(found.spacing.length, 179, `style.css 間距宣告應恰為實測 179 條，掃到 ${found.spacing.length} 條，新增 scroll 間距等宣告也要在同一張 PR 更新這支守門`)
  assert.deepEqual(found.radius.map(d => d.prop), ['border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-top-left-radius','border-top-right-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius','border-radius'], 'style.css 圓角宣告屬性應恰為實測五十二處（五十處 border-radius 加左上／右上各一處），新增四角分寫或廠商前綴要在同一張 PR 更新這支守門')
  assert.deepEqual(found.radius.map(d => d.value), ['var(--radius-1)','3px','7px','var(--radius-1)','5px','10px','6px','inherit','5px','var(--radius-1)','7px','2px','3px','3px','3px','3px','0','var(--radius-1)','2px','8px','50%','9px','6px','2px','0','3px','var(--radius-1)','8px','var(--radius-1)','3px','3px','3px','9px','50%','50%','10px','10px','3px','6px','3px','999px','3px','var(--radius-1)','3px','0','999px','3px','inherit','5px','50%','var(--usage-pop-r)','var(--usage-rb)'], 'style.css 圓角宣告值應恰為實測五十二處，改值或新增圓角要在同一張 PR 更新這支守門')
  assert.deepEqual(found.px.map(d => [d.px, d.via ?? null]), [['3px',null],['7px',null],['5px',null],['10px',null],['6px',null],['5px',null],['7px',null],['2px',null],['3px',null],['3px',null],['3px',null],['3px',null],['2px',null],['8px',null],['9px',null],['6px',null],['2px',null],['3px',null],['8px',null],['3px',null],['3px',null],['3px',null],['9px',null],['10px',null],['10px',null],['3px',null],['6px',null],['3px',null],['999px',null],['3px',null],['3px',null],['999px',null],['3px',null],['5px',null],['5px','--usage-pop-r'],['3px','--usage-rb']], 'style.css 寫死圓角 px 應恰為實測三十六處（含經 --usage-pop-r／--usage-rb 間接的 5px／3px 各一處），換值或新增都要在同一張 PR 更新這支守門')
  assert.deepEqual(found.exact, [], '等於 --radius-1 的寫死 4px 應恰為零處，新增的要改 var(--radius-1)')
  assert.equal(found.tokenUses, 7, `圓角 token 直接用處應恰為實測 7 處，掃到 ${found.tokenUses} 處，改法要在同一張 PR 更新這支守門`)
  assert.deepEqual(found.radius.map(d => d.value).filter(v => !/px/i.test(v)), ['var(--radius-1)','var(--radius-1)','inherit','var(--radius-1)','0','var(--radius-1)','50%','0','var(--radius-1)','var(--radius-1)','50%','50%','var(--radius-1)','0','inherit','50%','var(--usage-pop-r)','var(--usage-rb)'], 'style.css 非 px 圓角白名單應恰為實測七處 token 引用、兩處 --usage-* 間接引用、四處 50%、兩處 inherit 與三處 0，新增 rem／%／關鍵字圓角要在同一張 PR 更新這支守門')
  assert.deepEqual(found.spacingPx.map(d => [d.px, d.via ?? null]), [['6px',null],['6px',null],['2px',null],['6px',null],['2px',null],['3px',null],['2px',null],['2px',null],['10px',null],['10px',null],['10px',null],['3px',null],['1px',null],['3px',null],['3px',null],['1px',null],['6px',null],['30px',null],['11px',null],['2px',null],['3px',null],['5px',null],['2px',null],['2px',null],['10px',null],['18px',null],['3px',null],['3px',null],['6px',null],['6px',null],['10px',null],['5px',null],['7px',null],['20px',null],['2px',null],['2px',null],['6px',null],['3px',null],['5px',null],['18px',null],['14px',null],['6px',null],['6px',null],['10px',null],['14px',null],['3px',null],['14px',null],['6px',null],['5px',null],['6px',null],['6px',null],['3px',null],['6px',null],['2px',null],['2px',null],['3px',null],['2px',null],['2px',null],['3px',null],['3px',null],['10px',null],['2px',null],['5px',null],['10px',null],['1px',null],['10px',null],['14px',null],['6px',null],['6px',null],['6px',null],['5px',null],['10px',null],['26px',null],['3px',null],['2px',null],['2px',null],['6px',null],['2px',null],['2px',null],['3px',null],['2px',null],['6px',null],['6px',null],['18px',null],['14px',null],['14px',null],['5px','--usage-in'],['5px','--usage-in'],['6px',null],['7px',null],['5px','--usage-in'],['10px',null],['6px',null],['5px','--usage-in'],['6px',null],['6px',null],['6px',null],['6px',null],['6px',null],['6px',null],['6px',null]], 'style.css 間距寫死 px 應恰為實測 101 處，換值、換成非 px 單位或新增都要在同一張 PR 更新這支守門')
  assert.deepEqual(found.spacing.map(d => `${d.prop}:${d.value}`), ['margin:0','padding:var(--sp-5)','gap:var(--sp-3)','padding:0 6px 6px','gap:var(--sp-2)','padding:0 2px 0 6px','gap:2px','padding:0','padding:3px','padding:2px','padding:var(--sp-1)','padding:2px','padding:var(--sp-1)','margin:0 10px var(--sp-1) 0','gap:10px','padding:10px','gap:3px','gap:var(--sp-1)','padding:1px 3px','gap:var(--sp-1)','padding:3px var(--sp-2) 1px','padding:6px var(--sp-2)','gap:var(--sp-1)','padding:var(--sp-1) var(--sp-2)','padding:0','padding-right:30px','margin-top:-11px','padding:0','padding:0 var(--sp-2)','margin:0','padding:2px 0','padding:3px var(--sp-3) 5px','padding:2px var(--sp-2)','gap:var(--sp-1)','gap:2px 10px','margin:0','margin:0','margin:0','padding-left:18px','margin:3px var(--sp-1)','gap:var(--sp-2)','gap:3px','gap:var(--sp-2)','gap:6px','gap:6px','padding:var(--sp-2) 10px','gap:var(--sp-2)','margin-top:var(--sp-1)','padding:var(--sp-1) 0','margin:0','padding:0','gap:var(--sp-1)','padding:5px var(--sp-2)','gap:7px','padding:var(--sp-1) var(--sp-2) var(--sp-1) 20px','margin-top:0','margin-left:2px','margin-left:2px','margin-left:var(--sp-1)','padding:0 6px','margin-top:3px','padding:0 5px','padding:18px 14px','margin:var(--sp-1) var(--sp-2) 0','gap:var(--sp-1)','gap:6px var(--sp-2)','padding:6px 10px','margin:0','padding:var(--sp-1) 14px','margin:0','gap:0','padding:3px 14px','gap:var(--sp-2)','padding:6px var(--sp-2)','gap:5px','margin-top:0','padding:var(--sp-2)','gap:6px','gap:6px','padding:3px 6px','gap:0','gap:2px','padding:var(--sp-1) var(--sp-2)','gap:2px','padding:3px var(--sp-2) 2px','padding:0 var(--sp-1)','margin:2px 0 0','padding:3px','margin:3px var(--sp-1)','margin:0','padding:var(--sp-1) 10px','padding:2px var(--sp-2)','gap:var(--sp-2)','padding:var(--sp-1) var(--sp-2)','margin-left:var(--sp-1)','margin-top:var(--sp-1)','padding-top:var(--sp-1)','gap:var(--sp-2)','padding:var(--chat-gap)','padding-top:0','padding:5px 10px','margin-left:var(--sp-2)','margin-left:var(--sp-2)','padding:1px var(--sp-2)','padding:10px 14px','gap:var(--sp-2)','padding:0','margin-left:6px','margin-left:6px','margin-left:6px','padding-left:var(--sp-3)','margin-top:-5px','margin-top:0','margin-bottom:0','margin:.4em 0','margin:.6em 0 .25em','margin:.3em 0','padding-left:1.5em','margin:.1em 0','margin:.1em 0','margin:.4em 0','padding:.1em 0 .1em .7em','margin:.6em 0','padding:.05em .3em','margin:.4em 0','padding:var(--sp-2) 10px','padding:0','margin:.4em 0','margin:0','padding-top:26px','padding:var(--sp-1) var(--sp-2)','margin:.4em 0','padding:3px var(--sp-2)','margin-left:var(--sp-1)','padding:2px 0','padding:2px 0','margin:6px auto','padding:2px var(--sp-3)','gap:2px var(--sp-1)','padding:var(--sp-1) var(--sp-2)','padding:3px var(--sp-2)','gap:var(--sp-1)','gap:2px','padding:6px','gap:var(--sp-2)','padding:var(--sp-1) var(--sp-2)','padding:var(--sp-1) 6px','padding:0 18px','padding:0 14px','padding:var(--sp-5)','padding:0 var(--sp-3)','gap:14px','gap:var(--usage-in)','gap:var(--usage-in)','padding:0','margin-left:auto','padding:0 6px','gap:var(--sp-2)','padding:0 7px','gap:var(--usage-in)','margin-left:auto','padding:10px var(--sp-3)','gap:0','gap:6px','margin-bottom:var(--sp-1)','gap:var(--sp-4)','padding-left:var(--sp-3)','gap:var(--usage-in)','margin-top:6px','padding-top:6px','gap:var(--sp-2)','margin-top:6px','padding-top:6px','margin-top:6px','padding-top:6px','margin-top:6px','gap:var(--sp-2)','padding:0 var(--sp-3)','margin-left:0'], 'style.css 間距宣告應恰為實測 179 條，改值或新增要在同一張 PR 更新這支守門')
  assert.equal(hasImport(css), false, 'style.css 不應以 @import（含跳脫寫法）帶入未掃的樣式')
  assert.deepEqual(radiusVarRefs(css), ['--radius-1','--radius-1','--radius-1','--radius-1','--radius-1','--radius-1','--radius-1','--usage-pop-r','--usage-rb'], 'style.css 圓角宣告只准引用 --radius-1 七處與恰釘定義的 --usage-pop-r／--usage-rb 各一處，引用其他變數（跨檔定義的自訂變數、間距 --sp-*）要在同一張 PR 更新這支守門')
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--brand-radius)}'), ['--brand-radius'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--sp-2)}'), ['--sp-2'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--radius\\-1)}'), ['--radius-1'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:xvar(--brand-radius)}'), [])
  assert.deepEqual(radiusVarRefs('.a{border-radius:calc(1px +var(--brand-radius))}'), ['--brand-radius'], 'calc 裡 +var( 的間接引用也要列入')
  assert.equal(scanRadius('.a{border-radius:1rem}').radius.length, 1, '非 px 圓角宣告也要被宣告數恰釘抓到')
  assert.deepEqual(scanRadius('.a{border-radius:1rem}').px, [], '非 px 圓角宣告不進寫死 px 清單，靠宣告數與宣告值恰釘擋')
  assert.equal(scanRadius('.a{scroll-margin-top:2rem}').spacing.length, 1, 'scroll 間距宣告也要被宣告數恰釘抓到')
  assert.deepEqual(scanRadius('.a{-khtml-border-radius:4px}').exact.map(d => d.px), ['4px'], '-khtml- 等任意廠商前綴圓角也要掃，舊守門只認 -webkit-／-moz- 會繞過')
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
  assert.deepEqual(scanRadius('.a{-webkit-border-radius:4px;-moz-border-radius:4px;-moz-border-radius-topleft:4px}').exact.map(d => d.px), ['4px', '4px', '4px']); assert.deepEqual(scanRadius('.a{-khtml-border-radius:4px;-o-border-top-left-radius:4px;-ms-border-radius:4px;-khtml-border-bottom-right-radius:4px;-o-border-radius-topright:4px}').exact.map(d => d.px), ['4px', '4px', '4px', '4px', '4px'], '通用廠商前綴圓角（含四角分寫與舊式角名）都要掃到'); assert.deepEqual(scanRadius('.a{-khtml-border-radius:var(--brand-radius)}').radius.map(d => d.prop), ['-khtml-border-radius']); assert.deepEqual(scanRadius('.a{-moz-outline-radius:4px;-moz-outline-radius-topleft:4px}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(scanRadius('.a{border:2px solid red;outline-offset:4px}').decls, [])
  assert.deepEqual(scanRadius('.a{clip-path:inset(0 round 4px)}').exact.map(d => d.px), ['4px']); assert.deepEqual(scanRadius('.a{-webkit-clip-path:inset(0 round 4px);-o-shape-outside:inset(0 round 4px)}').exact.map(d => d.px), ['4px', '4px'], '前綴 clip-path／shape-outside 的 round 歸圓角桶'); assert.deepEqual(radiusVarRefs('.a{-webkit-clip-path:inset(0 round var(--brand-radius))}'), ['--brand-radius'], '前綴 clip-path 的 var 引用也要進圓角判定')
  assert.deepEqual(scanRadius('.a{shape-outside:inset(0 round 4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(
    scanRadius('.a{grid-gap:8px;grid-row-gap:4px;grid-column-gap:12px;gap:16px}').decls.map(d => d.prop),
    ['grid-gap', 'grid-row-gap', 'grid-column-gap', 'gap'],
  )
  assert.deepEqual(scanRadius('.a{grid-gap:8px}').spacingPx.map(d => d.px), ['8px'])
  assert.deepEqual(scanRadius('.a{margin:8px}').spacingPx.map(d => d.px), ['8px']); assert.deepEqual(scanRadius('.a{-webkit-padding-start:4px;-ms-margin-start:8px;-o-scroll-padding-top:4px}').spacingPx.map(d => d.px), ['4px', '8px', '4px'], '通用廠商前綴間距也要掃到')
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
  assert.deepEqual(scanRadius('@property --x{syntax:"<length>";inherits:false;initial-value:4px} .a{border-radius:var(--x)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('/* @property --x{initial-value:4px} */ .a{border-radius:var(--x)}').exact, [])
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

test('#2105 載入 style 的頁面都有以啟用中的 link 載入定義 token 的 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true }).filter(f => /\.html$/i.test(String(f))).map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => sheetLoaded(`pages/${f}`, read(`ui/pages/${f}`), 'themes/base/style.css')).sort()
  assert.deepEqual(loading, ['askpass/askpass.html', 'chat/chat.html', 'list/list.html', 'login/login.html', 'onboard/onboard.html', 'panel/panel.html', 'setup-progress/setup-progress.html', 'toast/toast.html'], '載入 style.css 的頁面清單變了，新增頁面要確認有載入 kit.css 並更新這支守門')
  const uiCodeFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => /\.(?:css|mjs|js)$/i.test(f) && !isVendorPrep(f))
  for (const f of uiCodeFiles) assert.ok(!(f.endsWith('.css') ? maskCommentsAndStrings(read(`ui/${f}`)) : read(`ui/${f}`)).includes('themes/base/style.css'), `ui/${f} 以 JS 或 @import 載入 style.css（CSS 註釋裡提及不算、@import 另由 token 前提全樹禁止），要先更新這支守門的載入判定`); const normLoad = t => t.replace(/\$\{[^}]*\}/g, '').replace(/\\\\/g, '\\').replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/['\x22`]\s*\+\s*['\x22`]/g, ''); const loadRe = /style\.css(?![\w-])|themes\/base\/style(?![\w-])|themes\/base\/\.css|themes\/base\/`|['\x22`]style\.css(?![\w-])|['"`]style['"`]\s*\+|themes\/base\/['"`]\s*\+|themes\/base\/['\x22`]/; const loadHit = t => loadRe.test(normLoad(t)) || loadRe.test(normLoad(t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\$\{([^}]*)\}/g, '$1').replace(/['\x22`+()]/g, ''))) || /style\$\{/.test(t); for (const f of pages.filter(f => !loading.includes(f))) assert.equal(loadHit(read(`ui/pages/${f}`)), false, `ui/pages/${f} 未在載入清單卻提及 style.css（含模板插值形），inline script 動態載入也要先更新這支守門並確認 kit.css`); for (const f of uiCodeFiles.filter(f => /\.(?:mjs|js)$/i.test(f))) assert.equal(loadHit(read(`ui/${f}`).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')), false, `ui/${f} 不應以 JS（字串、拼接或模板插值）動態載入 style.css，要先更新這支守門的載入判定`); for (const hit of ['`../../themes/base/style${\'.css\'}`', '`../../themes/base/${name}.css`', '`style${ext}`', '`themes/base/${name}`', "'themes/base/'+name", '`../../themes/base/style.css`', "`base/${'style.css'}`", "`${'themes/base/style.css'}`", "const d='themes/'+'base/';const s='sty'+'le';link.href=d+s+'.css'", "l.href='themes/base/sty'+('le.css')", "l.href='themes/base/sty'+/*x*/'le.css'"]) assert.equal(loadHit(hit), true, '模板插值動態載入 style.css 要被抓到：' + hit); for (const miss of ['<link rel="stylesheet" href="../../themes/base/kit.css">', '`../../themes/base/kit.css`', "'style'", 'el.style.cssText=1']) assert.equal(loadHit(miss), false, '不是載入 style.css 不誤殺：' + miss)
  for (const f of loading) {
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--radius-1) 卻沒以 link href 載入 kit.css`)
    assert.ok(sheetLive(`pages/${f}`, read(`ui/pages/${f}`), 'themes/base/kit.css'), `${f} 的 kit.css 連結要是啟用中的 stylesheet（rel 含 stylesheet 且非 alternate、無 disabled、media 缺省或 all／screen、href 解析後恰為 themes/base/kit.css）`)
  }
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/base/./style.css">', 'themes/base/style.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes&#47;base&#47;style.css">', 'themes/base/style.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<!-- <link rel="stylesheet" href="../../themes/base/style.css"> -->', 'themes/base/style.css'), false)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/base/style.css.evil">', 'themes/base/style.css'), false)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/base/style.css" href="../../themes/base/kit.css">', 'themes/base/kit.css'), false, '重複 href 瀏覽器只取第一個，後面藏的 kit.css 不算載入')
  for (const fake of ['<link rel="stylesheet" media="not all" href="../../themes/base/kit.css">', '<link rel="alternate stylesheet" href="../../themes/base/kit.css">', '<link rel="preload" href="../../themes/base/kit.css">', '<link rel="stylesheet" disabled href="../../themes/base/kit.css">', '<link rel="stylesheet" href="../../evil/themes/base/kit.css">', '<link rel="stylesheet" type="text/plain" href="../../themes/base/kit.css">', '<script>const s = "<link rel=stylesheet href=../../themes/base/kit.css>"</script>', '<textarea><link rel="stylesheet" href="../../themes/base/kit.css"></textarea>', '<div title="<link rel=stylesheet href=../../themes/base/kit.css>"></div>', '<noscript><link rel="stylesheet" href="../../themes/base/kit.css"></noscript>', '<script><link rel="stylesheet" href="../../themes/base/kit.css">', '<script><link rel="stylesheet" href="../../themes/base/kit.css"></script/>', '<textarea><link rel="stylesheet" href="../../themes/base/kit.css">', '<plaintext><link rel="stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" href="themes/base/kit.css"><base href="../../">', '<base href=""><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<base href><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<base href=" "><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<script><base href="../../"></script><link rel="stylesheet" href="themes/base/kit.css">', '<plaintext/><link rel="stylesheet" href="../../themes/base/kit.css">', '<script/><link rel="stylesheet" href="../../themes/base/kit.css">', '<link-x rel="stylesheet" href="../../themes/base/kit.css">', '<base-x href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<svg><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<math><link rel="stylesheet" href="../../themes/base/kit.css"></math>', '<svg><base href="../../"></svg><link rel="stylesheet" href="themes/base/kit.css">', '<math><base href="../../"></math><link rel="stylesheet" href="themes/base/kit.css">', '<svg><g><link rel="stylesheet" href="../../themes/base/kit.css"></g></svg>', '<svg><foreignObject></foreignObject><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<svg><foreignObject/><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<math><annotation-xml><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>', '<math><annotation-xml encoding="application/mathml+xml"><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>', '<svg><foreignObject><svg><link rel="stylesheet" href="../../themes/base/kit.css"></svg></foreignObject></svg>', '<svg><![CDATA[<link rel="stylesheet" href="../../themes/base/kit.css">]]></svg>', '<svg data-x=">"><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<svg><!-- </svg> --><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<svg><font><link rel="stylesheet" href="../../themes/base/kit.css"></font></svg>', '<math><mi></mi><link rel="stylesheet" href="../../themes/base/kit.css"></math>', '<math><annotation-xml encoding="text/html"/><link rel="stylesheet" href="../../themes/base/kit.css"></math>', '<math><annotation-xml data-encoding="text/html"><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>', '<svg><font data-color="red"><link rel="stylesheet" href="../../themes/base/kit.css"></font></svg>', '<svg/ ><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<svg a=b/><link rel="stylesheet" href="../../themes/base/kit.css"></svg>']) {
    assert.equal(sheetLive('pages/chat/chat.html', fake, 'themes/base/kit.css'), false, fake)
  }
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" type="text/css" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href=" ../../themes/base/style.css ">', 'themes/base/style.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="..\\..\\themes\\base\\style.css">', 'themes/base/style.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="%2e%2e/%2e%2e/themes/base/style.css">', 'themes/base/style.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="styleshee&#116;" href="../../themes/base/style.css">', 'themes/base/style.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<base href="../../"><link rel="stylesheet" href="themes/base/style.css">', 'themes/base/style.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<base href="https://evil.example/"><link rel="stylesheet" href="themes/base/kit.css">', 'themes/base/kit.css'), false)
  for (const sneaky of ['<link rel="stylesheet" media="(min-width:0px)" href="../../themes/base/style.css">', '<link rel="stylesheet" media="print" href="../../themes/base/style.css">', '<link id="narrow-phone-page-css" rel="stylesheet" media="not all" href="../../themes/base/style.css">', '<style>@import "../../themes/base/style.css";</style>', '<style media="print">@import url(../../themes/base/style.css) print;</style>', '<style>@import "../../themes%2fbase%2fstyle.css";</style>', '<link rel="stylesheet" href="../../themes%2fbase%2fstyle.css">', '<link rel="stylesheet" href="../../themes%2Fbase%2Fstyle%2Ecss">']) { assert.equal(sheetLoaded('pages/chat/chat.html', sneaky, 'themes/base/style.css'), true, 'style 載入偵測要放寬（stylesheet link 不論 media、掃 <style> @import、href segment percent-decode），新頁面這樣載入卻沒 kit 要紅：' + sneaky); assert.equal(sheetLive('pages/chat/chat.html', sneaky, 'themes/base/kit.css'), false, '無 kit 時 kit 啟用判定維持嚴格：' + sneaky) }
  for (const fake of ['<!-- <style>@import "../../themes/base/style.css";</style> -->', '<script>const s = "<style>@import \\"../../themes/base/style.css\\";</style>"</script>', '<textarea><style>@import "../../themes/base/style.css";</style></textarea>', '<style>/* @import "../../themes/base/style.css"; */</style>', '<style>@import "../../themes/base/style.css.evil";</style>']) assert.equal(sheetLoaded('pages/chat/chat.html', fake, 'themes/base/style.css'), false, fake)
  assert.equal(sheetLive('pages/chat/chat.html', '<script>1</script/><link rel="stylesheet" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true, '</script/> 是 raw text 的合適結束標籤，之後的真 link 要算載入')
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/base/style.css"><plaintext>', 'themes/base/style.css'), true, 'plaintext 之前的真 link 要算載入')
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="x\u00a0stylesheet" href="../../themes/base/kit.css">', 'themes/base/kit.css'), false, 'rel 內 NBSP 不是 HTML 空白，假連結不算啟用（共用 sheetLive）')
  assert.equal(sheetLive('pages/chat/chat.html', '<template><template></template><link rel="stylesheet" href="../../themes/base/kit.css"></template>', 'themes/base/kit.css'), false, '巢狀 template 內的假連結不算啟用（共用 sheetLive）')
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" media="print, screen" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true, 'media 清單含 screen 的真連結算啟用（共用 sheetLive）')
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" type="" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true, 'type 空值的真連結算啟用（共用 sheetLive）')
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="&Tab;stylesheet" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true, 'rel 內 &Tab; 實體的真連結算啟用（共用 sheetLive）')
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="\x01../../themes/base/kit.css">', 'themes/base/kit.css'), true, 'href 開頭 C0 控制字元會被 URL 解析剝掉，真連結算啟用（共用 sheetLive）')
  assert.equal(sheetLive('pages/chat/chat.html', '<svg><script></svg></script><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', 'themes/base/kit.css'), true, 'svg 內 script 的 </svg> 先關掉 svg，之後的 link 是 HTML 真連結（共用 sheetLive，舊本地版誤判）')
  assert.equal(sheetLive('pages/chat/chat.html', '<math><annotation-xml encoding=" TEXT/HTML "><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>', 'themes/base/kit.css'), false, 'annotation-xml encoding 前後空白不算 text/html 整合點（共用 sheetLive，舊本地版誤判）')
  for (const sneakyImport of ['<style>@\\69mport "../../themes/base/style.css";</style>', '<style>@impor\\74 "../../themes/base/style.css";</style>', '<style>@import "\x01../../themes/base/style.css";</style>', '<style>@import url(../../themes/base/style\\.css);</style>']) assert.equal(sheetLoaded('pages/chat/chat.html', sneakyImport, 'themes/base/style.css'), true, '跳脫／C0 的 style @import 載入 style 要被放寬偵測抓到：' + sneakyImport)
  assert.equal(sheetLive('pages/chat/chat.html', '<base target="_blank"><base href="../../"><link rel="stylesheet" href="themes/base/style.css">', 'themes/base/style.css'), true, '沒 href 的 base 不算，要認第一個帶 href 的')
  for (const real of ['<script-x><link rel="stylesheet" href="../../themes/base/kit.css"></script-x>', '<plaintext-x></plaintext-x><link rel="stylesheet" href="../../themes/base/kit.css">', '<div title="<plaintext>"></div><link rel="stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" href="themes/base/kit.css"><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<svg><foreignObject><link rel="stylesheet" href="../../themes/base/kit.css"></foreignObject></svg>', '<math><annotation-xml encoding="text/html"><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>', "<math><annotation-xml encoding='application/xhtml+xml'><link rel=stylesheet href=../../themes/base/kit.css></annotation-xml></math>", '<svg></svg><link rel="stylesheet" href="../../themes/base/kit.css">', '<math></math><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg/><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><foreignObject><base href="../../"><link rel="stylesheet" href="themes/base/kit.css"></foreignObject></svg>', '<math><annotation-xml encoding="text/html"><base href="../../"><link rel="stylesheet" href="themes/base/kit.css"></annotation-xml></math>', '<svg><foreignObject><svg></svg><link rel="stylesheet" href="../../themes/base/kit.css"></foreignObject></svg>', '<svg><desc><link rel="stylesheet" href="../../themes/base/kit.css"></desc></svg>', '<math><mi><link rel="stylesheet" href="../../themes/base/kit.css"></mi></math>', '<svg><p><link rel="stylesheet" href="../../themes/base/kit.css">', '<div title="<svg>"><link rel="stylesheet" href="../../themes/base/kit.css"></div>', '<script>const s = "<svg>"</script><link rel="stylesheet" href="../../themes/base/kit.css">', '<!-- <svg> --><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><font color="red"><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><FOREIGNOBJECT><link rel="stylesheet" href="../../themes/base/kit.css"></FOREIGNOBJECT></svg>']) assert.equal(sheetLive('pages/chat/chat.html', real, 'themes/base/kit.css'), true, real)
})

test('#2105 kit.css 載入判定：註釋裡的假連結、data-href、假檔名與純文字不算載入，真 link 才算', () => {
  assert.equal(loadsKitCss('<!-- themes/base/kit.css -->'), false); assert.equal(loadsKitCss('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->'), false)
  assert.equal(loadsKitCss('themes/base/kit.css'), false); assert.equal(loadsKitCss('<link data-href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css.evil">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss("<link rel='stylesheet' href='../../themes/base/kit.css'>"), true)
  assert.equal(loadsKitCss('<LINK REL=stylesheet HREF=../../themes/base/kit.css>'), true)
  assert.equal(loadsKitCss('<link rel=stylesheet href=../../themes/base/kit.css/>'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css"/>'), true)
  assert.equal(loadsKitCss('<link rel=stylesheet href=../../themes/base/kit.css />'), true)
})

test('#2105 kit.css 載入判定與圓角掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋／字串／模板字串也不算，RADIUS_TOKENS 凍結不可改值', () => {
  const text = read('test/ui/token-radius-style-base-2105.test.mjs')
  assert.doesNotMatch(text, /\.includes\(\s*['"]themes\/base\/kit\.css['"]\s*\)/, 'style 圓角守門不准用字串包含判定 kit.css 載入')
  assert.equal(Object.isFrozen(RADIUS_TOKENS), true, 'RADIUS_TOKENS 要凍結，不准改值繞過 token 前提')
  assert.equal(Object.isFrozen(SP_TOKENS), true, 'SP_TOKENS 要凍結，不准改值繞過間距 token 前提')
  assert.deepEqual(SP_TOKENS, { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' })
  assert.deepEqual(RADIUS_TOKENS, { '--radius-1': '4px' })
  assert.throws(() => { RADIUS_TOKENS['--radius-1'] = '9px' }, TypeError, '改 RADIUS_TOKENS 的值要丟錯')
  assert.equal(RADIUS_TOKENS['--radius-1'], '4px')
  const exactImports = SCANNER_IMPORT + '\n' + KIT_IMPORT + '\n' + SHEET_IMPORT + '\n' + GUARD_IMPORT + '\n' + SPACING_IMPORT + '\n' + VENDOR_IMPORT
  assert.deepEqual(importViolations(text), [], 'style 圓角守門要完整匯入共用掃描器與 loadsKitCss 且不准本地遮蔽'); assert.notDeepEqual(importViolations(text + '\nconst assert = evil'), [], '真檔再加一條 const assert 遮蔽要被抓到（own 名稱宣告數恰釘）'); assert.notDeepEqual(importViolations(text + '\nconst decodeNamedEntities = t => t'), [], '真檔再加一條 const decodeNamedEntities 遮蔽要被抓到')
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
  for (const banned of ['scanRadius', 'loadsKitCss', 'hasImport', 'sheetLoaded', 'radiusVarRefs', 'importViolations', 'assert']) {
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
  for (const banned of ['scanRadius', 'loadsKitCss', 'hasImport', 'sheetLoaded', 'radiusVarRefs', 'importViolations', 'assert']) {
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
  for (const banned of ['scanRadius', 'loadsKitCss', 'hasImport', 'sheetLoaded', 'radiusVarRefs', 'importViolations', 'assert']) {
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
  for (const banned of ['scanRadius', 'loadsKitCss', 'hasImport', 'sheetLoaded', 'radiusVarRefs', 'importViolations', 'assert']) {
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
    for (const banned of ['scanRadius', 'loadsKitCss', 'hasImport', 'sheetLoaded', 'radiusVarRefs', 'importViolations', 'assert']) for (const make of ltBypasses) {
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
  for (const banned of ['scanRadius', 'loadsKitCss', 'hasImport', 'sheetLoaded', 'radiusVarRefs', 'importViolations', 'assert']) for (const value of ['{}', 'function() {}', 'class {}', '() => {}']) for (const sep of ['\n', ' ', '\r', '\u2028']) for (const cont of ["['m'](", '*m(', '`t`(']) {
    const code = 'class C { x = ' + value + sep + cont + banned + ') }'
    assert.deepEqual(importViolations(exactImports + '\n' + code), [], '欄位值延續呼叫不誤殺：' + JSON.stringify(code))
  }
})
