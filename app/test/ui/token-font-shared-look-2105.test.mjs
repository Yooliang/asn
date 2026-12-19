import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'
import { FS_ROOT_TOKENS, FS_TOKENS, fsDefinitions, scanFont } from '../helpers/token-font-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { TOKENS as SP_TOKENS, maskCommentsAndStrings, spDefinitions } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')

const SCANNER_IMPORT = "import { FS_ROOT_TOKENS, FS_TOKENS, fsDefinitions, scanFont } from '../helpers/token-font-scan-2105.mjs'"
const KIT_IMPORT = "import { loadsKitCss } from '../helpers/kit-css-load.mjs'"
const GUARD_IMPORT = "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'"
const SPACING_IMPORT = "import { TOKENS as SP_TOKENS, maskCommentsAndStrings, spDefinitions } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'"
const EXACT_IMPORTS = Object.freeze([SCANNER_IMPORT, KIT_IMPORT, GUARD_IMPORT, SPACING_IMPORT])
const BANNED_NAMES = Object.freeze(['FS_TOKENS', 'FS_ROOT_TOKENS', 'scanFont', 'fsDefinitions', 'loadsKitCss', 'boundNames', 'lexJs', 'scan', 'declsOf', 'fontDecls', 'maskCommentsAndStrings', 'customProps', 'hardcodedPx', 'pxByProp', 'varSpans', 'plainPx', 'propertyInitialValues', 'cssTrim', 'SHARED_LOOK_FS', 'SP_TOKENS', 'spDefinitions', 'TOKENS', 'EXACT', 'FS_NAME', 'TOKEN_NAME', 'FS_VAR'])
const importViolations = source => {
  const { masked, tokens } = lexJs(source)
  const maskedLines = masked.split(/\r\n|[\n\r\u2028\u2029]/), sourceLines = source.split(/\r\n|[\n\r\u2028\u2029]/)
  const skeleton = line => line.replace(/'[^']*'/, m => "'" + ' '.repeat(m.length - 2) + "'")
  const exactLines = new Set()
  maskedLines.forEach((line, idx) => { if (EXACT_IMPORTS.some(exact => skeleton(exact) === line && sourceLines[idx] === exact)) exactLines.add(idx) })
  const violations = EXACT_IMPORTS.filter(exact => !maskedLines.some((line, idx) => skeleton(exact) === line && sourceLines[idx] === exact)).map(exact => 'missing exact import: ' + exact)
  const bound = boundNames(tokens.filter(token => !exactLines.has(token.line)))
  for (const ref of BANNED_NAMES) if (bound.has(ref)) violations.push('local redefinition: ' + ref)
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
  return { root: pick(scopes[':root'], /(?:^|;)[ \t\n\r\f]*(--fs-[1-4])[ \t\n\r\f]*:([^;}]+)/g), mBody: pick(scopes['.m-body'], /(?:^|;)[ \t\n\r\f]*(--fs-[1-4])[ \t\n\r\f]*:([^;}]+)/g) }
}
const fontVarRefs = css => scanFont(css).font.flatMap(d => {
  const value = d.value.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc)
  return [...value.matchAll(/(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/g)].map(m => m[1])
})

const spacingVarRefs = css => scanFont(css).spacing.flatMap(d => {
  const value = d.value.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc)
  return [...value.matchAll(/(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/g)].map(m => m[1])
})

