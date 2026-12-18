import {
  IDENT, sigBefore, sigAfter, matchBracket, topEntries, splitTop, trimSpan, literalObject,
} from './parts-unused-parse.mjs'
import { wordBefore } from './parts-unused-pattern.mjs'

const inSpans = (spans, at) => spans.some(([a, b]) => at >= a && at < b)

export function conditionalAssign(code, scopes, at) {
  if (scopes.some(s => s.start > 0 && s.start <= at && at < s.end)) return true
  let depth = 0
  for (let k = at - 1; k >= 0; k--) {
    const c = code[k]
    if (')]}'.includes(c)) depth++
    else if (c === '{') { if (!depth) break; depth-- }
    else if ('(['.includes(c) && depth) depth--
    else if (!depth && c === ';') break
    else if (!depth && (code.startsWith('&&', k) || code.startsWith('||', k) || code.startsWith('??', k))) return true
    else if (!depth && c === '?' && code[k + 1] !== '.' && code[k + 1] !== '?') return true
  }
  if (['else', 'do'].includes(wordBefore(code, at))) return true
  let prevAt = at - 1
  while (prevAt >= 0 && /\s/.test(code[prevAt])) prevAt--
  if (code[prevAt] === ')') {
    let parens = 0
    for (let k = prevAt; k >= 0; k--) {
      if (code[k] === ')') parens++
      else if (code[k] === '(' && !--parens) return ['if', 'for', 'while'].includes(wordBefore(code, k))
    }
  }
  return false
}

