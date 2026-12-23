import { cssUnescape, stripCodeComments } from './js-import-guard-2105.mjs'
import { sheetLive } from './sheet-live-2105.mjs'
import { decodePct } from './const-fold-2105.mjs'
import { cssTrim, customProps, hardcodedPx, maskCommentsAndStrings, propertyInitialValues, pxByProp } from './token-spacing-relogin-drawer-scan-2105.mjs'

export const RADIUS_TOKENS = Object.freeze({ '--radius-1': '4px' })
const EXACT = new Set(Object.values(RADIUS_TOKENS).map(v => parseFloat(v)))
const RADIUS_NAME = /^--radius-1$/
const SP_NAME = /^--sp-[1-5]$/
const RADIUS_VAR = String.raw`(?<![^ \t\n\r\f(:,*)/+-])[Vv][Aa][Rr]\([ \t\n\r\f]*--radius-1[ \t\n\r\f]*(?:,|\))`

function radiusDecls(css) {
  return [...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*((?:-(?:[a-z0-9_\u0080-\uFFFF]+-)+)?(?:border|outline)(?:-[a-z0-9_\u0080-\uFFFF]+)*-radius(?:-[a-z0-9_\u0080-\uFFFF]+)*|(?:-(?:[a-z0-9_\u0080-\uFFFF]+-)+)?(?:clip-path|shape-outside)(?:-[a-z0-9_\u0080-\uFFFF]+)*|(?:-(?:[a-z0-9_\u0080-\uFFFF]+-)+)?(?:scroll-)?(?:padding|margin)(?:-[a-z0-9_\u0080-\uFFFF]+)*|(?:-(?:[a-z0-9_\u0080-\uFFFF]+-)+)?(?:grid-)?(?:row-|column-)?gap(?:-[a-z0-9_\u0080-\uFFFF]+)*|(?:-(?:[a-z0-9_\u0080-\uFFFF]+-)+)?(?:border(?:-(?:vertical|horizontal))?-spacing|shape-margin)(?:-[a-z0-9_\u0080-\uFFFF]+)*)[ \t\n\r\f]*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: cssTrim(m[2]) }))
}

export function radiusDefinitions(css) {
  const initials = propertyInitialValues(css)
    .filter(({ name: propName }) => RADIUS_NAME.test(propName))
  const registrations = [...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*@[Pp][Rr][Oo][Pp][Ee][Rr][Tt][Yy][ \t\n\r\f]*(--radius-1)(?![\w\u0080-\uFFFF-])/g)]
    .map(m => {
      const at = initials.findIndex(({ name: propName }) => propName === m[1])
      return { token: m[1], value: at >= 0 ? initials.splice(at, 1)[0].value ?? '' : '' }
    })
  return [
    ...[...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(--radius-1)[ \t\n\r\f]*:([^;}]*)/g)]
      .map(m => ({ token: m[1], value: cssTrim(m[2]) })),
    ...registrations,
    ...initials.map(({ name: propName, value }) => ({ token: propName, value: value ?? '' })),
  ]
}

export function tokenPropertyRegistrations(css) {
  return [...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*@property[ \t\n\r\f]*(--(?:radius-1|sp-[1-5]))(?![\w\u0080-\uFFFF-])/gi)]
    .map(m => m[1])
}

export function scanRadius(css) {
  const decls = radiusDecls(css)
  const radius = decls.filter(d => d.prop.includes('radius') || d.prop.includes('clip-path') || d.prop.includes('shape-outside'))
  const spacing = decls.filter(d => !radius.includes(d))
  const defs = customProps(css)
  const radiusPxSets = pxByProp(defs, RADIUS_NAME)
  const spacingPxSets = pxByProp(defs, SP_NAME)
  const px = radius.flatMap(d => hardcodedPx(d.value, radiusPxSets, null, RADIUS_NAME).map(v => ({ ...d, ...v })))
  const spacingPx = spacing.flatMap(d => hardcodedPx(d.value, spacingPxSets, null, SP_NAME).map(v => ({ ...d, ...v })))
  return {
    decls,
    radius,
    spacing,
    px,
    spacingPx,
    exact: px.filter(d => EXACT.has(Math.abs(parseFloat(d.px)))),
    tokenUses: radius.reduce((n, d) => n + (d.value.match(new RegExp(RADIUS_VAR, 'g')) ?? []).length, 0),
  }
}

