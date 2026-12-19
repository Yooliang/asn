import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'
import { sheetLive } from '../helpers/sheet-live-2105.mjs'
import { RADIUS_TOKENS, radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { TOKENS as SP_TOKENS, maskCommentsAndStrings, spDefinitions } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')

const SCANNER_IMPORT = "import { RADIUS_TOKENS, radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'"
const KIT_IMPORT = "import { loadsKitCss } from '../helpers/kit-css-load.mjs'"
const SHEET_IMPORT = "import { sheetLive } from '../helpers/sheet-live-2105.mjs'"
const GUARD_IMPORT = "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'"
const SPACING_IMPORT = "import { TOKENS as SP_TOKENS, maskCommentsAndStrings, spDefinitions } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'"
const EXACT_IMPORTS = Object.freeze([SCANNER_IMPORT, KIT_IMPORT, SHEET_IMPORT, GUARD_IMPORT, SPACING_IMPORT])
const BANNED_NAMES = Object.freeze(['RADIUS_TOKENS', 'radiusDefinitions', 'scanRadius', 'tokenPropertyRegistrations', 'loadsKitCss', 'sheetLive', 'linkTags', 'tagAttrs', 'resolveHref', 'decodeEntities', 'entityChar', 'NAMED_ENTITIES', 'RAW_TEXT', 'BREAKOUT', 'INTEGRATION', 'parseTags', 'boundNames', 'lexJs', 'SP_TOKENS', 'maskCommentsAndStrings', 'spDefinitions', 'scan', 'radiusDecls', 'customProps', 'hardcodedPx', 'pxByProp', 'varSpans', 'plainPx', 'propertyInitialValues', 'cssTrim', 'TOKENS', 'EXACT', 'RADIUS_NAME', 'TOKEN_NAME', 'RADIUS_VAR', 'SP_NAME'])
const importViolations = source => {
  const { masked, tokens } = lexJs(source)
  const maskedLines = masked.split(/\r\n|[\n\r\u2028\u2029]/), sourceLines = source.split(/\r\n|[\n\r\u2028\u2029]/)
  const skeleton = line => line.replace(/'[^']*'/, m => "'" + ' '.repeat(m.length - 2) + "'")
  const exactLines = new Set()
  maskedLines.forEach((line, idx) => { if (EXACT_IMPORTS.some(exact => skeleton(exact) === line && sourceLines[idx] === exact)) exactLines.add(idx) })
  const violations = EXACT_IMPORTS.filter(exact => !maskedLines.some((line, idx) => skeleton(exact) === line && sourceLines[idx] === exact)).map(exact => 'missing exact import: ' + exact)
  const bound = boundNames(tokens.filter(token => !exactLines.has(token.line)))
  for (const banned of BANNED_NAMES) if (bound.has(banned)) violations.push('local redefinition: ' + banned)
  return violations
}
const kitRootDefs = css => {
  const bare = maskCommentsAndStrings(css)
  const scopes = {}
  let depth = 0, start = 0, selector = ''
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === '{') { if (depth === 0) { selector = bare.slice(start, i).trim(); start = i + 1 } depth++ }
    else if (bare[i] === '}') { depth--; if (depth === 0) { scopes[selector] = (scopes[selector] ?? '') + bare.slice(start, i); start = i + 1 } }
  }
  return Object.fromEntries([...(scopes[':root'] ?? '').matchAll(/(?:^|;)[ \t\n\r\f]*(--radius-1)[ \t\n\r\f]*:([^;}]*)/g)].map(m => [m[1], m[2].trim()]))
}
const radiusVarRefs = css => scanRadius(css).radius.flatMap(d => {
  const value = d.value.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc)
  return [...value.matchAll(/(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/g)].map(m => m[1])
})

