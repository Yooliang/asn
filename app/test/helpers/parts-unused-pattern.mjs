import {
  IDENT, strip, sigBefore, matchBracket, exprEnd, splitTop, trimSpan,
} from './parts-unused-parse.mjs'

export const wordBefore = (code, i) => {
  let end = i
  while (end > 0 && /\s/.test(code[end - 1])) end--
  let start = end
  while (start > 0 && /[\w$]/.test(code[start - 1])) start--
  return /^[A-Za-z_$]/.test(code[start] ?? '') ? code.slice(start, end) : ''
}
const wordAtRe = new RegExp(IDENT, 'y')
export const wordAt = (code, i) => {
  let j = i
  while (/\s/.test(code[j] ?? '')) j++
  wordAtRe.lastIndex = j
  return wordAtRe.exec(code)?.[0] ?? ''
}
export const skipWs = (code, i) => { while (/\s/.test(code[i] ?? '')) i++; return i }

export function topOperator(code, start, end, ops) {
  let depth = 0
  for (let i = start; i < end; i++) {
    const c = code[i]
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    else if (depth === 0) {
      for (const op of ops) {
        if (!code.startsWith(op, i)) continue
        if (op === '=' && /[=<>!+\-*/%&|^]/.test(code[i - 1] ?? '') || op === '=' && code[i + 1] === '>') continue
        if (op === '?' && (code[i + 1] === '.' || code[i + 1] === '?')) continue
        return { at: i, op }
      }
    }
  }
  return null
}

export function parsePattern(code, start, end) {
  const [a, b] = trimSpan(code, start, end)
  const eq = topOperator(code, a, b, ['='])
  const mainEnd = eq ? eq.at : b
  const [ma, mb] = trimSpan(code, a, mainEnd)
  const node = { start: ma, end: mb, defaultStart: eq ? eq.at + 1 : -1, defaultEnd: eq ? b : -1 }
  const seg = code.slice(ma, mb)
  if (seg.startsWith('...')) return { ...node, kind: 'rest', inner: parsePattern(code, ma + 3, mb) }
  if (code[ma] === '{' && matchBracket(code, ma) === mb - 1) {
    const entries = []
    for (const [s, e] of splitTop(code, ma + 1, mb - 1)) {
      const [ea, eb] = trimSpan(code, s, e)
      if (ea >= eb) continue
      if (code.startsWith('...', ea)) { entries.push({ rest: true, value: parsePattern(code, ea + 3, eb) }); continue }
      let depth = 0
      let colon = -1
      for (let i = ea; i < eb; i++) {
        if ('([{'.includes(code[i])) depth++
        else if (')]}'.includes(code[i])) depth--
        else if (depth === 0 && code[i] === '=') break
        else if (depth === 0 && code[i] === ':') { colon = i; break }
      }
      if (colon < 0) { entries.push({ key: null, value: parsePattern(code, ea, eb) }); continue }
      const keySeg = code.slice(ea, colon).trim()
      const quoted = keySeg.match(/^['"]([^'"]*)['"]$/)
      const computed = keySeg.match(/^\[\s*(?:['"]([^'"]*)['"]|([A-Za-z_$][\w$]*))\s*\]$/)
      const key = quoted ? quoted[1] : computed ? computed[1] ?? null : new RegExp(`^${IDENT}$`).test(keySeg) ? keySeg : keySeg
      entries.push({ key, computedIdent: computed?.[2] ?? null, value: parsePattern(code, colon + 1, eb) })
    }
    return { ...node, kind: 'object', entries }
  }
  if (code[ma] === '[' && matchBracket(code, ma) === mb - 1) {
    const items = splitTop(code, ma + 1, mb - 1).map(([s, e]) => {
      const [ia, ib] = trimSpan(code, s, e)
      return ia >= ib ? null : parsePattern(code, ia, ib)
    })
    if (items.length && code.slice(ma + 1, mb - 1).trimEnd().endsWith(',')) items.pop()
    return { ...node, kind: 'array', items }
  }
  const ident = seg.match(new RegExp(`^${IDENT}$`))
  if (ident) return { ...node, kind: 'ident', ident: ident[0], identAt: ma }
  return { ...node, kind: 'member' }
}

export function patternBindings(node, path = [], out = []) {
  if (!node) return out
  if (node.kind === 'ident') out.push({ ident: node.ident, identAt: node.identAt, path, node, defaultStart: node.defaultStart, defaultEnd: node.defaultEnd })
  else if (node.kind === 'rest') patternBindings(node.inner, [...path, '*rest'], out)
  else if (node.kind === 'object') {
    for (const entry of node.entries) {
      if (entry.rest) patternBindings(entry.value, [...path, '*rest'], out)
      else patternBindings(entry.value, [...path, entry.key ?? entry.value?.ident ?? null], out)
    }
  } else if (node.kind === 'array') node.items.forEach((item, idx) => patternBindings(item, [...path, idx], out))
  return out
}