const fontValueOk = d => {
  const v = d.value.trim().replace(/\s+/g, ' ')
  if (/^(?:inherit|initial|unset|revert|revert-layer)$/i.test(v)) return true
  return /^[Vv][Aa][Rr]\([ \t]*--fs-[1-4][ \t]*(?:,[ \t]*(?:[0-9]*\.?[0-9]+px|[Vv][Aa][Rr]\([ \t]*--fs-[1-4][ \t]*(?:,[ \t]*[0-9]*\.?[0-9]+px[ \t]*)?\))[ \t]*)?\)$/.test(v)
}
const spacingValueOk = d => {
  const v = d.value.trim().replace(/\s+/g, ' ')
  if (/^(?:0|auto|inherit|initial|unset|revert|revert-layer)$/i.test(v)) return true
  const one = String.raw`(?:0|auto|[Vv][Aa][Rr]\([ \t]*--sp-[1-5][ \t]*(?:,[ \t]*(?:[0-9]*\.?[0-9]+px|[Vv][Aa][Rr]\([ \t]*--sp-[1-5][ \t]*(?:,[ \t]*[0-9]*\.?[0-9]+px[ \t]*)?\))[ \t]*)?\))`
  return new RegExp('^' + one + '(?: ' + one + '){0,3}$').test(v)
}
const NAMED_ENTITIES = { Tab: '\t', NewLine: '\n', sol: '/', bsol: '\\', period: '.', colon: ':', semi: ';', quest: '?', num: '#', percnt: '%', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', equals: '=', plus: '+', comma: ',', hyphen: '-', minus: '-', lowbar: '_', excl: '!', dollar: '$', lpar: '(', rpar: ')', ast: '*', commat: '@', lsqb: '[', rsqb: ']', Hat: '^', grave: '`', lcub: '{', verbar: '|', rcub: '}', nbsp: '\u00a0' }
const decodeEntities = s => s.replace(/&#(?:x([0-9a-fA-F]+)|([0-9]+));?|&([a-zA-Z][a-zA-Z0-9]+);/g, (m, hex, dec, name) => name ? (NAMED_ENTITIES[name] ?? m) : ((n => n > 0 && n <= 0x10FFFF ? String.fromCodePoint(n) : '\uFFFD')(parseInt(hex ?? dec, hex ? 16 : 10))))
const tagAttrs = (html, tag) => [...html.replace(/<!--[\s\S]*?(?:--!?>|$)/g, '').matchAll(new RegExp('<' + tag + '\\b(?:[^>"\']|"[^"]*"|\'[^\']*\')*>', 'gi'))].map(m => {
  const attrs = {}
  for (const a of m[0].matchAll(/([a-zA-Z-]+)(?:[ \t\n\r\f]*=[ \t\n\r\f]*(?:"([^"]*)"|'([^']*)'|([^ \t\n\r\f>]+)))?/g)) if (!(a[1].toLowerCase() in attrs)) attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? ''
  return attrs
})
const cleanHref = href => decodeEntities(href ?? '').replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '').replace(/\\/g, '/').split(/[?#]/)[0].replace(/%2e/gi, '.')
const resolveHref = (page, href, base) => {
  const clean = cleanHref(href)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean) || clean.startsWith('//')) return clean
  let parts
  if (clean.startsWith('/')) parts = []
  else if (base != null && cleanHref(base)) { const resolvedBase = resolveHref(page, base); parts = resolvedBase ? resolvedBase.split('/') : []; if (!/(?:\/|\/\.)$/.test(cleanHref(base)) && parts.length) parts.pop() }
  else parts = page.split('/').slice(0, -1)
  for (const seg of clean.split('/')) { if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg) }
  return parts.join('/')
}
const mediaApplies = media => media === undefined || decodeEntities(media).split(',').some(raw => {
  let q = raw.trim().toLowerCase().replace(/^only\s+/, ''); const negated = q.startsWith('not '); if (negated) q = q.slice(4).trim()
  const type = /^[a-z-]+/.exec(q)?.[0], applies = !type || type === 'screen' || type === 'all'
  return negated ? (type ? !applies : true) : applies
})
const styleImports = html => [...html.replace(/<!--[\s\S]*?(?:--!?>|$)/g, '').matchAll(/<style\b([^>]*)>([\s\S]*?)(?:<\/style\s*>|$)/gi)].flatMap(m => {
  const styleMedia = /media[ \t\n\r\f]*=[ \t\n\r\f]*(?:"([^"]*)"|'([^']*)')/i.exec(m[1])
  if (styleMedia && !mediaApplies(styleMedia[1] ?? styleMedia[2])) return []
  const css = m[2].replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '')
  return [...css.matchAll(/(?:^|[;}])\s*@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)|"([^"]*)"|'([^']*)')\s*([^;]*)/gi)].map(i => ({
    href: (i[1] ?? i[2] ?? i[3] ?? i[4] ?? i[5] ?? '').trim().replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc),
    media: (i[6] ?? '').replace(/supports\([^)]*\)/gi, '').replace(/\blayer\b(?:\s+[a-z-]+)?/gi, '').trim() || undefined,
  }))
})
const activeStylesheet = (page, html, wantPath) => {
  const base = tagAttrs(html, 'base').find(a => 'href' in a)?.href, rel = a => decodeEntities(a.rel ?? '')
  return tagAttrs(html, 'link').some(a => resolveHref(page, a.href ?? '', base) === wantPath && /(?:^|\s)stylesheet(?:\s|$)/i.test(rel(a)) && !/(?:^|\s)alternate(?:\s|$)/i.test(rel(a)) && !('disabled' in a) && mediaApplies(a.media)) || styleImports(html).some(i => resolveHref(page, i.href, base) === wantPath && mediaApplies(i.media))
}

test('#2105 token 前提：kit.css 的字級變數恰定義兩組（:root 與 .m-body）、值與畫面規範第五節一致，全樹其他 CSS 不重定義', () => {
  const defs = fsDefinitions(read('ui/themes/base/kit.css'))
  for (const tok of Object.keys(FS_TOKENS)) {
    assert.deepEqual(defs.filter(d => d.token === tok).map(d => d.value), [FS_ROOT_TOKENS[tok], FS_TOKENS[tok]], `${tok} 應在 kit.css 恰定義兩次（:root ${FS_ROOT_TOKENS[tok]}、.m-body ${FS_TOKENS[tok]}）`)
  }
  assert.deepEqual((({ root, mBody }) => ({ root, mBody }))(kitScopeDefs(read('ui/themes/base/kit.css'))), { root: FS_ROOT_TOKENS, mBody: FS_TOKENS }, 'kit.css 字級變數要在頂層 :root 與 .m-body 各定義一組，搬錯選擇器或作用域對調不算')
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
  for (const [tok, value] of Object.entries(SP_TOKENS)) {
    assert.deepEqual(spDefs.filter(d => d.token === tok).map(d => d.value), [value], `${tok} 應在 kit.css 恰定義一次且為 ${value}`)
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
})

test('#2105 shared-look 字級：字級與間距宣告恰為 0 條、寫死 px 與 token 用處恰為 0，新增宣告要先改這支守門並照字級／間距尺度寫', () => {
  const css = read('ui/themes/base/shared-look.css')
  const found = scanFont(css)
  assert.equal(found.decls.length, 0, `shared-look.css 字級／間距宣告應恰為 0 條，掃到 ${found.decls.length} 條：${JSON.stringify(found.decls)}`)
  assert.equal(found.font.length, 0, `shared-look.css font-size／font 宣告應恰為 0 條，掃到 ${found.font.length} 條`)
  assert.equal(found.spacing.length, 0, `shared-look.css 間距宣告應恰為 0 條，掃到 ${found.spacing.length} 條`)
  assert.deepEqual(found.px, [], 'font-size／font 裡寫死 px 要歸零，新增的要改 var(--fs-1)～var(--fs-4)（畫面規範第五節）')
  assert.deepEqual(found.exact, [], '等於字級 token 值的寫死 px 要歸零')
  assert.equal(found.tokenUses, 0, `字級 token 用處應恰為 0，掃到 ${found.tokenUses} 處`)
  assert.deepEqual(found.spacingPx, [], '間距宣告（padding／margin／gap／grid-gap／scroll 間距等）裡寫死 px 要歸零，新增的要改 var(--sp-1)～var(--sp-5)')
  assert.deepEqual(fontVarRefs(css).filter(ref => !/^--fs-[1-4]$/.test(ref)), [], 'shared-look 字級宣告只准引用 var(--fs-1)～var(--fs-4)，引用其他變數（跨檔定義的自訂變數、尺度外 --fs-5、間距 --sp-*）都算繞過字級尺度')
  assert.deepEqual(fontVarRefs('.a{font-size:var(--brand-size)}'), ['--brand-size'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--fs-5)}'), ['--fs-5'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--sp-5,99px)}'), ['--sp-5'])
  assert.deepEqual(fontVarRefs('.a{--x:var(--sp-5);font-size:var(--x)}'), ['--x'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--fs\\-3)}'), ['--fs-3'])
  assert.deepEqual(fontVarRefs('.a{font-size:xvar(--brand-size)}'), [])
  assert.deepEqual(spacingVarRefs(css).filter(ref => !/^--sp-[1-5]$/.test(ref)), [], 'shared-look 間距宣告只准引用 var(--sp-1)～var(--sp-5)，引用其他變數（跨檔定義的自訂變數、尺度外 --sp-6、字級 --fs-*）都算繞過間距尺度')
  assert.deepEqual(spacingVarRefs('.a{margin:var(--pad)}'), ['--pad'])
  assert.deepEqual(spacingVarRefs('.a{scroll-padding-top:var(--sp-6)}'), ['--sp-6'])
  assert.deepEqual(spacingVarRefs('.a{padding:var(--fs-3)}'), ['--fs-3'])
  assert.deepEqual(spacingVarRefs('.a{margin:var(--sp\\-2)}'), ['--sp-2'])
  assert.deepEqual(spacingVarRefs('.a{margin:xvar(--pad)}'), [])
  assert.deepEqual(found.font.filter(d => !fontValueOk(d)), [], 'shared-look 字級宣告形狀只准 var(--fs-1)～var(--fs-4)（備援只准 px 或同白名單 var）或 inherit 等關鍵字，calc 放大與 rem／%／pt 等尺度外單位都算寫死')
  for (const bad of ['calc(var(--fs-3)*2)', '2rem', '150%', '12pt', 'large', 'attr(data-size)', 'var(--fs-3,calc(99px))', 'min(var(--fs-3),99px)', '16px', 'var(--fs-5)', 'var(--brand-size)', '1em', '2vw']) {
    assert.equal(fontValueOk({ prop: 'font-size', value: bad }), false, bad + ' 不在字級尺度內')
  }
  for (const good of ['var(--fs-1)', 'var(--fs-2,12px)', 'var(--fs-3,var(--fs-2,12px))', 'inherit']) assert.equal(fontValueOk({ prop: 'font-size', value: good }), true, good)
  assert.deepEqual(found.spacing.filter(d => !spacingValueOk(d)), [], 'shared-look 間距宣告形狀只准 var(--sp-1)～var(--sp-5)（備援只准 px 或同白名單 var）、0、auto 或 inherit 等關鍵字，calc 放大與 rem／%／pt 等尺度外單位都算寫死')
  for (const bad of ['calc(var(--sp-2)*2)', '1rem', '5%', '12pt', '8px', 'var(--sp-6)', 'var(--pad)', 'var(--sp-2,calc(99px))', 'min(var(--sp-2),99px)', '1em', '2vw', 'var(--sp-2) 8px']) {
    assert.equal(spacingValueOk({ prop: 'margin', value: bad }), false, bad + ' 不在間距尺度內')
  }
  for (const good of ['var(--sp-2)', 'var(--sp-2,8px)', 'var(--sp-2) var(--sp-3)', '0', 'auto', 'inherit']) assert.equal(spacingValueOk({ prop: 'margin', value: good }), true, good)
})

test('#2105 字級掃描規則：大小寫、小數、科學記號與開頭小數正規化，只有真 var(--fs-1)～var(--fs-4)／var(--sp-1)～var(--sp-5) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，font 簡寫與間距宣告含 grid-gap／scroll 間距的 px 一併擋，自訂變數間接寫死追定義、假 var 不豁免', () => {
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
})

test('#2105 載入 shared-look 的頁面都有以 link href 載入定義 token 的 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => activeStylesheet(`pages/${f}`, read(`ui/pages/${f}`), 'themes/base/shared-look.css')).sort()
  assert.deepEqual(loading, ['askpass/askpass.html', 'chat/chat.html', 'list/list.html', 'login/login.html', 'onboard/onboard.html', 'panel/panel.html', 'setup-progress/setup-progress.html', 'toast/toast.html'], '載入 shared-look.css 的頁面清單變了，新增頁面要確認有載入 kit.css 並更新這支守門')
  for (const f of loading) {
    assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 用了 var(--fs-…) 卻沒以 link href 載入 kit.css`)
    assert.ok(activeStylesheet(`pages/${f}`, read(`ui/pages/${f}`), 'themes/base/kit.css'), `${f} 的 kit.css 連結要是啟用中的 stylesheet（rel 含 stylesheet 且非 alternate、無 disabled、media 在 screen 適用（缺省、all／screen 含條件式、非 print 排除）、href 經實體解碼／反斜線／%2e／尾端空白正規化與 base／@import 解析後恰為 themes/base/kit.css）`)
  }
  assert.equal(activeStylesheet('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base/./shared-look.css">', 'themes/base/shared-look.css'), true)
  assert.equal(activeStylesheet('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base&#47;shared-look.css">', 'themes/base/shared-look.css'), true)
  assert.equal(activeStylesheet('pages/list/list.html', '<!-- <link rel="stylesheet" href="../../themes/base/shared-look.css"> -->', 'themes/base/shared-look.css'), false)
  assert.equal(activeStylesheet('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base/shared-look.css.evil">', 'themes/base/shared-look.css'), false)
  for (const fake of ['<link rel="stylesheet" media="not all" href="../../themes/base/kit.css">', '<link rel="alternate stylesheet" href="../../themes/base/kit.css">', '<link rel="preload" href="../../themes/base/kit.css">', '<link rel="stylesheet" disabled href="../../themes/base/kit.css">', '<link rel="stylesheet" href="../../evil/themes/base/kit.css">', '<link rel="stylesheet" media="print" href="../../themes/base/shared-look.css">', '<style>@import "../../themes/base/shared-look.css" print;</style>', '<base href="../../evil/"><link rel="stylesheet" href="shared-look.css">', '<link rel="stylesheet" media="not screen" href="../../themes/base/shared-look.css">', '<style media="print">@import "../../themes/base/shared-look.css";</style>', '<!-- <style>@import "../../themes/base/shared-look.css";</style> -->']) {
    assert.equal(activeStylesheet('pages/list/list.html', fake, fake.includes('shared-look') ? 'themes/base/shared-look.css' : 'themes/base/kit.css'), false, fake)
  }
  for (const sneaky of ['<link rel="stylesheet" href="..&#047;..&#047;themes&#047;base&#047;shared-look.css">', '<link rel="stylesheet" href="..\\..\\themes\\base\\shared-look.css">', '<base href="../../themes/base/"><link rel="stylesheet" href="shared-look.css">', '<style>@import "../../themes/base/shared-look.css";</style>', '<style>@import url(../../themes/base/shared-look.css) screen;</style>', '<link rel="stylesheet" media="screen and (max-width:9999px)" href="../../themes/base/shared-look.css">', '<link rel="stylesheet" href="%2e%2e/%2E%2e/themes/base/shared-look.css">', '<link rel="stylesheet" href="../../themes/base/shared-look.css&#9;">', '<link rel="stylesheet" href=" ../../themes/base/shared-look.css&Tab;">', '<link rel="stylesheet" href="..&#x0002f;..&sol;themes/base/shared-look.css">', '<base href="../../themes/base/"><style>@import "shared-look.css";</style>', '<link rel="stylesheet" media="(max-width:9999px)" href="../../themes/base/shared-look.css">', '<link rel="stylesheet" media="print, screen" href="../../themes/base/shared-look.css">']) {
    assert.equal(activeStylesheet('pages/list/list.html', sneaky, 'themes/base/shared-look.css'), true, sneaky)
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
  assert.equal(loadsKitCss('<LINK REL=stylesheet HREF=../../themes/base/kit.css>'), true)
  assert.equal(loadsKitCss('<link rel=stylesheet href=../../themes/base/kit.css/>'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css"/>'), true)
  assert.equal(loadsKitCss('<link rel=stylesheet href=../../themes/base/kit.css />'), true)
})

test('#2105 kit.css 載入判定與字級掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋／字串／模板字串也不算，FS_TOKENS／FS_ROOT_TOKENS 凍結不可改值', () => {
  const text = read('test/ui/token-font-shared-look-2105.test.mjs')
  assert.doesNotMatch(text, /\.includes\(\s*['"]themes\/base\/kit\.css['"]\s*\)/, 'shared-look 守門不准用字串包含判定 kit.css 載入')
  assert.equal(Object.isFrozen(FS_TOKENS), true, 'FS_TOKENS 要凍結，不准改值繞過 token 前提')
  assert.equal(Object.isFrozen(FS_ROOT_TOKENS), true, 'FS_ROOT_TOKENS 要凍結，不准改值繞過 token 前提')
  assert.deepEqual(FS_TOKENS, { '--fs-1': '12px', '--fs-2': '14px', '--fs-3': '16px', '--fs-4': '18px' })
  assert.deepEqual(FS_ROOT_TOKENS, { '--fs-1': '11px', '--fs-2': '12px', '--fs-3': '14px', '--fs-4': '16px' })
  assert.throws(() => { FS_TOKENS['--fs-3'] = '9px' }, TypeError, '改 FS_TOKENS 的值要丟錯')
  assert.equal(FS_TOKENS['--fs-3'], '16px')
  const exactImports = SCANNER_IMPORT + '\n' + KIT_IMPORT + '\n' + GUARD_IMPORT + '\n' + SPACING_IMPORT
  assert.deepEqual(importViolations(text), [], 'shared-look 守門要完整匯入共用掃描器與 loadsKitCss 且不准本地遮蔽')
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
  for (const ref of ['scanFont', 'loadsKitCss']) {
    for (const make of bypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(ref)), [], ref + ' 繞法要被抓到：' + make(ref))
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
  for (const ref of ['scanFont', 'loadsKitCss']) {
    for (const make of [...regexBypasses, ...computedBypasses, ...usingBypasses]) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(ref)), [], ref + ' 繞法要被抓到：' + make(ref))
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
  for (const ref of ['scanFont', 'loadsKitCss']) {
    for (const make of moreBypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(ref)), [], ref + ' 繞法要被抓到：' + make(ref))
    }
    for (const kw of ['if', 'while', 'for', 'switch', 'with', 'catch', 'return', 'function', 'class', 'const', 'import', 'using', 'static', 'get', 'set', 'async', 'constructor']) {
      assert.notDeepEqual(importViolations(exactImports + '\nconst o = { ' + kw + '(' + ref + ') {} }'), [], kw + ' 方法參數遮蔽要被抓到')
      assert.notDeepEqual(importViolations(exactImports + '\nclass C { ' + kw + '(' + ref + ') {} }'), [], kw + ' 類別方法參數遮蔽要被抓到')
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
  for (const ref of ['scanFont', 'loadsKitCss']) {
    for (const make of asiBypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(ref)), [], ref + ' 繞法要被抓到：' + make(ref))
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
    for (const ref of ['scanFont', 'loadsKitCss']) for (const make of ltBypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(ref)), [], ref + ' 換行字元繞法要被抓到：' + JSON.stringify(make(ref)))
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
  for (const ref of ['scanFont', 'loadsKitCss']) for (const value of ['{}', 'function() {}', 'class {}', '() => {}']) for (const sep of ['\n', ' ', '\r', '\u2028']) for (const cont of ["['m'](", '*m(', '`t`(']) {
    const code = 'class C { x = ' + value + sep + cont + ref + ') }'
    assert.deepEqual(importViolations(exactImports + '\n' + code), [], '欄位值延續呼叫不誤殺：' + JSON.stringify(code))
  }
})