const hasImport = css => /@import(?![\w-])/i.test(maskCommentsAndStrings(css))
const cssUnescape = text => text.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc)
const resolveLoose = (pg, href) => { const clean = href.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '').replace(/\\/g, '/').split(/[?#]/)[0]; if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean) || clean.startsWith('//')) return '\0' + clean; const parts = clean.startsWith('/') ? [] : pg.split('/').slice(0, -1); for (const seg of clean.split('/').flatMap(raw => raw.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\/g, '/').split('/'))) { if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg) } return parts.join('/') }
const stripRaw = html => html.replace(/<plaintext(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*$/i, '').replace(/<!-->|<!--->|<!--[\s\S]*?(?:--!?>|$)/g, '').replace(/<(script|textarea|title|template|noscript|xmp|iframe|noembed|noframes|select|frameset)(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>(?:[\s\S]*?<\/\1(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>|[\s\S]*$)/gi, '')
const styleImportHrefs = html => [...stripRaw(html).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (m, inner) => /<style(?=[\s/>])/i.test(inner) ? '' : inner).matchAll(/<style(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)(?:<\/style(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>|$)/gi)].flatMap(m => [...cssUnescape(m[1].replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '').replace(/<!--|-->/g, '')).matchAll(/(?:^|[;}])\s*@import\s*(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)|"([^"]*)"|'([^']*)')/gi)].map(i => (i[1] ?? i[2] ?? i[3] ?? i[4] ?? i[5] ?? '').trim()))
const decodeEntLoose = value => value.replace(/&(period|bsol|percnt|sol|colon|Tab|NewLine);/g, (_, n) => ({ period: '.', bsol: '\\', percnt: '%', sol: '/', colon: ':', Tab: '\t', NewLine: '\n' })[n]).replace(/&#(?:[xX]([0-9a-fA-F]+)|(\d+));?/g, (_, hex, dec) => String.fromCodePoint(parseInt(hex ?? dec, hex ? 16 : 10)))
const decodeHrefLoose = value => decodeEntLoose(value).replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
const looseLinkHtml = html => html.replace(/<(link|base)(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/gi, (_, tagName, inner) => { const attrs = {}; for (const a of inner.matchAll(/([^\s/>=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) { const key = a[1].toLowerCase(); if (!(key in attrs)) attrs[key] = a[2] ?? a[3] ?? a[4] ?? '' } const esc = v => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;'); const rel = decodeEntLoose(attrs.rel ?? '').split(/[\t\n\f\r ]+/).filter(t => t && t.toLowerCase() !== 'alternate').join(' '); return '<' + tagName.toLowerCase() + (rel ? ' rel="' + esc(rel) + '"' : '') + ('href' in attrs ? ' href="' + esc(decodeHrefLoose(attrs.href)) + '"' : '') + '>' })
const sheetLoaded = (pg, html, want) => { const bare = stripRaw(html).replace(/<(svg|math)(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>(?:[\s\S]*?<\/\1(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>|[\s\S]*$)/gi, ''); const baseTag = [...bare.matchAll(/<base(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/gi)].map(m => m[0]).find(tag => /\bhref\s*=/i.test(tag)) ?? ''; const baseHref = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(baseTag); const base = baseHref ? decodeHrefLoose(baseHref[1] ?? baseHref[2] ?? baseHref[3] ?? '') : ''; const from = !base || /^[?#]/.test(base) ? pg : resolveLoose(pg, base.endsWith('/') ? base + 'index.html' : base); return sheetLive(pg, looseLinkHtml(html), want) || styleImportHrefs(html).some(href => resolveLoose(from, href) === want) }
const stylesheetHrefs = (pg, html) => { const parseAttrs = inner => { const attrs = {}; for (const a of inner.matchAll(/([^\s/>=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) { const key = a[1].toLowerCase(); if (!(key in attrs)) attrs[key] = a[2] ?? a[3] ?? a[4] ?? '' } return attrs }; const linkTagsRaw = [...html.matchAll(/<link(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)], baseTagsRaw = [...html.matchAll(/<base(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)]; const unparsed = (html.match(/<link(?=[\s/>])/gi) ?? []).length !== linkTagsRaw.length || (html.match(/<base(?=[\s/>])/gi) ?? []).length !== baseTagsRaw.length; const froms = [...new Set([pg, ...baseTagsRaw.map(m => parseAttrs(m[1])).filter(a => 'href' in a).map(a => decodeHrefLoose(a.href)).filter(base => base && !/^[?#]/.test(base)).map(base => resolveLoose(pg, base.endsWith('/') ? base + 'index.html' : base))])]; const hrefs = linkTagsRaw.map(m => parseAttrs(m[1])).filter(a => /(?:^|[\t\n\f\r ])stylesheet(?:[\t\n\f\r ]|$)/i.test(decodeEntLoose(a.rel ?? '')) && 'href' in a).map(a => decodeHrefLoose(a.href)); return [...(unparsed ? ['\0unparsed-link-or-base'] : []), ...hrefs.flatMap(href => froms.map(from => from.startsWith('\0') ? from : resolveLoose(from, href)))] }
const decodeInlineEntities = text => text
  .replace(/&#[xX]([0-9a-fA-F]+);?/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#(\d+);?/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
  .replace(/&(colon|sol|period|Tab|NewLine);/g, (_, name) => ({ colon: ':', sol: '/', period: '.', Tab: '\t', NewLine: '\n' })[name])
const inlineStyles = html => [...html.matchAll(/(?<![\w:-])style[ \t\n\r\f]*=[ \t\n\r\f]*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+))/gi)].map(m => decodeInlineEntities(m[1] ?? m[2] ?? m[3] ?? ''))
const tokenRedefsIn = css => [...radiusDefinitions(css), ...spDefinitions(css),
  ...[...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(--sp-[1-5])[ \t\n\r\f]*:[ \t\n\r\f]*(?=[;}]|$)/g)].map(m => ({ token: m[1], value: '' })),
  ...tokenPropertyRegistrations(css).map(token => ({ token, value: 'registered' }))]
const styleBlocks = html => [...html.matchAll(/<style\b[^>]*>([\s\S]*?)(?:<\/style\s*\/?>|$)/gi)].map(m => m[1])

test('#2105 token 前提：kit.css 的 --radius-1 恰定義一次且為 4px、在頂層 :root，全樹其他 CSS 不重定義', () => {
  const kit = read('ui/themes/base/kit.css')
  assert.deepEqual(radiusDefinitions(kit).map(d => d.value), ['4px'], 'kit.css 的 --radius-1 應恰定義一次且為 4px')
  assert.deepEqual(kitRootDefs(kit), RADIUS_TOKENS, 'kit.css 的 --radius-1 要定義在頂層 :root，搬錯選擇器不算')
  assert.notDeepEqual(kitRootDefs('.never{--radius-1:4px}'), RADIUS_TOKENS)
  assert.notDeepEqual(kitRootDefs('@media print{:root{--radius-1:4px}}'), RADIUS_TOKENS)
  assert.notDeepEqual(kitRootDefs(':root{--radius-1:9px}'), RADIUS_TOKENS)
  const spDefs = spDefinitions(kit)
  for (const [tok, value] of Object.entries(SP_TOKENS)) {
    assert.deepEqual(spDefs.filter(d => d.token === tok).map(d => d.value), [value], `${tok} 應在 kit.css 恰定義一次且為 ${value}，間距 token 備援豁免靠這組定義`)
  }
  assert.equal(hasImport(kit), false, 'kit.css 不准 @import 外部樣式覆寫 --radius-1')
  assert.equal(hasImport(read('ui/themes/base/group.css')), false, 'group.css 不准 @import 外部樣式寫死圓角繞過守門')
  assert.equal(hasImport('@import url("data:text/css,.a{border-radius:4px}");'), true)
  assert.equal(hasImport("@import 'evil.css'; .a{border-radius:var(--radius-1)}"), true)
  assert.equal(hasImport('@\\69mport "evil.css";'), true)
  assert.equal(hasImport('/* @import "evil.css"; */ .a{border-radius:var(--radius-1)}'), false)
  assert.equal(hasImport('.a{content:"@import"}'), false)
  const cssFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.toLowerCase().endsWith('.css') && f !== 'themes/base/kit.css')
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 支其他 CSS，守門可能是空的`)
  for (const f of cssFiles) {
    assert.deepEqual(radiusDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --radius-1`)
    assert.deepEqual(spDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --sp-1～--sp-5，間距 token 備援豁免靠這組定義`)
    assert.equal(hasImport(read(`ui/${f}`)), false, `ui/${f} 不准 @import 外部樣式覆寫 --radius-1／--sp-1～--sp-5`)
    assert.deepEqual(tokenRedefsIn(read(`ui/${f}`)), [], `ui/${f} 不應以空值或 @property 註冊重定義 token`)
  }
  assert.deepEqual(radiusDefinitions(':root{--radius-1:9px;--radius-1:10px}').map(d => d.value), ['9px', '10px'])
  assert.deepEqual(radiusDefinitions('/* --radius-1:9px */ .a{border-radius:var(--radius-1)}'), [])
  assert.deepEqual(radiusDefinitions('@property --radius-1{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--radius-1', value: '9px' }])
  assert.deepEqual(radiusDefinitions('/* @property --radius-1{initial-value:9px} */ .a{border-radius:var(--radius-1)}'), [])
  assert.deepEqual(radiusDefinitions('.a{content:";--radius-1:9px"}'), [])
  assert.deepEqual(radiusDefinitions(':root{--radius\\-1:9px}'), [{ token: '--radius-1', value: '9px' }])
  assert.deepEqual(radiusDefinitions('@property --radius\\-1{initial\\-value:9px}'), [{ token: '--radius-1', value: '9px' }])
})

test('#2105 group 圓角：宣告數恰釘（圓角 27 條、間距 85 條）、圓角值恰為實測、等值寫死 4px 歸零、token 恰 3 處，非 px 圓角宣告新增或換值也要更新守門', () => {
  const css = read('ui/themes/base/group.css')
  const found = scanRadius(css)
  assert.equal(found.decls.length, 112, `group.css 圓角／間距宣告應恰為實測 112 條，掃到 ${found.decls.length} 條，新增宣告（非 px 圓角、scroll 間距都算）要在同一張 PR 更新這支守門`)
  assert.equal(found.radius.length, 27, `group.css 圓角宣告應恰為實測 27 條，掃到 ${found.radius.length} 條，新增非 px 圓角宣告（rem／%／關鍵字／calc 縮放）也要在同一張 PR 更新這支守門`)
  assert.equal(found.spacing.length, 85, `group.css 間距宣告應恰為實測 85 條，掃到 ${found.spacing.length} 條，新增 scroll 間距等宣告也要在同一張 PR 更新這支守門`)
  assert.deepEqual(found.radius.map(d => d.value), ['14px 14px 0 0', '14px 14px 0 0', '10px', '10px', 'var(--radius-1)', '6px', 'var(--radius-1)', '3px', '6px', '9px', '50%', '7px', '6px', '6px', '12px', '17px', 'var(--radius-1)', '3px', '3px', '9px', '8px', '5px', '0 0 7px 7px', '8px', '6px', '9px', '6px'], 'group.css 圓角宣告值應恰為實測 27 處，換成 rem／%／關鍵字等非 px 寫法或新增都要在同一張 PR 更新這支守門，新增的 4px 要改 var(--radius-1)')
  assert.deepEqual(found.px.map(d => d.px), ['14px', '14px', '14px', '14px', '10px', '10px', '6px', '3px', '6px', '9px', '7px', '6px', '6px', '12px', '17px', '3px', '3px', '9px', '8px', '5px', '7px', '7px', '8px', '6px', '9px', '6px'], 'group.css 圓角寫死 px 應恰為實測 26 處（遷移前 29 處），換值或新增都要在同一張 PR 更新這支守門')
  assert.deepEqual(found.exact, [], 'border-radius 的 4px 要改 var(--radius-1)')
  assert.equal(found.tokenUses, 3, `圓角 token 用處應恰為遷移後的 3 處（遷移前 0 處），掃到 ${found.tokenUses} 處`)
  assert.ok(found.spacingPx.length <= 57, `間距寫死 px 剩 ${found.spacingPx.length} 處，高於實測的 57 處`)
  assert.deepEqual(radiusVarRefs(css).filter(ref => ref !== '--radius-1'), [], 'group 圓角宣告只准引用 var(--radius-1)，引用其他變數（同為 4px 的 --sp-1／--btn-radius、跨檔自訂變數）都算繞過圓角 token')
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--sp-1)}'), ['--sp-1'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--btn-radius)}'), ['--btn-radius'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--radius\\-1)}'), ['--radius-1'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:xvar(--sp-1)}'), [])
  assert.equal(scanRadius('.a{border-radius:2rem}').radius.length, 1, '非 px 圓角宣告也要被宣告數恰釘抓到')
  assert.deepEqual(scanRadius('.a{border-radius:2rem}').px, [], '非 px 圓角宣告不進寫死 px 清單，靠宣告數與宣告值恰釘擋')
  assert.equal(scanRadius('.a{scroll-margin-top:2rem}').spacing.length, 1, 'scroll 間距宣告也要被宣告數恰釘抓到')
})

test('#2105 圓角掃描規則：大小寫、小數、科學記號與開頭小數正規化，圓角只有真 var(--radius-1) 的備援值不算寫死、間距只有真 var(--sp-1)～var(--sp-5) 的備援值不算寫死，圓角引用 --sp-* 備援照算，其他 var() 備援與 calc() 裡的照算，圓角與間距宣告含 grid-gap／scroll 間距的 px 一併擋，自訂變數間接寫死追定義、假 var 不豁免', () => {
  assert.deepEqual(scanRadius('.a{border-radius:4px;border-top-left-radius:3px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{BORDER-RADIUS:4PX;border-bottom-right-radius:4.0px;-moz-border-radius:04px}').exact.map(d => d.px), ['4PX', '4.0px', '04px'])
  assert.deepEqual(scanRadius('.a{border-radius:4e0px .4e1px}').exact.map(d => d.px), ['4e0px', '.4e1px'])
  assert.deepEqual(scanRadius('.a{border-radius:400e-2px;border-top-left-radius:0.04e2px;border-bottom-left-radius:4E+0PX}').exact.map(d => d.px), ['400e-2px', '0.04e2px', '4E+0PX'])
  assert.deepEqual(scanRadius('.a{border-radius:4.5px;border-top-right-radius:3.9PX}').exact, [])
  assert.deepEqual(scanRadius('.a{-webkit-border-radius:4px;-webkit-border-top-left-radius:4PX;border-start-start-radius:4px}').exact.map(d => d.px), ['4px', '4PX', '4px'])
  assert.deepEqual(scanRadius('.a{border-radius:var(--radius-1,4px);padding:4px;width:4px}').exact, [])
  assert.deepEqual(scanRadius('.a{border-radius:VAR( --radius-1 , 4px )}').exact, [])
  assert.equal(scanRadius('.a{border-radius:VAR( --radius-1 , 4px )}').tokenUses, 1)
  assert.deepEqual(scanRadius('.a{border-radius:calc(4px + 1px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:calc(var(--radius-1) + 1px)}').exact, [])
  assert.deepEqual(scanRadius('/* .a{border-radius:4px} */ .b{border-radius:3px}').exact, [])
  assert.deepEqual(scanRadius('.a{content:";border-radius:4px"}').exact, [])
  assert.deepEqual(scanRadius('.a{border-radius:var(--sp-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:var(--undefined,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:var(--RADIUS-1,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:var(--radius-10,4px)}').exact.map(d => d.px), ['4px'])
  assert.equal(scanRadius('.a{border-radius:var(--radius-10)}').tokenUses, 0)
  assert.deepEqual(scanRadius('.a{--custom:4px;border-radius:var(--custom)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{--a:var(--b);--b:4px;border-radius:var(--a)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{--custom:var(--radius-1,4px);border-radius:var(--custom)}').exact, [])
  assert.deepEqual(scanRadius('.a{--a:var(--b);--b:var(--a);border-radius:var(--a)}').exact, [])
  assert.deepEqual(scanRadius('@property --custom{syntax:"<length>";inherits:false;initial-value:4px} .a{border-radius:var(--custom)}').exact.map(d => d.px), ['4px'])
  assert.equal(scanRadius('.a{border-radius:xvar(--radius-1)}').tokenUses, 0)
  assert.deepEqual(scanRadius('.a{border-radius:xvar(--radius-1,4px);border-top-left-radius:.var(--radius-1,4px);border-top-right-radius:évar(--radius-1,4px)}').exact.map(d => d.px), ['4px', '4px', '4px'])
  assert.equal(scanRadius('.a{border-radius:var(--radius-1\u00a0,4px)}').tokenUses, 0)
  assert.deepEqual(scanRadius('.a{border-radius:var(--radius-1\u00a0,4px)}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{scroll-margin-top:8px;scroll-padding-bottom:12PX;SCROLL-PADDING:4px;grid-gap:16px}').spacingPx.map(d => d.px), ['8px', '12PX', '4px', '16px'])
  assert.deepEqual(scanRadius('.a{padding:var(--sp-2,8px);margin:var(--x,12px);gap:calc(8px)}').spacingPx.map(d => d.px), ['12px', '8px'])
  assert.deepEqual(scanRadius('.a{--pad:12px;scroll-margin:var(--pad)}').spacingPx.map(d => d.px), ['12px'])
  assert.deepEqual(scanRadius('.a{border\\-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{border-radius:v\\61r(--radius-1,4px)}').exact, [])
  assert.equal(scanRadius('.a{border-radius:v\\61r(--radius-1,4px)}').tokenUses, 1)
  assert.deepEqual(scanRadius('.a{border-radius:var(--radius\\-1,4px)}').exact, [])
  assert.equal(scanRadius('.a{border-radius:var(--radius\\-1,4px)}').tokenUses, 1)
  assert.deepEqual(scanRadius('.a{border-radius:4\\70 x}').exact.map(d => d.px), ['4px'])
})

test('#2105 載入 group.css 的頁面都有以 link href 載入定義 token 的 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).toLowerCase().endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => sheetLoaded(`pages/${f}`, read(`ui/pages/${f}`), 'themes/base/group.css')).sort()
  assert.deepEqual(loading, ['chat/chat.html', 'list/list.html'])
  const cssSet = new Set(fs.readdirSync(path.join(root, 'ui'), { recursive: true })
    .map(x => String(x).split(path.sep).join('/')).filter(x => x.toLowerCase().endsWith('.css')))
  for (const f of pages) {
    for (const resolved of stylesheetHrefs(`pages/${f}`, read(`ui/pages/${f}`))) {
      assert.ok(cssSet.has(resolved), `${f} 的 stylesheet 連結解析為 ${resolved}，要指向 ui/ 樹內已掃的 CSS，不准 data:／外部樣式覆寫 token`)
    }
    for (const block of styleBlocks(read(`ui/pages/${f}`))) {
      assert.deepEqual(tokenRedefsIn(block), [], `${f} 的 <style> 不應重定義 --radius-1／--sp-1～--sp-5`)
      assert.equal(hasImport(block), false, `${f} 的 <style> 不准 @import 外部樣式覆寫 token 或載入 group.css 繞過載入清單`)
    }
    for (const inline of inlineStyles(read(`ui/pages/${f}`))) {
      assert.deepEqual(tokenRedefsIn(`.x{${inline}}`), [], `${f} 的 style 屬性不應重定義 --radius-1／--sp-1～--sp-5`)
    }
  }
  for (const f of loading) {
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--radius-1) 卻沒以 link href 載入 kit.css`)
    assert.ok(sheetLive(`pages/${f}`, read(`ui/pages/${f}`), 'themes/base/kit.css'), `${f} 的 kit.css 連結要真生效（rel=stylesheet、未 disabled、media 非 print）`)
  }
})

test('#2105 kit.css 載入判定：註釋裡的假連結、data-href、假檔名與純文字不算載入，真 link 才算', () => {
  assert.equal(loadsKitCss('<!-- themes/base/kit.css -->'), false)
  assert.equal(loadsKitCss('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->'), false)
  assert.equal(loadsKitCss('themes/base/kit.css'), false)
  assert.equal(loadsKitCss('<link data-href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css.evil">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss("<link rel='stylesheet' href='../../themes/base/kit.css'>"), true)
  assert.equal(loadsKitCss("<link href='../../themes/base/kit.css'>"), false)
  assert.equal(loadsKitCss('<LINK REL=stylesheet HREF=../../themes/base/kit.css>'), true)
  assert.equal(loadsKitCss('<link href=../../themes/base/kit.css/>'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css"/>'), true)
  assert.equal(loadsKitCss('<link rel=stylesheet href=../../themes/base/kit.css />'), true)
  const pg = 'pages/chat/chat.html', want = 'themes/base/kit.css'
  assert.equal(sheetLive(pg, '<link rel="stylesheet" href="../../themes/base/kit.css">', want), true)
  assert.equal(sheetLive(pg, '<link rel="stylesheet" href="../../themes/base/kit.css" disabled>', want), false)
  assert.equal(sheetLive(pg, '<link rel="stylesheet" media="print" href="../../themes/base/kit.css">', want), false)
  assert.equal(sheetLive(pg, '<link rel="preload" as="style" href="../../themes/base/kit.css">', want), false)
  assert.equal(sheetLive(pg, '<link rel="alternate stylesheet" href="../../themes/base/kit.css">', want), false)
  assert.equal(sheetLive(pg, '<link rel="stylesheet" type="text/plain" href="../../themes/base/kit.css">', want), false)
  assert.equal(sheetLive(pg, '<template><link rel="stylesheet" href="../../themes/base/kit.css"></template>', want), false)
  assert.equal(sheetLive(pg, '<noscript><link rel="stylesheet" href="../../themes/base/kit.css"></noscript>', want), false)
  assert.equal(sheetLive(pg, '<script>const s = "<link rel=stylesheet href=../../themes/base/kit.css>"</script>', want), false)
  assert.equal(sheetLive(pg, '<link rel="stylesheet" href="evil.css" href="../../themes/base/kit.css">', want), false)
  assert.equal(sheetLive(pg, '<link rel="stylesheet" data-href="../../themes/base/kit.css">', want), false)
  assert.equal(sheetLive(pg, '<textarea><link rel="stylesheet" href="../../themes/base/kit.css"></textarea>', want), false)
  assert.equal(sheetLive(pg, '<title><link rel="stylesheet" href="../../themes/base/kit.css"></title>', want), false)
  assert.equal(sheetLive(pg, '<xmp><link rel="stylesheet" href="../../themes/base/kit.css"></xmp>', want), false)
  assert.equal(sheetLive(pg, '<div data-x=\'<link rel="stylesheet" href="../../themes/base/kit.css">\'></div>', want), false)
  assert.equal(sheetLive(pg, '<iframe srcdoc=\'<link rel="stylesheet" href="../../themes/base/kit.css">\'></iframe>', want), false)
  assert.equal(sheetLive(pg, '<base href="https://evil.example/"><link rel="stylesheet" href="../../themes/base/kit.css">', want), false)
  assert.equal(sheetLive(pg, '<link rel="stylesheet" integrity="sha384-bogus" href="../../themes/base/kit.css">', want), false)
  assert.equal(sheetLoaded(pg, '<link rel="stylesheet" href="../../themes//base/group.css">', 'themes/base/group.css'), true)
  assert.equal(sheetLoaded(pg, '<link rel="stylesheet" href="../../themes/./base/group.css">', 'themes/base/group.css'), true)
  assert.deepEqual(styleBlocks('<style>:root{--radius-1:9px}</style>').map(b => radiusDefinitions(b).map(d => d.value)), [['9px']])
  assert.equal(sheetLoaded(pg, '<link rel="stylesheet" href="../../themes/base/group%2ecss">', 'themes/base/group.css'), true)
  assert.equal(sheetLive(pg, '<link rel="stylesheet" href="../../themes/base/kit%2ecss">', want), true)
  for (const html of ['<div style="--radius\\-1:9px">', '<div style="--radius-1/**/ :9px">', '<div style="--radius-1&#58;9px">', '<div style="--radius&#45;1:9px">', "<div style='--sp-2:9px'>"]) {
    assert.notDeepEqual(inlineStyles(html).flatMap(inline => tokenRedefsIn(`.x{${inline}}`)), [], 'inline style 重定義 token 要被抓到：' + html)
  }
  assert.deepEqual(inlineStyles('<div :style="{ \'--h\': 205 }">'), [])
  assert.notDeepEqual(inlineStyles('<html style=--radius-1:9px>').flatMap(inline => tokenRedefsIn(`.x{${inline}}`)), [])
  assert.deepEqual(styleBlocks('<style>:root{--radius-1:9px}').flatMap(b => tokenRedefsIn(b).map(d => d.value)), ['9px'])
  assert.deepEqual(styleBlocks('<style>:root{--radius-1:9px}</style/>').flatMap(b => tokenRedefsIn(b).map(d => d.value)), ['9px'])
  for (const href of ['../../themes/base/group&#46;css', '../../themes/base/group&period;css', ' ../../themes/base/group.css ', '../../themes/base/group.css&#9;']) {
    assert.equal(sheetLoaded(pg, `<link rel="stylesheet" href="${href}">`, 'themes/base/group.css'), true, href)
  }
  assert.equal(sheetLive(pg, '<plaintext><link rel="stylesheet" href="../../themes/base/kit.css">', want), false)
  assert.equal(sheetLive(pg, '<svg><link rel="stylesheet" href="../../themes/base/kit.css"></svg>', want), false)
  assert.equal(sheetLive(pg, '<? <link rel="stylesheet" href="../../themes/base/kit.css"> >', want), false)
  assert.deepEqual(scanRadius('.a{-moz-outline-radius:4px}').exact.map(d => d.px), ['4px'])
  assert.deepEqual(scanRadius('.a{-moz-outline-radius-topleft:4px;-moz-border-radius-bottomright:4px}').exact.map(d => d.px), ['4px', '4px'])
  assert.deepEqual(radiusDefinitions(':root{--radius-1:4px;--radius-1:;}').map(d => d.value), ['4px', ''])
  assert.deepEqual(radiusDefinitions('.a{--radius-1:}').map(d => d.value), [''])
  assert.deepEqual(radiusDefinitions('@property --radius-1{syntax:"*";inherits:false}'), [{ token: '--radius-1', value: '' }])
  assert.deepEqual(radiusDefinitions('@PROPERTY --radius-1{syntax:"*";inherits:false}'), [{ token: '--radius-1', value: '' }])
  assert.deepEqual(radiusDefinitions('@property --RADIUS-1{syntax:"<length>";inherits:false;initial-value:9px}'), [])
  assert.notDeepEqual(tokenRedefsIn('.a{--sp-1:;}'), [])
  assert.notDeepEqual(tokenRedefsIn('@property --sp-1{syntax:"*";inherits:false}'), [])
  assert.notDeepEqual(inlineStyles('<div style="--radius-1:;">').flatMap(inline => tokenRedefsIn(`.x{${inline}}`)), [])
  assert.equal(sheetLoaded(pg, '<svg><foreignObject><link rel="stylesheet" href="../../themes/base/group.css"></foreignObject></svg>', 'themes/base/group.css'), true)
  assert.equal(sheetLoaded(pg, '<math><annotation-xml encoding="text/html"><link rel="stylesheet" href="../../themes/base/group.css"></annotation-xml></math>', 'themes/base/group.css'), true)
  assert.equal(sheetLoaded(pg, '<svg><desc><link rel="stylesheet" href="../../themes/base/group.css"></desc></svg>', 'themes/base/group.css'), true)
  assert.equal(sheetLoaded(pg, '<svg><link rel="stylesheet" href="../../themes/base/group.css"></svg>', 'themes/base/group.css'), false)
  assert.equal(sheetLive(pg, '<svg><foreignObject><link rel="stylesheet" href="../../themes/base/kit.css"></foreignObject></svg>', want), true)
  assert.equal(sheetLoaded(pg, '<link rel="styleshee&#116;" href="../../themes/base/group&#X2E;css">', 'themes/base/group.css'), true)
  assert.deepEqual(stylesheetHrefs(pg, '<link rel="styleshee&#116;" href="https://evil.example/x.css">'), ['\0https://evil.example/x.css'], '外部 stylesheet 連結解析後帶外部標記，不在 ui/ 樹內已掃 CSS 清單')
  assert.deepEqual(stylesheetHrefs(pg, '<link rel="stylesheet" href="data:text/css,.a{}">'), ['\0data:text/css,.a{}'])
  for (const sneaky of ['<!--><link rel=stylesheet href=https://evil.example/x.css>', '<!---><link rel=stylesheet href=https://evil.example/x.css>', '<svg><title><link rel=stylesheet href=https://evil.example/x.css></title></svg>', '<svg><plaintext></plaintext><foreignObject><link rel=stylesheet href=https://evil.example/x.css></foreignObject></svg>', '<!-- <link rel=stylesheet href=https://evil.example/x.css> -->']) assert.deepEqual(stylesheetHrefs(pg, sneaky), ['\0https://evil.example/x.css'], '外部 stylesheet 檢查 fail-closed 掃原始文字，abrupt comment／foreign title／plaintext 後的真連結與註釋裡的假連結都照抓：' + sneaky)
  for (const sneaky of ['<link rel=icon href=favicon.ico><base href="https://evil.example/"><link rel=stylesheet href="../../themes/base/group.css">', '<!-- <link> --><base href="https://evil.example/"><link rel=stylesheet href="../../themes/base/group.css">', '<div title="<link>"></div><base href="https://evil.example/"><link rel=stylesheet href="../../themes/base/group.css">', '<!-- <base href="../../"> --><base href="https://evil.example/"><link rel=stylesheet href="../../themes/base/group.css">', '<base data-href="../../" href="https://evil.example/"><link rel=stylesheet href="../../themes/base/group.css">', '<link rel=stylesheet href="https://evil.example/x.css> <div title="x">', '<base href="https://evil.example/> <div title="x"><link rel=stylesheet href="../../themes/base/group.css">']) assert.ok(stylesheetHrefs(pg, sneaky).some(x => x.startsWith('\0')), '外部 base／未閉合引號的 stylesheet 要 fail-closed 抓到：' + sneaky)
  assert.equal(sheetLive(pg, '<link rel="stylesheet\u00a0" href="../../themes/base/kit.css">', want), false, 'rel 內 NBSP 不是 HTML 空白，假連結不算啟用（共用 sheetLive）')
  assert.equal(sheetLive(pg, '<link rel="\u00a0stylesheet" href="../../themes/base/kit.css">', want), false)
  assert.equal(sheetLive(pg, '<select><link rel="stylesheet" href="../../themes/base/kit.css"></select>', want), false, '藏進 select 的假 kit 連結不算載入（共用 sheetLive）')
  assert.equal(sheetLive(pg, '<frameset><link rel="stylesheet" href="../../themes/base/kit.css"></frameset>', want), false, '藏進 frameset 的假 kit 連結不算載入（共用 sheetLive）')
  assert.equal(sheetLive(pg, '<link rel="stylesheet" media="only screen" href="../../themes/base/kit.css">', want), true, 'media=only screen 的真 kit 連結算啟用中（共用 sheetLive）')
  assert.equal(sheetLive(pg, '<link rel="stylesheet" media="print, screen" href="../../themes/base/kit.css">', want), true, 'media 清單含 screen 的真連結算啟用（共用 sheetLive）')
  assert.equal(sheetLive(pg, '<link rel="stylesheet" type="" href="../../themes/base/kit.css">', want), true, 'type 空值的真連結算啟用（共用 sheetLive）')
  assert.notDeepEqual(inlineStyles('<div style="--radius-1&#X3A;9px">').flatMap(inline => tokenRedefsIn(`.x{${inline}}`)), [])
  for (const open of ['<!-->', '<!--->', '<!-- x --!>']) {
    assert.equal(sheetLoaded(pg, open + '<link rel="stylesheet" href="../../themes/base/group.css">', 'themes/base/group.css'), true, open)
  }
  assert.equal(sheetLive(pg, '<script/><link rel="stylesheet" href="../../themes/base/kit.css">', want), false)
  assert.equal(sheetLive(pg, '<style/><link rel="stylesheet" href="../../themes/base/kit.css">', want), false)
  assert.equal(sheetLive(pg, '<template/><link rel="stylesheet" href="../../themes/base/kit.css">', want), false)
  assert.equal(sheetLive(pg, '< link rel="stylesheet" href="../../themes/base/kit.css">', want), false)
  assert.equal(sheetLive(pg, '<link rel="stylesheet" href="../../themes/base/kit&PERIOD;css">', want), false)
})

test('#2105 kit.css 載入判定與圓角掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋／字串／模板字串也不算，RADIUS_TOKENS 凍結不可改值', () => {
  const text = read('test/ui/token-radius-group-2105.test.mjs')
  assert.equal(Object.isFrozen(RADIUS_TOKENS), true, 'RADIUS_TOKENS 要凍結，不准改值繞過 token 前提')
  assert.deepEqual(RADIUS_TOKENS, { '--radius-1': '4px' })
  assert.throws(() => { RADIUS_TOKENS['--radius-1'] = '9px' }, TypeError, '改 RADIUS_TOKENS 的值要丟錯')
  assert.equal(RADIUS_TOKENS['--radius-1'], '4px')
  const exactImports = EXACT_IMPORTS.join('\n')
  assert.deepEqual(importViolations(text), [], 'group 圓角守門要完整匯入共用掃描器與 loadsKitCss 且不准本地遮蔽')
  assert.deepEqual(importViolations(exactImports), [], '正常完整匯入行要通過')
  for (const exact of EXACT_IMPORTS) {
    const others = EXACT_IMPORTS.filter(e => e !== exact).join('\n')
    for (const fake of ['// ' + exact, '/*\n' + exact + '\n*/', 'const s = `\n' + exact + '\n`', 'const s = "' + exact + '"', exact + ' ', exact + ';', ' ' + exact]) {
      assert.notDeepEqual(importViolations(others + '\n' + fake), [], '假匯入不算完整匯入行：' + fake.slice(0, 24))
    }
  }
  assert.deepEqual(importViolations(exactImports + '\nconst s = "const scanRadius = evil"\n/* const scanRadius = evil */\nconst t = `const scanRadius = evil`'), [], '註釋／字串／模板字串裡的文字不算重定義')
  assert.notDeepEqual(importViolations(exactImports + '\nconst s = `${(() => { const scanRadius = evil })()}`'), [], '模板字串插值裡的重定義要被抓到')
  const bypasses = [
    n => 'const ' + n + ' = evil', n => 'const {' + n + '} = evil', n => 'const {x: ' + n + '} = evil', n => 'const [' + n + '] = evil',
    n => 'for (const ' + n + ' of evil) {}', n => 'class ' + n + ' {}', n => 'function ' + n + '() {}', n => 'function f(' + n + ') {}',
    n => 'const g = (' + n + ') => ' + n, n => 'try {} catch (' + n + ') {}', n => 'const x = 1, ' + n + ' = evil',
    n => 'const o = { m(' + n + ') {} }', n => 'import {x as ' + n + "} from './evil.mjs'", n => 'export const ' + n + ' = evil',
  ]
  for (const banned of ['sheetLive', 'linkTags', 'tagAttrs', 'resolveHref', 'decodeEntities']) assert.notDeepEqual(importViolations(exactImports + '\nconst ' + banned + ' = evil'), [], banned + ' 本地遮蔽共用 sheetLive 出口要被抓到')
  for (const name of ['scanRadius', 'loadsKitCss', 'sheetLive']) {
    for (const make of bypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 繞法要被抓到：' + make(name))
    }
  }
})
