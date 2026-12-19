import { cssTrim, customProps, hardcodedPx, maskCommentsAndStrings, propertyInitialValues, pxByProp } from './token-spacing-relogin-drawer-scan-2105.mjs'

export const RADIUS_TOKENS = Object.freeze({ '--radius-1': '4px' })
const EXACT = new Set(Object.values(RADIUS_TOKENS).map(v => parseFloat(v)))
const RADIUS_NAME = /^--radius-1$/
const RADIUS_VAR = String.raw`(?<![^ \t\n\r\f(:,*)/])[Vv][Aa][Rr]\([ \t\n\r\f]*--radius-1[ \t\n\r\f]*(?:,|\))`

function radiusDecls(css) {
  return [...maskCommentsAndStrings(css).matchAll(/(?:^|[;{}])[ \t\n\r\f]*((?:-(?:[a-z]+-)+)?border(?:-[a-z]+)*-radius(?:-(?:topleft|topright|bottomleft|bottomright))?)[ \t\n\r\f]*:([^;}]+)/gi)]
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
  const skipBlock = from => {
    let level = 1
    let i = from
    for (; i < bare.length && level > 0; i++) {
      if (bare[i] === '{') level++
      else if (bare[i] === '}') level--
    }
    return i
  }
  let i = 0
  while (i < bare.length) {
    while (i < bare.length && /[ \t\n\r\f]/.test(bare[i])) i++
    if (bare.startsWith('<!--', i)) { i += 4; continue }
    if (bare.startsWith('-->', i)) { i += 3; continue }
    if (i >= bare.length) break
    const open = bare.slice(i).match(/^:root[ \t\n\r\f]*\{/i)
    if (open) {
      const bodyStart = i + open[0].length
      const after = skipBlock(bodyStart)
      const body = bare.slice(bodyStart, after > bodyStart && bare[after - 1] === '}' ? after - 1 : bare.length)
      let inner = 0
      let start = 0
      const segments = []
      for (let k = 0; k < body.length; k++) {
        if (body[k] === '{') inner++
        else if (body[k] === '}') { inner--; if (inner === 0) { segments.push(body.slice(start, k + 1)); start = k + 1 } }
        else if (body[k] === ';' && inner === 0) {
          segments.push(body.slice(start, k))
          start = k + 1
        }
      }
      segments.push(body.slice(start))
      for (const segment of segments) {
        const decl = segment.match(/^[ \t\n\r\f]*(--radius-1)[ \t\n\r\f]*:([^}]+)$/)
        if (decl) values.push(cssTrim(decl[2]))
      }
      i = after
      continue
    }
    if (bare[i] === '@') {
      while (i < bare.length && bare[i] !== ';' && bare[i] !== '{') i++
      i = bare[i] === '{' ? skipBlock(i + 1) : i + 1
      continue
    }
    while (i < bare.length && bare[i] !== '{') i++
    i = i < bare.length ? skipBlock(i + 1) : i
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