export function fakeAndComponents({ code, withStrings, consts, scopes, classes, patternSpans, importSpans, exportSpans, registries, resolveLocal }) {
  const realBraces = new Set(scopes.map(s => s.start))
  const classBraces = new Set(classes.map(c => c.bodyStart))
  const objectBraces = []
  for (let i = 0; i < code.length; i++) {
    if (code[i] !== '{') continue
    if (realBraces.has(i) || classBraces.has(i) || inSpans(patternSpans, i)) continue
    if (inSpans(importSpans, i) || inSpans(exportSpans, i)) continue
    const close = matchBracket(code, i)
    if (close > i) objectBraces.push({ start: i, end: close })
  }
  const fakeSpans = []
  const knownSpreadKeys = (start, end) => {
    const [a, b] = trimSpan(code, start, end)
    const ident = code.slice(a, b).match(new RegExp(`^${IDENT}$`))?.[0]
    if (!ident) return null
    const binding = resolveLocal(ident, a)
    const reg = registries.filter(r => r.binding === binding && r.versionAt <= a).at(-1)
    if (!reg) return null
    const obj = literalObject(code, reg.spans[0][0], reg.spans[0][1], { consts })
    if (!obj) return null
    return new Set(topEntries(code, obj.start, obj.end, consts).map(e => e.key).filter(Boolean))
  }
  for (const obj of objectBraces) {
    const entries = topEntries(code, obj.start, obj.end, consts)
    const alive = new Map()
    for (const entry of entries) {
      if (entry.spread) {
        const keys = knownSpreadKeys(entry.valueStart, entry.valueEnd)
        if (keys) for (const key of keys) {
          if (alive.has(key)) fakeSpans.push([alive.get(key).valueStart, alive.get(key).valueEnd])
          alive.delete(key)
        }
        continue
      }
      if (!entry.key) continue
      if (alive.has(entry.key)) {
        const old = alive.get(entry.key)
        fakeSpans.push([old.valueStart, old.valueEnd])
      }
      alive.set(entry.key, entry)
    }
  }
  for (const m of code.matchAll(/\bnew\s+Map\s*\(/g)) {
    const open = code.indexOf('(', m.index)
    const close = matchBracket(code, open)
    if (close < 0) continue
    const arr = code.slice(open + 1, close).trimStart()
    if (!arr.startsWith('[')) continue
    const arrStart = open + 1 + (code.slice(open + 1, close).length - arr.length)
    const arrEnd = matchBracket(code, arrStart)
    const seen = new Map()
    for (const [s, e] of splitTop(code, arrStart + 1, arrEnd)) {
      const [a, b] = trimSpan(code, s, e)
      if (code[a] !== '[') continue
      const pairEnd = matchBracket(code, a)
      const pair = splitTop(code, a + 1, pairEnd)
      if (pair.length < 2) continue
      const key = withStrings.slice(pair[0][0], pair[0][1]).trim()
      if (!/^['"]/.test(key)) continue
      if (seen.has(key)) fakeSpans.push(seen.get(key))
      seen.set(key, [pair[1][0], pair[1][1]])
    }
  }
  const computedKeySpans = []
  const openOf = new Map()
  {
    const stack = []
    for (let i = 0; i < code.length; i++) {
      if ('([{'.includes(code[i])) stack.push(i)
      else if (')]}'.includes(code[i])) {
        const open = stack.at(-1)
        if (open !== undefined && '([{'.indexOf(code[open]) === ')]}'.indexOf(code[i])) { stack.pop(); openOf.set(i, open) }
      }
    }
  }
  const scopeBraces = new Set([...scopes.map(s => s.start), ...classBraces])
  for (let i = 0; i < code.length; i++) {
    if (code[i] !== '[') continue
    const close = matchBracket(code, i)
    if (close < 0) continue
    const prev = sigBefore(code, i)
    const after = sigAfter(code, close + 1)
    const prevWord = wordBefore(code, i)
    let prevAt = i - 1
    while (prevAt >= 0 && /\s/.test(code[prevAt])) prevAt--
    let memberAccess = code.slice(Math.max(0, i - 3), i).includes('?.')
    if (/[\w$]/.test(prev)) {
      memberAccess = !['return', 'throw', 'case', 'typeof', 'void', 'delete', 'new', 'in', 'of', 'instanceof', 'yield', 'await', 'else', 'do', 'const', 'let', 'var', 'default'].includes(prevWord)
    } else if (prev === ']') memberAccess = true
    else if (prev === ')') {
      const open = openOf.get(prevAt)
      memberAccess = open !== undefined && !['if', 'for', 'while', 'switch', 'catch', 'with'].includes(wordBefore(code, open))
    } else if (prev === '}') {
      const open = openOf.get(prevAt)
      memberAccess = open !== undefined && !scopeBraces.has(open)
    }
    const objectKey = '{,'.includes(prev) && after === ':'
    if ((memberAccess || objectKey) && !inSpans(patternSpans, i)) computedKeySpans.push([i + 1, close])
  }
  const componentsAllowed = new Set()
  const componentsSpans = []
  const directAllowed = (start, end, out) => {
    let [a, b] = trimSpan(code, start, end)
    while (code[a] === '(' && matchBracket(code, a) === b - 1) [a, b] = trimSpan(code, a + 1, b - 1)
    const seg = code.slice(a, b)
    const ident = seg.match(new RegExp(`^(${IDENT})(?:\\s*\\.\\s*${IDENT})*$`))
    if (ident) { out.add(a); return }
    const call = seg.match(new RegExp(`^${IDENT}(?:\\s*\\.\\s*${IDENT})*\\s*\\(`))
    if (call) {
      const open = code.indexOf('(', a)
      const close = matchBracket(code, open)
      if (close === b - 1) for (const [s, e] of splitTop(code, open + 1, close)) directAllowed(s, e, out)
      return
    }
    if (code[a] === '{' && matchBracket(code, a) === b - 1) {
      for (const entry of topEntries(code, a, b - 1, consts)) {
        if (entry.spread) directAllowed(entry.valueStart, entry.valueEnd, out)
      }
      return
    }
    for (const op of ['?', '||', '&&', '??']) {
      let depth = 0
      for (let i = a; i < b; i++) {
        if ('([{'.includes(code[i])) depth++
        else if (')]}'.includes(code[i])) depth--
        else if (depth === 0 && code.startsWith(op, i) && !(op === '?' && (code[i + 1] === '.' || code[i + 1] === '?'))) {
          directAllowed(a, i, out)
          directAllowed(op === '?' ? i + 1 : i + 2, b, out)
          return
        }
      }
    }
  }
  const componentsObjectAllowed = (start, end, out) => {
    let [a, b] = trimSpan(code, start, end)
    while (code[a] === '(' && matchBracket(code, a) === b - 1) [a, b] = trimSpan(code, a + 1, b - 1)
    const seg = code.slice(a, b)
    if (new RegExp(`^${IDENT}(?:\\s*\\.\\s*${IDENT})*$`).test(seg)) { out.add(a); return }
    const call = seg.match(new RegExp(`^${IDENT}(?:\\s*\\.\\s*${IDENT})*\\s*\\(`))
    if (call) {
      const open = code.indexOf('(', a)
      const close = matchBracket(code, open)
      if (close === b - 1) for (const [s, e] of splitTop(code, open + 1, close)) componentsObjectAllowed(s, e, out)
      return
    }
    if (code[a] === '{' && matchBracket(code, a) === b - 1) {
      const alive = new Map()
      const spreads = []
      for (const entry of topEntries(code, a, b - 1, consts)) {
        if (entry.spread) {
          const keys = knownSpreadKeys(entry.valueStart, entry.valueEnd)
          if (keys) for (const key of keys) alive.delete(key)
          spreads.push(entry)
          continue
        }
        if (entry.key) alive.set(entry.key, entry)
        else directAllowed(entry.valueStart, entry.valueEnd, out)
      }
      for (const entry of spreads) directAllowed(entry.valueStart, entry.valueEnd, out)
      for (const entry of alive.values()) directAllowed(entry.valueStart, entry.valueEnd, out)
      return
    }
    directAllowed(a, b, out)
  }
  for (const obj of objectBraces) {
    for (const entry of topEntries(code, obj.start, obj.end, consts)) {
      if (entry.key !== 'components' || entry.method) continue
      componentsSpans.push([entry.valueStart, entry.valueEnd])
      componentsObjectAllowed(entry.valueStart, entry.valueEnd, componentsAllowed)
    }
  }
  return { fakeSpans, computedKeySpans, componentsSpans, componentsAllowed }
}
