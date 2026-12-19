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
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const SCANNER_IMPORT = "import { RADIUS_TOKENS, radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'"
const KIT_IMPORT = "import { loadsKitCss } from '../helpers/kit-css-load.mjs'"
const SHEET_IMPORT = "import { sheetLive } from '../helpers/sheet-live-2105.mjs'"
const GUARD_IMPORT = "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'"
const SPACING_IMPORT = "import { TOKENS as SP_TOKENS, maskCommentsAndStrings, propertyInitialValues, spDefinitions } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'"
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
const radiusVarRefs = css => scanRadius(css).radius.flatMap(d => [...d.value.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc).matchAll(/(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/g)].map(m => m[1]))
const indirectDefs = css => [...[...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(--att-r|--usage-rb|--usage-pop-r)[ \t\n\r\f]*:([^;}]+)/g)].map(m => m[1] + ':' + m[2].trim()), ...propertyInitialValues(css).filter(d => ['--att-r', '--usage-rb', '--usage-pop-r'].includes(d.name)).map(d => d.name + ':' + d.value)]
const cssUnescape = text => text.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc)
const hasImport = css => /@[\x00-\x1f]*import(?![\w-])/i.test(cssUnescape(maskCommentsAndStrings(css)))
const LOOSE_ENTITIES = { sol: '/', bsol: '\\', period: '.', colon: ':', percnt: '%', hyphen: '-', Tab: '\t', NewLine: '\n', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decodeLooseEntities = text => text.replace(/&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|(sol|bsol|period|colon|percnt|hyphen|Tab|NewLine|amp|lt|gt|quot|apos);)/g, (_, hex, dec, named) => named ? LOOSE_ENTITIES[named] : String.fromCodePoint(parseInt(hex ?? dec, hex ? 16 : 10)))
const looseBlankForeign = html => {
  const stack = [], out = [], blank = text => text.replace(/[^\n\r]/g, ' '), foreign = () => stack.length > 0 && stack[stack.length - 1].kind !== 'html'
  let i = 0
  while (i < html.length) {
    if (html.startsWith('<!--', i)) { const m = /--!?>/.exec(html.slice(i + 4)), stop = m ? i + 4 + m.index + m[0].length : html.length; out.push(html.slice(i, stop)); i = stop; continue }
    if (foreign() && html.startsWith('<![CDATA[', i)) { const end = html.indexOf(']]>', i + 9), stop = end < 0 ? html.length : end + 3; out.push(blank(html.slice(i, stop))); i = stop; continue }
    if (/^<[!?]/.test(html.slice(i))) { const end = html.indexOf('>', i), stop = end < 0 ? html.length : end + 1; out.push(blank(html.slice(i, stop))); i = stop; continue }
    const m = /^<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(html.slice(i))
    if (!m) { out.push(html[i++]); continue }
    const tagLabel = m[2].toLowerCase(), selfClosing = /(?:^|[\s"'])\/$/.test(m[3]); i += m[0].length
    if (m[1]) { const at = stack.map(e => e.tagLabel).lastIndexOf(tagLabel); if (at >= 0) stack.length = at; out.push(m[0]); continue }
    if ((!foreign() && ['script', 'textarea', 'title', 'style', 'template', 'noscript', 'xmp', 'iframe', 'noembed', 'noframes'].includes(tagLabel)) || (foreign() && ['script', 'style'].includes(tagLabel) && !selfClosing)) {
      const close = new RegExp(`</${tagLabel}(?=[\\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>`, 'i').exec(html.slice(i)), stop = close ? i + close.index + close[0].length : html.length
      out.push(m[0], html.slice(i, stop)); i = stop; continue }
    if (!foreign() && tagLabel === 'plaintext') { out.push(m[0], html.slice(i)); break }
    if (foreign() && (['b', 'big', 'blockquote', 'body', 'br', 'center', 'code', 'dd', 'div', 'dl', 'dt', 'em', 'embed', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'hr', 'i', 'img', 'li', 'listing', 'menu', 'meta', 'nobr', 'ol', 'p', 'pre', 'ruby', 's', 'small', 'span', 'strong', 'strike', 'sub', 'sup', 'table', 'tt', 'u', 'ul', 'var'].includes(tagLabel) || (tagLabel === 'font' && /(?:^|[\s"'/])(?:color|face|size)\s*=/i.test(m[3])))) while (foreign()) stack.pop()
    if (foreign()) {
      const enc = /(?:^|[\s"'/])encoding\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m[3])
      const integration = stack[stack.length - 1].kind === 'svg' ? ['foreignobject', 'desc', 'title'].includes(tagLabel) : ['mi', 'mo', 'mn', 'ms', 'mtext'].includes(tagLabel) || (tagLabel === 'annotation-xml' && ['text/html', 'application/xhtml+xml'].includes(decodeLooseEntities(enc?.[1] ?? enc?.[2] ?? enc?.[3] ?? '').trim().toLowerCase()))
      if (tagLabel === 'link' || tagLabel === 'base') { out.push(blank(m[0])); continue }
      if (!selfClosing && (integration || tagLabel === 'svg' || tagLabel === 'math')) stack.push({ tagLabel, kind: integration ? 'html' : tagLabel })
    } else if (!selfClosing && (tagLabel === 'svg' || tagLabel === 'math')) stack.push({ tagLabel, kind: tagLabel })
    out.push(m[0]) }
  return out.join('')
}
const looseTagAttrs = (html, tagLabel) => {
  const bare = looseBlankForeign(html).replace(/<!--[\s\S]*?(?:--!?>|$)/g, '')
    .replace(/<(script|textarea|title|style|template|noscript|xmp|iframe|noembed|noframes)(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>(?:[\s\S]*?<\/\1(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>|[\s\S]*$)/gi, '')
    .replace(/<\/?[a-zA-Z][\w-]*(?:[^>"']|"[^"]*"|'[^']*')*>/g, tag => new RegExp(`^<\/?(?:link|base|plaintext)(?=[\\s/>])`, 'i').test(tag) ? tag : ' ')
    .replace(/<plaintext(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*$/i, '')
  return [...bare.matchAll(new RegExp(`<${tagLabel}(?=[\\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>`, 'gi'))].map(m => {
    const attrs = {}
    for (const a of m[0].matchAll(/([a-zA-Z-]+)(?:[ \t\n\r\f]*=[ \t\n\r\f]*(?:"([^"]*)"|'([^']*)'|([^ \t\n\r\f>]+)))?/g)) if (!(a[1].toLowerCase() in attrs)) attrs[a[1].toLowerCase()] = decodeLooseEntities(a[2] ?? a[3] ?? a[4] ?? '')
    return { attrs, at: m.index } })
}
const looseLinkTags = html => looseTagAttrs(html, 'link')
const resolveHrefLoose = (pg, href) => {
  const clean = href.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '').replace(/\\/g, '/').split(/[?#]/)[0]
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean) || clean.startsWith('//')) return '\0' + clean
  const parts = clean.startsWith('/') ? [] : pg.split('/').slice(0, -1)
  for (const seg of clean.split('/').flatMap(rawSeg => rawSeg.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\/g, '/').split('/'))) {
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}
const styleImportHrefs = html => [...looseBlankForeign(html).replace(/<!--[\s\S]*?(?:--!?>|$)/g, '').replace(/<(script|textarea|title|template|noscript|xmp|iframe|noembed|noframes)\b(?:[^>"']|"[^"]*"|'[^']*')*>(?:[\s\S]*?<\/\1(?=[\s/>])(?:[^>\"']|\"[^\"]*\"|'[^']*')*>|[\s\S]*$)/gi, '').matchAll(/<style(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)(?:<\/style(?=[\s/>])(?:[^>\"']|\"[^\"]*\"|'[^']*')*>|$)/gi)].flatMap(m => [...m[1].replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '').replace(/<!--|-->/g, '').replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/gs, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc).matchAll(/(?:^|[;}])\s*@import\s*(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)|"([^"]*)"|'([^']*)')/gi)].map(i => (i[1] ?? i[2] ?? i[3] ?? i[4] ?? i[5] ?? '').trim().replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc)))
const sheetLoaded = (pg, html, want) => {
  const bases = looseTagAttrs(html, 'base')
  const baseFrom = at => { const raw = bases.find(b => (at === undefined || b.at < at) && 'href' in b.attrs)?.attrs.href.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, ''); if (raw === undefined || raw === '' || /^[?#]/.test(raw)) return pg; try { new URL(raw, 'https://example.invalid/' + pg) } catch { return pg } return resolveHrefLoose(pg, raw.endsWith('/') ? raw + 'index.html' : raw) }
  const resolveLooseHref = (from, href) => { const clean = href.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, ''); return clean === '' || /^[?#]/.test(clean) ? from : resolveHrefLoose(from, href) }
  return looseLinkTags(html).some(({ attrs: a, at }) => 'href' in a && resolveLooseHref(baseFrom(at), a.href) === want && /(?:^|\s)stylesheet(?:\s|$)/i.test(a.rel ?? '') && !/(?:^|\s)alternate(?:\s|$)/i.test(a.rel ?? '') && !('disabled' in a) && (a.type === undefined || /^\s*text\/css\s*$/i.test(a.type))) || styleImportHrefs(html).some(href => resolveLooseHref(baseFrom(undefined), href) === want)
}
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
    assert.equal(hasImport(read(`ui/${f}`)), false, `ui/${f} 不應以 @import（含跳脫寫法、data: 內嵌也算）轉一手載入 line／kit 或帶入未掃的樣式重定義 token，新增 @import 要在同一張 PR 更新這支守門`)
  }
  const uiFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/'))
  const pageFiles = uiFiles.filter(f => /\.html$/i.test(f))
  assert.ok(pageFiles.length >= 5, `只掃到 ${pageFiles.length} 支頁面，內嵌 style 前提可能是空的`)
  for (const f of pageFiles) { const text = read(`ui/${f}`), bare = text.replace(/<!--|-->/g, ';').replace(/[<>]/g, ';'); assert.deepEqual(radiusDefinitions(bare), [], `ui/${f} 內嵌 style 不應重定義 --radius-1`); assert.deepEqual(spDefinitions(bare), [], `ui/${f} 內嵌 style 不應重定義 --sp-1～--sp-5`); assert.deepEqual(tokenPropertyRegistrations(bare), [], `ui/${f} 內嵌 style 不應以 @property 註冊 --radius-1／--sp-1～--sp-5`); for (const m of text.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) { const decl = decodeLooseEntities(m[1] ?? m[2] ?? m[3]); assert.deepEqual(radiusDefinitions('.x{' + decl + '}'), [], `ui/${f} style 屬性不應重定義 --radius-1`); assert.deepEqual(spDefinitions('.x{' + decl + '}'), [], `ui/${f} style 屬性不應重定義 --sp-1～--sp-5`) } }
  for (const f of uiFiles.filter(f => /\.(?:mjs|js|html)$/i.test(f))) assert.doesNotMatch(read(`ui/${f}`), /setProperty\(\s*['"`]--(?:radius-1|sp-[1-5])['"`]/, `ui/${f} 不應用 setProperty 重定義 --radius-1／--sp-1～--sp-5`)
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
test('#2105 line 圓角：宣告數恰釘（圓角 44 條、間距 84 條）、圓角值恰為實測序列、寫死 px 恰 26 處、等值 4px 寫死零處、token 用處恰 2、非 px 白名單恰 20 處、間接圓角變數恰釘、間距寫死恰 54 處，新增寫死／非 px／間接引用都要更新守門', () => {
  const css = read('ui/themes/line/line.css')
  const found = scanRadius(css)
  assert.equal(found.decls.length, 128, `line.css 圓角／間距宣告應恰為實測 128 條，掃到 ${found.decls.length} 條，新增宣告（非 px 圓角、scroll 間距都算）要在同一張 PR 更新這支守門`); assert.equal(found.radius.length, 44, `line.css 圓角宣告應恰為實測 44 條（含 clip-path 三處），掃到 ${found.radius.length} 條，新增非 px 圓角宣告（rem／%／關鍵字／calc 縮放）也要在同一張 PR 更新這支守門`)
  assert.equal(found.spacing.length, 84, `line.css 間距宣告應恰為實測 84 條，掃到 ${found.spacing.length} 條，新增 scroll 間距等宣告也要在同一張 PR 更新這支守門`)
  assert.deepEqual(found.radius.map(d => d.prop), ["border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-top-left-radius","border-top-right-radius","clip-path","clip-path","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","clip-path","border-radius","border-top-left-radius","border-top-right-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius","border-radius"], 'line.css 圓角宣告屬性應恰為實測序列，換成四角分寫或廠商前綴要在同一張 PR 更新這支守門')
  assert.deepEqual(found.radius.map(d => d.value), ["7px","7px","999px","50%","999px","14px","50%","999px","0","0","20px","50%","50%","14px","8px","50%","14px","14px","14px","17px","var(--radius-1)","var(--radius-1)","polygon(100% 0,100% 100%,0 0)","polygon(0 0,100% 0,0 100%)","999px","10px","999px","12px","0 3px 3px 0","0 0 3px 3px","inset(0 30% 0 30%)","999px","17px","17px","50%","0","0","50%","50%","999px","0","8px","0","50%"], 'line.css 圓角宣告值應恰為實測序列，兩處 var(--radius-1) 是等值 token 化、其餘沒有等值設計變數（--radius-1 為 4px），換值或新增都要在同一張 PR 更新這支守門')
  assert.deepEqual(found.px.map(d => d.px), ["7px","7px","999px","999px","14px","999px","20px","14px","8px","14px","14px","14px","17px","999px","10px","999px","12px","3px","3px","3px","3px","999px","17px","17px","999px","8px"], 'line.css 寫死圓角 px 應恰為實測 26 處（遷移前 28 處），換值或新增都要在同一張 PR 更新這支守門')
  assert.deepEqual(found.exact, [], '等於 --radius-1 的寫死 4px 應恰為零處，新增的要改 var(--radius-1)'); assert.equal(found.tokenUses, 2, `圓角 token 用處應恰為實測 2 處，掃到 ${found.tokenUses} 處，遷移時要在同一張 PR 更新這支守門`)
  assert.deepEqual(found.radius.map(d => d.value).filter(v => !/px/i.test(v)), ["50%","50%","0","0","50%","50%","50%","var(--radius-1)","var(--radius-1)","polygon(100% 0,100% 100%,0 0)","polygon(0 0,100% 0,0 100%)","inset(0 30% 0 30%)","50%","0","0","50%","50%","0","0","50%"], 'line.css 非 px 圓角白名單應恰為實測序列（50%／0／clip-path polygon 與 inset／var(--radius-1) 兩處），新增 rem／%／關鍵字圓角要在同一張 PR 更新這支守門')
  assert.deepEqual(indirectDefs(css), ['--att-r:14px', '--usage-rb:999px', '--usage-pop-r:10px'], 'line.css 間接圓角變數 --att-r／--usage-rb／--usage-pop-r 應恰為實測三處定義（別檔的 border-radius 引用它們），一般定義與 @property initial-value 都算，改值、改成等值 4px 或新增同類定義都要在同一張 PR 更新這支守門')
  assert.deepEqual(indirectDefs('@property --att-r{initial-value:4px}'), ['--att-r:4px'], '間接圓角變數以 @property initial-value 定義也要被恰釘抓到')
  assert.deepEqual(indirectDefs('@propert\\79 --usage-rb{initial-value:4px}'), ['--usage-rb:4px']); assert.deepEqual(indirectDefs('@property --usage-pop\\-r{initial-value:4px}'), ['--usage-pop-r:4px'])
  assert.deepEqual(found.spacingPx.map(d => d.px), ["14px","10px","10px","14px","7px","6px","0px","9px","42px","9px","14px","9px","42px","9px","14px","3px","42px","13px","3px","14px","6px","58px","58px","38px","56px","60px","6px","14px","2px","6px","3px","14px","2px","2px","6px","1px","2px","6px","14px","10px","2px","6px","6px","1px","6px","14px","14px","2px","6px","6px","6px","6px","2px","5px"], 'line.css 間距寫死 px 應恰為實測 54 處，換值、換成非 px 單位或新增都要在同一張 PR 更新這支守門')
  assert.deepEqual(found.spacing.map(d => `${d.prop}:${d.value}`), ["margin-bottom:0","padding:0","padding:0 14px","gap:10px","padding:10px 14px","padding:0 7px","padding:var(--sp-2) var(--sp-3)","gap:6px","margin:0","padding:0","padding:var(--sp-2) var(--sp-3) calc(var(--sp-2) + env(safe-area-inset-bottom,0px))","padding:0","margin:0","padding:9px 42px 9px 14px","padding:9px 42px 9px 14px","padding:0","margin:0 0 3px -42px","padding:0","gap:var(--sp-1)","padding:0","margin:0","margin:0","padding:0","padding:var(--sp-2) var(--sp-3)","padding:0 var(--sp-3)","padding:var(--sp-2) 13px","margin:var(--sp-1) auto","padding:3px 14px","gap:var(--sp-3)","padding:var(--sp-2) var(--sp-3)","gap:var(--sp-3)","margin:0","padding:0 6px","padding-right:58px","margin-right:58px","padding-right:0","padding-left:38px","padding:56px var(--sp-4)","margin:0 auto var(--sp-3)","padding-left:60px","gap:6px","padding:14px 0","padding:0","margin:0","margin-top:auto","padding-left:0","gap:2px","margin:6px auto","padding:3px 14px","margin:0 0 2px 2px","gap:6px","gap:1px","margin:0 0 2px","padding:0","margin-top:-6px","gap:var(--sp-2)","padding:0 14px 0 10px","padding:0","padding:0 var(--sp-1)","gap:var(--sp-1)","gap:2px","padding:6px var(--sp-2) 6px var(--sp-1)","padding:0 var(--sp-1)","margin:0","padding:0","margin-left:1px","padding:0 6px","padding:var(--sp-3) 14px","padding:var(--sp-2) 14px var(--sp-1)","padding:0","gap:0","padding:0","gap:0","gap:2px","padding:6px var(--sp-2) 0","gap:0","padding:0","gap:6px","padding:var(--sp-1) var(--sp-2) var(--sp-2)","padding:6px","padding:0 var(--sp-2) 6px","padding:var(--sp-2) var(--sp-2) var(--sp-1)","padding:2px","padding:5px"], 'line.css 間距宣告屬性與值應恰為實測 84 處，換成非 px 值、calc 縮放、引用其他變數或換屬性（clip-path／scroll 間距）都要在同一張 PR 更新這支守門')
  assert.equal(hasImport(css), false, 'line.css 不應以 @import（含跳脫寫法）帶入未掃的樣式')
  assert.deepEqual(radiusVarRefs(css).filter(ref => ref !== '--radius-1'), [], 'line 圓角宣告只准引用 var(--radius-1)，引用其他變數（跨檔定義的自訂變數、間距 --sp-*、字級 --fs-*）都算繞過圓角尺度')
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--brand-radius)}'), ['--brand-radius']); assert.deepEqual(radiusVarRefs('.a{border-radius:var(--sp-2)}'), ['--sp-2'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--radius\\-1)}'), ['--radius-1']); assert.deepEqual(radiusVarRefs('.a{border-radius:xvar(--brand-radius)}'), []); assert.equal(scanRadius('.a{border-radius:1rem}').radius.length, 1, '非 px 圓角宣告也要被宣告數恰釘抓到')
  assert.deepEqual(scanRadius('.a{border-radius:1rem}').px, [], '非 px 圓角宣告不進寫死 px 清單，靠宣告數與宣告值恰釘擋'); assert.equal(scanRadius('.a{scroll-margin-top:2rem}').spacing.length, 1, 'scroll 間距宣告也要被宣告數恰釘抓到')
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
test('#2105 載入 line.css 的頁面都有以啟用中的 link 載入定義 token 的 kit.css（line.css 載入偵測放寬不論 media／@import，kit 啟用判定維持嚴格）', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => /\.html?$/i.test(String(f)))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => sheetLoaded(`pages/${f}`, read(`ui/pages/${f}`), 'themes/line/line.css')).sort()
  assert.deepEqual(loading, ['askpass/askpass.html', 'chat/chat.html', 'list/list.html', 'login/login.html', 'onboard/onboard.html', 'panel/panel.html', 'setup-progress/setup-progress.html', 'toast/toast.html'], '載入 line.css 的頁面清單變了，新增頁面要確認有載入 kit.css 並更新這支守門')
  for (const f of loading) {
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--radius-1) 卻沒以 link href 載入 kit.css`)
    assert.ok(sheetLive(`pages/${f}`, read(`ui/pages/${f}`), 'themes/base/kit.css'), `${f} 的 kit.css 連結要是啟用中的 stylesheet（rel 含 stylesheet 且非 alternate、無 disabled、media 缺省或 all／screen、href 解析後恰為 themes/base/kit.css）`)
  }
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/line/./line.css">', 'themes/line/line.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes&#47;line&#47;line.css">', 'themes/line/line.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<!-- <link rel="stylesheet" href="../../themes/line/line.css"> -->', 'themes/line/line.css'), false)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/line/line.css.evil">', 'themes/line/line.css'), false)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/line/line.css" href="../../themes/base/kit.css">', 'themes/base/kit.css'), false, '重複 href 瀏覽器只取第一個，後面藏的 kit.css 不算載入')
  for (const fake of ['<link rel="stylesheet" media="not all" href="../../themes/base/kit.css">', '<link rel="alternate stylesheet" href="../../themes/base/kit.css">', '<link rel="preload" href="../../themes/base/kit.css">', '<link rel="stylesheet" disabled href="../../themes/base/kit.css">', '<link rel="stylesheet" href="../../evil/themes/base/kit.css">', '<link rel="stylesheet" type="text/plain" href="../../themes/base/kit.css">', '<script>const s = "<link rel=stylesheet href=../../themes/base/kit.css>"</script>', '<textarea><link rel="stylesheet" href="../../themes/base/kit.css"></textarea>', '<div title="<link rel=stylesheet href=../../themes/base/kit.css>"></div>', '<noscript><link rel="stylesheet" href="../../themes/base/kit.css"></noscript>', '<script><link rel="stylesheet" href="../../themes/base/kit.css">', '<script><link rel="stylesheet" href="../../themes/base/kit.css"></script/>', '<textarea><link rel="stylesheet" href="../../themes/base/kit.css">', '<plaintext><link rel="stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" href="themes/base/kit.css"><base href="../../">', '<base href=""><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<base href><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<base href=" "><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<script><base href="../../"></script><link rel="stylesheet" href="themes/base/kit.css">', '<plaintext/><link rel="stylesheet" href="../../themes/base/kit.css">', '<script/><link rel="stylesheet" href="../../themes/base/kit.css">', '<link-x rel="stylesheet" href="../../themes/base/kit.css">', '<base-x href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<svg><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<math><link rel="stylesheet" href="../../themes/base/kit.css"></math>', '<svg><base href="../../"></svg><link rel="stylesheet" href="themes/base/kit.css">', '<math><base href="../../"></math><link rel="stylesheet" href="themes/base/kit.css">', '<svg><g><link rel="stylesheet" href="../../themes/base/kit.css"></g></svg>', '<svg><foreignObject></foreignObject><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<svg><foreignObject/><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<math><annotation-xml><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>', '<math><annotation-xml encoding="application/mathml+xml"><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>', '<svg><foreignObject><svg><link rel="stylesheet" href="../../themes/base/kit.css"></svg></foreignObject></svg>', '<svg><![CDATA[<link rel="stylesheet" href="../../themes/base/kit.css">]]></svg>', '<svg data-x=">"><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<svg><!-- </svg> --><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<svg><font><link rel="stylesheet" href="../../themes/base/kit.css"></font></svg>', '<math><mi></mi><link rel="stylesheet" href="../../themes/base/kit.css"></math>', '<math><annotation-xml encoding="text/html"/><link rel="stylesheet" href="../../themes/base/kit.css"></math>', '<math><annotation-xml data-encoding="text/html"><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>', '<svg><font data-color="red"><link rel="stylesheet" href="../../themes/base/kit.css"></font></svg>', '<svg/ ><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', '<svg a=b/><link rel="stylesheet" href="../../themes/base/kit.css"></svg>']) {
    assert.equal(sheetLive('pages/chat/chat.html', fake, 'themes/base/kit.css'), false, fake)
  }
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" type="text/css" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href=" ../../themes/line/line.css ">', 'themes/line/line.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="..\\..\\themes\\line\\line.css">', 'themes/line/line.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="%2e%2e/%2e%2e/themes/line/line.css">', 'themes/line/line.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="styleshee&#116;" href="../../themes/line/line.css">', 'themes/line/line.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<base href="../../"><link rel="stylesheet" href="themes/line/line.css">', 'themes/line/line.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<base href="https://evil.example/"><link rel="stylesheet" href="themes/base/kit.css">', 'themes/base/kit.css'), false)
  for (const sneaky of ['<link rel="stylesheet" media="(min-width:0px)" href="../../themes/line/line.css">', '<link rel="stylesheet" media="screen and (min-width:0px)" href="../../themes/line/line.css">', '<link rel="stylesheet" media="print" href="../../themes/line/line.css">', '<style>@import "../../themes/line/line.css";</style>', '<style media="print">@import url(../../themes/line/line.css) print;</style>', '<style>@import "../../themes/line/li%6ee.css";</style>', '<link rel="stylesheet" href="../../themes/line/li%6ee.css">', '<link rel="stylesheet" href="../../themes/line/line%2ecss">', '<svg><style>@import "../../themes/line/line.css";</style></svg>', '<math><style>@import "../../themes/line/line.css";</style></math>', '<link rel="stylesheet" href="../../themes/line/line&period;css">', '<link rel="stylesheet" href="..&bsol;..&bsol;themes&bsol;line&bsol;line.css">', '<link rel="stylesheet" href="../../themes/line/line.c&Tab;ss">', '<base href="../&period;&period;/"><link rel="stylesheet" href="themes/line/line.css">', '<style>@\\69mport "../../themes/line/line.css";</style>', '<style>@import u\\72l(../../themes/line/line.css);</style>', '<link rel="stylesheet" href="\u0001../../themes/line/line.css">']) {
    assert.equal(sheetLoaded('pages/chat/chat.html', sneaky, 'themes/line/line.css'), true, 'line 載入偵測要放寬（stylesheet link 不論 media、掃 <style> @import、href segment percent-decode），新頁面這樣載入卻沒 kit 要紅：' + sneaky)
    assert.equal(sheetLive('pages/chat/chat.html', sneaky, 'themes/base/kit.css'), false, '無 kit 時 kit 啟用判定維持嚴格、不能算有載入 kit：' + sneaky)
  }
  for (const fake of ['<!-- <style>@import "../../themes/line/line.css";</style> -->', '<script>const s = "<style>@import \\"../../themes/line/line.css\\";</style>"</script>', '<textarea><style>@import "../../themes/line/line.css";</style></textarea>', '<style>/* @import "../../themes/line/line.css"; */</style>', '<style>@import "../../themes/line/line.css.evil";</style>']) {
    assert.equal(sheetLoaded('pages/chat/chat.html', fake, 'themes/line/line.css'), false, fake)
  }
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" media="(min-width:0px)" href="../../themes/base/kit.css">', 'themes/base/kit.css'), false, 'kit 啟用判定維持嚴格：media 條件式不算啟用中的 kit')
  assert.equal(sheetLive('pages/chat/chat.html', '<style>@import "../../themes/base/kit.css";</style>', 'themes/base/kit.css'), false, 'kit 啟用判定維持嚴格：<style> @import 不算啟用中的 kit link')
  assert.equal(sheetLoaded('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/line/line&#38;period;css">', 'themes/line/line.css'), false, '實體只解一趟：&#38;period; 是字面 &period;，不算 line.css')
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/base/kit.css" integrity="sha384-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==">', 'themes/base/kit.css'), false, 'kit 連結帶 integrity 雜湊對不上會被瀏覽器擋下，不算啟用中的 kit')
  for (const fake of ['<link rel="x\u00A0stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet\u00A0" href="../../themes/base/kit.css">', '<select><link rel="stylesheet" href="../../themes/base/kit.css"></select>', '<frameset><link rel="stylesheet" href="../../themes/base/kit.css"></frameset>']) assert.equal(sheetLive('pages/chat/chat.html', fake, 'themes/base/kit.css'), false, '共用 sheetLive 判定：NBSP 黏 rel、藏進 select／frameset 的假 kit 連結不算載入：' + fake)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" media="only screen" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true, '共用 sheetLive 判定：media=only screen 的真 kit 連結算啟用中'); assert.equal(sheetLoaded('pages/chat/chat.html', '<base href="../../themes/line/line.css"><link rel="stylesheet" href="">', 'themes/line/line.css'), true, 'base 指向 line.css 本身加空 href，瀏覽器解析為 base 本身、真的載入 line'); assert.equal(sheetLoaded('pages/chat/chat.html', '<base href="../../themes/line/line.css"><link rel="stylesheet" href="#x">', 'themes/line/line.css'), true, '純 fragment href 同樣解析為 base 本身'); assert.equal(sheetLoaded('pages/chat/chat.html', '<base href="../../themes/line/line.css"><style>@import "";</style>', 'themes/line/line.css'), true, '空 @import 同樣解析為 base 本身'); assert.equal(sheetLoaded('pages/chat/chat.html', '<base href="../../themes/line/line.css"><link rel="stylesheet">', 'themes/line/line.css'), false, '無 href 屬性不載入，與空 href 區分'); assert.equal(sheetLoaded('pages/chat/chat.html', '<base href="https://[::1/a/b/c"><link rel="stylesheet" href="../../themes/line/line.css">', 'themes/line/line.css'), true, 'base 是無效 URL 時瀏覽器 fallback 文件 URL，line 真載入要抓到'); assert.equal(sheetLoaded('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/line/line&#X2E;css">', 'themes/line/line.css'), true, '大寫 X 十六進位實體的 href 也要解碼'); assert.equal(sheetLoaded('pages/chat/chat.html', '<link rel="styleshee&#X74;" href="../../themes/line/line.css">', 'themes/line/line.css'), true, '大寫 X 十六進位實體的 rel 也要解碼')
  for (const fake of ['<link rel="stylesheet" media="only\u00A0screen" href="../../themes/base/kit.css">', '<link rel="stylesheet" media="screen\u00A0" href="../../themes/base/kit.css">', '<link rel="stylesheet" media="screen and (max-width:0px)" href="../../themes/base/kit.css">', '<link rel="stylesheet" media="all and (max-width:0px)" href="../../themes/base/kit.css">', '<link rel="stylesheet" type="text/css\u00A0" href="../../themes/base/kit.css">', '<link rel="stylesheet" type="\u00A0text/css" href="../../themes/base/kit.css">', '<style><link rel="stylesheet" href="../../themes/base/kit.css"></style>', '<title><link rel="stylesheet" href="../../themes/base/kit.css"></title>', '<xmp><link rel="stylesheet" href="../../themes/base/kit.css"></xmp>']) assert.equal(sheetLive('pages/chat/chat.html', fake, 'themes/base/kit.css'), false, '共用 sheetLive 判定：rel／type／media 只認 ASCII 空白、media 帶條件不算無條件、raw-text 元素裡的假 link 不算載入：' + fake)
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" media="print, screen" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true, 'media 清單含 screen 的真連結算啟用（共用 sheetLive）')
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" type="" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true, 'type 空值的真連結算啟用（共用 sheetLive）')
  assert.equal(sheetLoaded('pages/chat/chat.html', '<style>.a{content:"@import \\"../../themes/line/line.css\\""}</style>', 'themes/line/line.css'), false, 'style 字串裡的 @import 不是匯入')
  assert.equal(sheetLive('pages/chat/chat.html', '<script>1</script/><link rel="stylesheet" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true, '</script/> 是 raw text 的合適結束標籤，之後的真 link 要算載入')
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/line/line.css"><plaintext>', 'themes/line/line.css'), true, 'plaintext 之前的真 link 要算載入')
  assert.equal(sheetLive('pages/chat/chat.html', '<base target="_blank"><base href="../../"><link rel="stylesheet" href="themes/line/line.css">', 'themes/line/line.css'), true, '沒 href 的 base 不算，要認第一個帶 href 的')
  for (const real of ['<script-x><link rel="stylesheet" href="../../themes/base/kit.css"></script-x>', '<plaintext-x></plaintext-x><link rel="stylesheet" href="../../themes/base/kit.css">', '<div title="<plaintext>"></div><link rel="stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" href="themes/base/kit.css"><base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', '<svg><foreignObject><link rel="stylesheet" href="../../themes/base/kit.css"></foreignObject></svg>', '<math><annotation-xml encoding="text/html"><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>', "<math><annotation-xml encoding='application/xhtml+xml'><link rel=stylesheet href=../../themes/base/kit.css></annotation-xml></math>", '<svg></svg><link rel="stylesheet" href="../../themes/base/kit.css">', '<math></math><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg/><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><foreignObject><base href="../../"><link rel="stylesheet" href="themes/base/kit.css"></foreignObject></svg>', '<math><annotation-xml encoding="text/html"><base href="../../"><link rel="stylesheet" href="themes/base/kit.css"></annotation-xml></math>', '<svg><foreignObject><svg></svg><link rel="stylesheet" href="../../themes/base/kit.css"></foreignObject></svg>', '<svg><desc><link rel="stylesheet" href="../../themes/base/kit.css"></desc></svg>', '<math><mi><link rel="stylesheet" href="../../themes/base/kit.css"></mi></math>', '<svg><p><link rel="stylesheet" href="../../themes/base/kit.css">', '<div title="<svg>"><link rel="stylesheet" href="../../themes/base/kit.css"></div>', '<script>const s = "<svg>"</script><link rel="stylesheet" href="../../themes/base/kit.css">', '<!-- <svg> --><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><font color="red"><link rel="stylesheet" href="../../themes/base/kit.css">', '<svg><FOREIGNOBJECT><link rel="stylesheet" href="../../themes/base/kit.css"></FOREIGNOBJECT></svg>', '<math><annotation-xml encoding="TEXT/HTML"><link rel="stylesheet" href="../../themes/base/kit.css"></annotation-xml></math>']) assert.equal(sheetLive('pages/chat/chat.html', real, 'themes/base/kit.css'), true, real)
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
  const text = read('test/ui/token-radius-line-2105.test.mjs')
  assert.doesNotMatch(text, /\.includes\(\s*['"]themes\/base\/kit\.css['"]\s*\)/, 'line 圓角守門不准用字串包含判定 kit.css 載入')
  assert.equal(Object.isFrozen(RADIUS_TOKENS), true, 'RADIUS_TOKENS 要凍結，不准改值繞過 token 前提')
  assert.deepEqual(RADIUS_TOKENS, { '--radius-1': '4px' })
  assert.throws(() => { RADIUS_TOKENS['--radius-1'] = '9px' }, TypeError, '改 RADIUS_TOKENS 的值要丟錯')
  assert.equal(RADIUS_TOKENS['--radius-1'], '4px')
  const exactImports = SCANNER_IMPORT + '\n' + KIT_IMPORT + '\n' + SHEET_IMPORT + '\n' + GUARD_IMPORT + '\n' + SPACING_IMPORT
  assert.deepEqual(importViolations(text), [], 'line 圓角守門要完整匯入共用掃描器與 loadsKitCss 且不准本地遮蔽')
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
