import { cssTrim, customProps, hardcodedPx, maskCommentsAndStrings, propertyInitialValues, pxByProp } from './token-spacing-relogin-drawer-scan-2105.mjs'

export const FS_TOKENS = Object.freeze({ '--fs-1': '12px', '--fs-2': '14px', '--fs-3': '16px', '--fs-4': '18px' })
export const FS_ROOT_TOKENS = Object.freeze({ '--fs-1': '11px', '--fs-2': '12px', '--fs-3': '14px', '--fs-4': '16px' })
const EXACT = new Set(Object.values(FS_TOKENS).map(v => parseFloat(v)))
const FS_NAME = /^--fs-[1-4]$/
const TOKEN_NAME = /^--(?:fs-[1-4]|sp-[1-5])$/
const FS_VAR = String.raw`(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*--fs-[1-4][ \t\n\r\f]*(?:,|\))`

function fontDecls(css) {
  return [...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(font-size|font|(?:scroll-)?(?:padding|margin)(?:-[a-z]+)*|(?:grid-)?(?:row-|column-)?gap)[ \t\n\r\f]*:([^;}]+)/gi)]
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
  const font = decls.filter(d => d.prop === 'font-size' || d.prop === 'font')
  const spacing = decls.filter(d => d.prop !== 'font-size' && d.prop !== 'font')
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
