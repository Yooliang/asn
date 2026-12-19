import { cssTrim, customProps, hardcodedPx, maskCommentsAndStrings, propertyInitialValues, pxByProp } from './token-spacing-relogin-drawer-scan-2105.mjs'

export const RADIUS_TOKENS = Object.freeze({ '--radius-1': '4px' })
const EXACT = new Set(Object.values(RADIUS_TOKENS).map(v => parseFloat(v)))
const RADIUS_NAME = /^--radius-1$/
const RADIUS_VAR = String.raw`(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*--radius-1[ \t\n\r\f]*(?:,|\))`

function radiusDecls(css) {
  return [...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*((?:-[a-z]+-)?border(?:-[a-z]+)*-radius(?:-(?:topleft|topright|bottomleft|bottomright))?)[ \t\n\r\f]*:([^;}]+)/gi)]
    .map(m => ({ prop: m[1].toLowerCase(), value: cssTrim(m[2]) }))
}

export function radiusDefinitions(css) {
  const bare = maskCommentsAndStrings(css)
  const registrations = []
  for (const m of bare.matchAll(/(?:^|[;{}])[ \t\n\r\f]*@property[ \t\n\r\f]+(--radius-1)[ \t\n\r\f]*\{/gi)) {
    let depth = 1
    let i = m.index + m[0].length
    for (; i < bare.length && depth > 0; i++) {
      if (bare[i] === '{') depth++
      else if (bare[i] === '}') depth--
    }
    const body = bare.slice(m.index + m[0].length, depth === 0 ? i - 1 : bare.length)
    if (!/(?:^|;)[ \t\n\r\f]*initial-value[ \t\n\r\f]*:/i.test(body)) {
      registrations.push({ token: m[1], value: '(no initial-value)' })
    }
  }
  return [
    ...[...bare.matchAll(/(?:^|[;{}])[ \t\n\r\f]*(--radius-1)[ \t\n\r\f]*:([^;}]+)/g)]
      .map(m => ({ token: m[1], value: cssTrim(m[2]) })),
    ...propertyInitialValues(css)
      .filter(d => RADIUS_NAME.test(d.name))
      .map(d => ({ token: d.name, value: d.value })),
    ...registrations,
  ]
}

export function radiusRootDefinitions(css) {
  const bare = maskCommentsAndStrings(css)
  const values = []
  for (const m of bare.matchAll(/(?:^|[;{}])[ \t\n\r\f]*:root[ \t\n\r\f]*\{/g)) {
    let depth = 1
    let i = m.index + m[0].length
    for (; i < bare.length && depth > 0; i++) {
      if (bare[i] === '{') depth++
      else if (bare[i] === '}') depth--
    }
    const body = bare.slice(m.index + m[0].length, depth === 0 ? i - 1 : bare.length)
    let level = 0
    let start = 0
    const segments = []
    for (let j = 0; j < body.length; j++) {
      if (body[j] === '{') level++
      else if (body[j] === '}') level--
      else if (body[j] === ';' && level === 0) {
        segments.push(body.slice(start, j))
        start = j + 1
      }
    }
    segments.push(body.slice(start))
    for (const segment of segments) {
      const decl = segment.match(/^[ \t\n\r\f]*(--radius-1)[ \t\n\r\f]*:([^}]+)$/)
      if (decl) values.push(cssTrim(decl[2]))
    }
  }
  return values
}

export function scanRadius(css) {
  const decls = radiusDecls(css)
  const pxSets = pxByProp(customProps(css), RADIUS_NAME)
  const px = decls.flatMap(d => hardcodedPx(d.value, pxSets, null, RADIUS_NAME).map(v => ({ ...d, ...v })))
  return {
    decls,
    px,
    exact: px.filter(d => EXACT.has(Math.abs(parseFloat(d.px)))),
    tokenUses: decls.reduce((n, d) => n + (d.value.match(new RegExp(RADIUS_VAR, 'g')) ?? []).length, 0),
  }
}