export function parseDeclarators(code, start) {
  const out = []
  let i = skipWs(code, start)
  while (i < code.length) {
    const declaratorStart = i
    let pattern = null
    let ident = null
    let identAt = -1
    if (code[i] === '{' || code[i] === '[') {
      const close = matchBracket(code, i)
      if (close < 0) break
      pattern = parsePattern(code, i, close + 1)
      i = close + 1
    } else {
      const m = code.slice(i).match(new RegExp(`^${IDENT}`))
      if (!m) break
      ident = m[0]
      identAt = i
      i += m[0].length
    }
    i = skipWs(code, i)
    let initStart = -1
    let initEnd = -1
    if (code[i] === '=' && code[i + 1] !== '=' && code[i + 1] !== '>') {
      initStart = i + 1
      initEnd = exprEnd(code, initStart)
      i = initEnd
    }
    out.push({ ident, identAt, pattern, initStart, initEnd, start: declaratorStart, end: i })
    i = skipWs(code, i)
    if (code[i] !== ',') break
    const next = skipWs(code, i + 1)
    if (!/[{[A-Za-z_$]/.test(code[next] ?? '')) break
    i = next
  }
  return out
}

export function exportedBindings(text) {
  const code = strip(text, false)
  const out = []
  for (const m of code.matchAll(/\bexport\b/g)) {
    const at = m.index
    const prev = sigBefore(code, at)
    if (prev === '.' || prev === ':') continue
    if (prev && !';{}'.includes(prev) && !code.slice(code.lastIndexOf(prev, at), at).includes('\n')) continue
    let i = skipWs(code, at + 6)
    const word = wordAt(code, i)
    if (word === 'default') {
      i = skipWs(code, i + 7)
      const nextWord = wordAt(code, i)
      if (nextWord === 'function' || nextWord === 'class' || nextWord === 'async') {
        const nameAt = code.slice(i).search(new RegExp(`\\b(?:function|class)\\s+\\*?\\s*(${IDENT})`))
        const nameMatch = code.slice(i).match(new RegExp(`\\b(?:function|class)\\s+\\*?\\s*(${IDENT})`))
        out.push({ exportedName: 'default', local: nameMatch?.[1] ?? null, kind: nextWord, initStart: i, initEnd: exprEnd(code, i, ';') })
      } else {
        const end = exprEnd(code, i, ';')
        const seg = code.slice(i, end).trim()
        out.push({ exportedName: 'default', local: new RegExp(`^${IDENT}$`).test(seg) ? seg : null, kind: 'default', initStart: i, initEnd: end })
      }
      continue
    }
    if (['const', 'let', 'var'].includes(word)) {
      for (const decl of parseDeclarators(code, i + word.length)) {
        if (decl.ident) out.push({ exportedName: decl.ident, local: decl.ident, kind: word, identAt: decl.identAt, initStart: decl.initStart, initEnd: decl.initEnd })
        else if (decl.pattern) {
          for (const bound of patternBindings(decl.pattern)) {
            out.push({
              exportedName: bound.ident, local: bound.ident, kind: word, identAt: bound.identAt,
              initStart: decl.initStart, initEnd: decl.initEnd, pattern: decl.pattern, bound,
            })
          }
        }
      }
      continue
    }
    if (word === 'function' || word === 'class' || word === 'async') {
      const nameMatch = code.slice(i).match(new RegExp(`^(?:async\\s+)?(?:function|class)\\s+\\*?\\s*(${IDENT})`))
      if (nameMatch) out.push({ exportedName: nameMatch[1], local: nameMatch[1], kind: word, identAt: i + code.slice(i).indexOf(nameMatch[1]), initStart: i, initEnd: exprEnd(code, i, ';') })
      continue
    }
    if (code[i] === '{') {
      const close = matchBracket(code, i)
      if (close < 0) continue
      const after = code.slice(close + 1).match(/^\s*from\s/)
      for (const part of code.slice(i + 1, close).split(',')) {
        const bits = part.trim().split(/\s+as\s+/)
        if (!bits[0]) continue
        out.push({ exportedName: bits[1] ?? bits[0], local: bits[0], kind: after ? 'reexport' : 'list', identAt: i + 1 + code.slice(i + 1, close).indexOf(part) })
      }
      continue
    }
    if (code[i] === '*') {
      const ns = code.slice(i).match(new RegExp(`^\\*\\s+as\\s+(${IDENT})`))
      if (ns) out.push({ exportedName: ns[1], local: null, kind: 'reexport', identAt: i })
      else out.push({ exportedName: null, local: null, kind: 'star', identAt: i })
    }
  }
  return out
}

export function importLocals(text) {
  const code = strip(text, true)
  const out = []
  for (const m of code.matchAll(/(?:^|\n)\s*import\s+([^'";]+?)\s+from\s+['"][^'"]+['"]/g)) {
    const clause = m[1]
    const clauseAt = m.index + m[0].indexOf(clause)
    const ns = clause.match(new RegExp(`\\*\\s+as\\s+(${IDENT})`))
    if (ns) out.push({ local: ns[1], identAt: clauseAt + clause.indexOf(ns[1]) })
    const named = clause.match(/\{([^}]*)\}/)
    if (named) {
      for (const part of named[1].split(',')) {
        const bits = part.trim().split(/\s+as\s+/)
        if (bits[0]) out.push({ local: bits[1] ?? bits[0], identAt: clauseAt + clause.indexOf(bits[1] ?? bits[0]) })
      }
    }
    const rest = clause.replace(/\{[^}]*\}/, '').replace(new RegExp(`\\*\\s+as\\s+${IDENT}`), '').replace(/,/g, ' ').trim()
    if (new RegExp(`^${IDENT}$`).test(rest)) out.push({ local: rest, identAt: clauseAt + clause.indexOf(rest) })
  }
  return out
}

