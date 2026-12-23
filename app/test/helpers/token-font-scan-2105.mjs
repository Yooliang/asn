import { cssTrim, customProps, hardcodedPx, maskCommentsAndStrings, propertyInitialValues, pxByProp } from './token-spacing-relogin-drawer-scan-2105.mjs'

export const FS_TOKENS = Object.freeze({ '--fs-1': '12px', '--fs-2': '14px', '--fs-3': '16px', '--fs-4': '18px' })
export const FS_ROOT_TOKENS = Object.freeze({ '--fs-1': '11px', '--fs-2': '12px', '--fs-3': '14px', '--fs-4': '16px' })
const EXACT = new Set(Object.values(FS_TOKENS).map(v => parseFloat(v)))
const FS_NAME = /^--fs-[1-4]$/
const TOKEN_NAME = /^--(?:fs-[1-4]|sp-[1-5])$/
const FS_VAR = String.raw`(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*--fs-[1-4][ \t\n\r\f]*(?:,|\))`

function fontDecls(css) {
  return [...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*((?:-(?:[a-z0-9_\u0080-\uFFFF]+-)+)?(?:font-size|font|text-size-adjust|(?:scroll-)?(?:padding|margin)(?:-[a-z0-9_\u0080-\uFFFF]+)*|(?:grid-)?(?:row-|column-)?gap(?:-[a-z0-9_\u0080-\uFFFF]+)*))[ \t\n\r\f]*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: cssTrim(m[2]) }))
}

export function fsDefinitions(css) {
  return [
    ...[...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(--fs-[1-4])[ \t\n\r\f]*:([^;}]+)/g)]
      .map(m => ({ token: m[1], value: cssTrim(m[2]) })),
    ...propertyInitialValues(css)
      .filter(d => FS_NAME.test(d.name))
      .map(d => ({ token: d.name, value: d.value ?? '' })),
  ]
}

export function scanFont(css) {
  const decls = fontDecls(css)
  const font = decls.filter(d => /(?:^|-)font(?:-size)?$/.test(d.prop) || d.prop.endsWith('text-size-adjust'))
  const spacing = decls.filter(d => !font.includes(d))
  const pxSets = pxByProp(customProps(css), TOKEN_NAME)
  const px = font.flatMap(d => hardcodedPx(d.value, pxSets, null, TOKEN_NAME).map(v => ({ ...d, ...v })))
  const spacingPx = spacing.flatMap(d => hardcodedPx(d.value, pxSets, null, TOKEN_NAME).map(v => ({ ...d, ...v })))
  return {
    decls,
    font,
    spacing,
    px,
    spacingPx,
    exact: px.filter(d => EXACT.has(Math.abs(parseFloat(d.px)))),
    tokenUses: font.reduce((n, d) => n + (d.value.match(new RegExp(FS_VAR, 'g')) ?? []).length, 0),
  }
}

const kitScopes = css => {
  const bare = maskCommentsAndStrings(css)
  const scopes = {}
  let depth = 0, start = 0, selector = ''
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === '{') { if (depth === 0) { selector = bare.slice(start, i).trim(); start = i + 1 } depth++ }
    else if (bare[i] === '}') { depth--; if (depth === 0) { scopes[selector] = (scopes[selector] ?? '') + bare.slice(start, i); start = i + 1 } }
  }
  return scopes
}
const pickScope = (body, re) => Object.fromEntries([...(body ?? '').matchAll(re)].map(m => [m[1], m[2].trim()]))

export const kitScopeDefs = css => {
  const scopes = kitScopes(css)
  return { root: pickScope(scopes[':root'], /(?:^|;)[ \t\n\r\f]*(--fs-[1-4])[ \t\n\r\f]*:([^;}]+)/g), mBody: pickScope(scopes['.m-body'], /(?:^|;)[ \t\n\r\f]*(--fs-[1-4])[ \t\n\r\f]*:([^;}]+)/g), spRoot: pickScope(scopes[':root'], /(?:^|;)[ \t\n\r\f]*(--sp-[1-5])[ \t\n\r\f]*:([^;}]+)/g) }
}

export const aliasScopeDefs = css => {
  const scopes = kitScopes(css)
  return { aliasRoot: pickScope(scopes[':root'], /(?:^|;)[ \t\n\r\f]*(--asn-fs(?:-s)?)[ \t\n\r\f]*:([^;}]+)/g), aliasMBody: pickScope(scopes['.m-body'], /(?:^|;)[ \t\n\r\f]*(--asn-fs(?:-s)?)[ \t\n\r\f]*:([^;}]+)/g) }
}

export const makeFontValueOk = (extra = []) => d => {
  const v = d.value.trim().replace(/\s+/g, ' ')
  if (extra.some(pattern => pattern.test(v))) return true
  return /^[Vv][Aa][Rr]\([ \t]*--fs-[1-4][ \t]*(?:,[ \t]*(?:(?:11|12|14|16|18)px|[Vv][Aa][Rr]\([ \t]*--fs-[1-4][ \t]*(?:,[ \t]*(?:11|12|14|16|18)px[ \t]*)?\))[ \t]*)?\)$/.test(v)
}

export const makeFontValueOkAnyPxFallback = (extra = []) => d => {
  const v = d.value.trim().replace(/\s+/g, ' ')
  if (extra.some(pattern => pattern.test(v))) return true
  return /^[Vv][Aa][Rr]\([ \t]*--fs-[1-4][ \t]*(?:,[ \t]*(?:[0-9]*\.?[0-9]+px|[Vv][Aa][Rr]\([ \t]*--fs-[1-4][ \t]*(?:,[ \t]*[0-9]*\.?[0-9]+px[ \t]*)?\))[ \t]*)?\)$/.test(v)
}
