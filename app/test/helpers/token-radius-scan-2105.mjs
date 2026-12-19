import { cssTrim, customProps, hardcodedPx, maskCommentsAndStrings, propertyInitialValues, pxByProp } from './token-spacing-relogin-drawer-scan-2105.mjs'

export const RADIUS_TOKENS = Object.freeze({ '--radius-1': '4px' })
const RADIUS_NAME = /^--radius-1$/
const TOKEN_NAME = /^--(?:radius-1|sp-[1-5])$/
const RADIUS_VAR = String.raw`(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*--radius-1[ \t\n\r\f]*(?:,|\))`

function radiusDecls(css) {
  return [...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*((?:-moz-(?:outline|border)-radius(?:-(?:topleft|topright|bottomleft|bottomright))?|(?:-webkit-|-moz-)?border(?:-[a-z]+)*-radius)|(?:scroll-)?(?:padding|margin)(?:-[a-z]+)*|(?:grid-)?(?:row-|column-)?gap)[ \t\n\r\f]*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: cssTrim(m[2]) }))
}

export function radiusDefinitions(css) {
  return [
    ...[...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(--radius-1)[ \t\n\r\f]*:([^;}]*)/g)]
      .map(m => ({ token: m[1], value: cssTrim(m[2]) })),
    ...[...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*@property[ \t\n\r\f]+(--radius-1)[ \t\n\r\f]*\{/gi)]
      .map(m => ({ token: m[1], value: propertyInitialValues(css).find(d => d.name === m[1])?.value ?? '' })),
  ]
}

export function scanRadius(css) {
  const decls = radiusDecls(css)
  const radius = decls.filter(d => d.prop.includes('radius'))
  const spacing = decls.filter(d => !d.prop.includes('radius'))
  const pxSets = pxByProp(customProps(css), TOKEN_NAME)
  const px = radius.flatMap(d => hardcodedPx(d.value, pxSets, null, TOKEN_NAME).map(v => ({ ...d, ...v })))
  const spacingPx = spacing.flatMap(d => hardcodedPx(d.value, pxSets, null, TOKEN_NAME).map(v => ({ ...d, ...v })))
  return {
    decls,
    radius,
    spacing,
    px,
    spacingPx,
    exact: px.filter(d => Math.abs(parseFloat(d.px)) === 4),
    tokenUses: radius.reduce((n, d) => n + (d.value.match(new RegExp(RADIUS_VAR, 'g')) ?? []).length, 0),
  }
}