export const radiusVarRefs = css => scanRadius(css).radius.flatMap(d => [...cssUnescape(d.value).matchAll(/(?<![^ \t\n\r\f(:,*)/+-])[Vv][Aa][Rr]\([ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/g)].map(m => m[1]))

export const resolveLoose = (pg, href) => { const clean = href.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '').replace(/\\/g, '/').split(/[?#]/)[0]; if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean) || clean.startsWith('//')) return '\0' + clean; const parts = clean.startsWith('/') ? [] : pg.split('/').slice(0, -1); for (const seg of clean.split('/').flatMap(raw => raw.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\/g, '/').split('/'))) { if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg) } return parts.join('/') }

const LOOSE_ENTITIES = { sol: '/', bsol: '\\', period: '.', colon: ':', percnt: '%', hyphen: '-', Tab: '\t', NewLine: '\n', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
export const decodeLooseEntities = text => text.replace(/&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|(sol|bsol|period|colon|percnt|hyphen|Tab|NewLine|amp|lt|gt|quot|apos);)/g, (_, hex, dec, named) => named ? LOOSE_ENTITIES[named] : String.fromCodePoint(parseInt(hex ?? dec, hex ? 16 : 10)))

const NAMED_ENTITIES_2105 = { colon: ':', Tab: '\t', NewLine: '\n', hyphen: '-', sol: '/', semi: ';', equals: '=', lpar: '(', rpar: ')', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', bsol: '\\', percnt: '%', period: '.', num: '#', quest: '?', AMP: '&', LT: '<', GT: '>', QUOT: '"' }
export const decodeNamedEntities = text => text.replace(/&([A-Za-z]+);/g, (m, name) => Object.hasOwn(NAMED_ENTITIES_2105, name) ? NAMED_ENTITIES_2105[name] : m)

export const kitScopeDefs = css => {
  const bare = maskCommentsAndStrings(css), scopes = {}
  let depth = 0, start = 0, selector = ''
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === '{') { if (depth === 0) { selector = bare.slice(start, i).trim(); start = i + 1 } depth++ }
    else if (bare[i] === '}') { depth--; if (depth === 0) { scopes[selector] = (scopes[selector] ?? '') + bare.slice(start, i); start = i + 1 } } }
  const pick = body => Object.fromEntries([...(body ?? '').replace(/\{[^{}]*\}/g, '').matchAll(/(?:^|;)[ \t\n\r\f]*(--radius-1|--sp-[1-5])[ \t\n\r\f]*:([^;}]+)/g)].map(m => [m[1], m[2].trim()]))
  return { root: pick(scopes[':root']), mBody: pick(scopes['.m-body']) }
}

export const styleImportHrefs = html => { const blocks = []; html.replace(/<plaintext(?=[\s/>])(?:[\s\/]+(?:(?:=[^\s\/>=]*|[^\s\/>=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?|\/(?=>)))*[\s\/]*>[\s\S]*$/i, '').replace(/<!-->|<!--->|<!--[\s\S]*?(?:--!?>|$)/g, '').replace(/<(script|textarea|title|template|noscript|xmp|iframe|noembed|noframes|select|frameset)(?=[\s/>])(?:[\s\/]+(?:(?:=[^\s\/>=]*|[^\s\/>=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?|\/(?=>)))*[\s\/]*>(?:[\s\S]*?<\/\1(?=[\s/>])(?:[\s\/]+(?:(?:=[^\s\/>=]*|[^\s\/>=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?|\/(?=>)))*[\s\/]*>|[\s\S]*$)/gi, '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (m, inner) => /<style(?=[\s/>])/i.test(inner) ? '' : inner).replace(/<style(?=[\s/>])(?:[\s\/]+(?:(?:=[^\s\/>=]*|[^\s\/>=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?|\/(?=>)))*[\s\/]*>([\s\S]*?)(?:<\/style(?=[\s/>])(?:[\s\/]+(?:(?:=[^\s\/>=]*|[^\s\/>=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?|\/(?=>)))*[\s\/]*>|$)|<(?:[!?]|\/(?![a-zA-Z]))[^>]*>?|<\/?[a-zA-Z][^\s\/>]*(?:[\s\/]+(?:(?:=[^\s\/>=]*|[^\s\/>=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?|\/(?=>)))*[\s\/]*>/gi, (m, inner) => { if (inner !== undefined) blocks.push(inner); return '' }); return blocks.flatMap(block => [...cssUnescape(block.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '').replace(/<!--|-->/g, '')).matchAll(/(?:^|[;}])[\s\x00-\x1f]*@import[\s\x00-\x1f]*(?:url\([\s\x00-\x1f]*(?:"([^"]*)"|'([^']*)'|([^)]*?))[\s\x00-\x1f]*\)|"([^"]*)"|'([^']*)')/gi)].map(i => (i[1] ?? i[2] ?? i[3] ?? i[4] ?? i[5] ?? '').trim())) }

export const hasImport = css => /@[\x00-\x1f]*import(?![\w-])/i.test(cssUnescape(maskCommentsAndStrings(css)))

export const topLevelOnly = css => { let out = '', depth = 0, atRule = false; for (let i = 0; i < css.length; i++) { const ch = css[i]; if (depth === 0 && ch === '@') atRule = true; if (ch === '{') { if (!atRule) out += ch; depth++ } else if (ch === '}') { depth--; if (depth === 0) { if (!atRule) out += ch; atRule = false } else if (!atRule) out += ch } else if (!atRule) out += ch } return out }

export const sheetLoaded = (pg, html, want) => sheetLive(pg, decodePct(html).replace(/\smedia\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, ''), want) || styleImportHrefs(html).some(href => resolveLoose(pg, href) === want)

export const makeSheetLoadedLoose = stripRaw => (pg, html, want) => { const bare = stripRaw(html).replace(/<(svg|math)(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>(?:[\s\S]*?<\/\1(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>|[\s\S]*$)/gi, ''); const baseTag = [...bare.matchAll(/<base(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/gi)].map(m => m[0]).find(tag => /\bhref\s*=/i.test(tag)) ?? ''; const baseHref = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(baseTag); const base = baseHref ? decodeHrefLoose(baseHref[1] ?? baseHref[2] ?? baseHref[3] ?? '') : ''; const from = !base || /^[?#]/.test(base) ? pg : resolveLoose(pg, base.endsWith('/') ? base + 'index.html' : base); return sheetLive(pg, looseLinkHtml(html), want) || styleImportHrefs(html).some(href => resolveLoose(from, href) === want) }

export const allCornerShapeProps = css => [...cssUnescape(maskCommentsAndStrings(css)).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(all|(?:-[a-z]+-)?corner(?:-[a-z]+)*-shape)[ \t\n\r\f]*:/gi)].map(m => m[1].toLowerCase())

export const makeRedefinesToken = decodeRefs => text => { const bare = decodeRefs(stripCodeComments(text.replace(/(?<!\\)\\[tnrfv]/g, ' '), maskCommentsAndStrings)); const flat = bare.replace(/\$\{/g, '').replace(/['\"`+\s{}]/g, ''); return /(?:(?<![\w$\u0080-\uFFFF-])setProperty\]?\)*\??\.?\(\(*|(?<![\w$\u0080-\uFFFF-])registerProperty\]?\)*\??\.?\(.{0,500}?(?:(?<![\w$\u0080-\uFFFF-])\[?name\]?:\(*|(?:(?<![\w$\u0080-\uFFFF-])name|(?<![\w$\u0080-\uFFFF-])get(?:name|\[name\]))\(\)return\(*))--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])/.test(flat) || /(?<![\w\u0080-\uFFFF-])--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])(?:\s|\/\*[\s\S]*?\*\/)*:|@property(?:\s|\/\*[\s\S]*?\*\/)*--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])/i.test(bare) || (/(?<![\w$\u0080-\uFFFF-])setProperty(?![\w$\u0080-\uFFFF])/.test(bare) && /(?<!var\(\s*)--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])/i.test(bare)) || (/(?<![\w$\u0080-\uFFFF-])registerProperty(?![\w$\u0080-\uFFFF])/.test(bare) && /(?<!var\(\s*)--(?:radius-1|sp-[1-5])(?![\w\u0080-\uFFFF-])/i.test(bare.replace(/(?:rename|\$name|éname)['\"`]?\s*:\s*['\"`]--(?:radius-1|sp-[1-5])['\"`]/g, '').replace(/(?:\$getname|égetname|'-getname'|\$get\['name'\])\s*\(\)\s*\{\s*return\s*['\"`]--(?:radius-1|sp-[1-5])['\"`]\s*\}/g, ''))) || /['\"`]--(?:radius-1|sp-[1-5])['\"`]\s*\]\s*=(?!=)/.test(bare) }

export const decodeEntLoose = value => decodeLooseEntities(value)

export const decodeHrefLoose = value => decodeEntLoose(value).replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))

export const looseLinkHtml = html => html.replace(/<(link|base)(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/gi, (_, tagName, inner) => { const attrs = {}; for (const a of inner.matchAll(/([^\s/>=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) { const key = a[1].toLowerCase(); if (!(key in attrs)) attrs[key] = a[2] ?? a[3] ?? a[4] ?? '' } const esc = v => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;'); const rel = decodeEntLoose(attrs.rel ?? '').split(/[\t\n\f\r ]+/).filter(t => t && t.toLowerCase() !== 'alternate').join(' '); return '<' + tagName.toLowerCase() + (rel ? ' rel="' + esc(rel) + '"' : '') + ('href' in attrs ? ' href="' + esc(decodeHrefLoose(attrs.href)) + '"' : '') + '>' })

export const makeIndirectDefs = (names, boundary = ';{}') => css => [...[...maskCommentsAndStrings(css).matchAll(new RegExp('(?:^|[' + boundary + '])[ \\t\\n\\r\\f]*(' + names.join('|') + ')[ \\t\\n\\r\\f]*:([^;}]+)', 'g'))].map(m => m[1] + ':' + m[2].trim()), ...propertyInitialValues(css).filter(d => names.includes(d.name)).map(d => d.name + ':' + d.value)]

export const makeReferencesReloginDrawer = (decodeRefs, stripLineComments) => (page, html) => /relogin-drawer\.css/i.test(decodeRefs(stripLineComments(html.replace(/\/\*[\s\S]*?\*\//g, ''))).replace(/\\/g, '/').replace(/['"`+$\s{}]/g, '')) || sheetLive(page, decodePct(html).replace(/\smedia\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '').replace(/\sdisabled(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?(?=[\s/>])/gi, ''), 'parts/relogin-drawer.css')

export const decodeRefs = text => decodePct(decodePct(text.replace(/['"`]\s*\+\s*['"`]/g, '').replace(/\batob\(\s*['"`]([A-Za-z0-9+/=]+)['"`]\s*\)/g, (_, b64) => { try { return Buffer.from(b64, 'base64').toString('latin1') } catch { return _ } }).replace(/(?:String\.)?fromCharCode\(\s*([0-9,\s]+)\)/g, (_, nums) => nums.split(',').map(n => String.fromCharCode(Number(n.trim()))).join('')).replace(/(?:String\.)?fromCodePoint\(\s*([0-9,\s]+)\)/g, (_, nums) => nums.split(',').map(n => String.fromCodePoint(Number(n.trim()))).join('')).replace(/\[\s*((?:['\"`][^'\"`]*['\"`]\s*,\s*)*['\"`][^'\"`]*['\"`])\s*\]\s*\.join\(\s*(['\"`])([^'\"`]*)\2\s*\)/g, (_, items, _q, sep) => [...items.matchAll(/['\"`]([^'\"`]*)['\"`]/g)].map(m => m[1]).join(sep)).replace(/['"`]([^'"`]+)['"`]\s*\.\s*split\(\s*(['"`])\2\s*\)\s*\.\s*reverse\(\)\s*\.\s*join\(\s*(['"`])\3\s*\)/g, (_, str) => [...str].reverse().join(''))).replace(/&#x([0-9a-fA-F]+);?/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/&#(\d+);?/g, (_, dec) => String.fromCharCode(Number(dec))).replace(/&hyphen;/gi, '-').replace(/&colon;/gi, ':').replace(/&percnt;/gi, '%').replace(/&period;/gi, '.').replace(/&Tab;/g, '\t').replace(/&NewLine;/g, '\n').replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\(.)/g, '$1').replace(/[\t\n\r]/g, ''))
export const decodeRefsPlain = text => decodePct(text).replace(/&#x([0-9a-fA-F]+);?/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/&#(\d+);?/g, (_, dec) => String.fromCharCode(Number(dec))).replace(/&hyphen;/gi, '-').replace(/&period;/gi, '.').replace(/&Tab;/g, '\t').replace(/&NewLine;/g, '\n').replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\(.)/g, '$1').replace(/[\t\n\r]/g, '')

export const makeSquashJs = (pre = text => text) => text => decodeRefsPlain(pre(text.replace(/\/\*[\s\S]*?\*\//g, ''))).replace(/['\"`+$\s{}]/g, '')
