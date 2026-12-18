import path from 'node:path'
import { stripSlashComments } from './name-key-strip.mjs'

export const IDENT = '[A-Za-z_$][\\w$]*'

export function strip(text, keepStrings) {
  const masked = stripSlashComments(text, { maskLiterals: 'blank' })
  return masked.replace(/'[^'\n]*'|"[^"\n]*"/g, (quoted, at) => {
    const inner = text.slice(at + 1, at + quoted.length - 1)
    const before = sigBefore(masked, at)
    const after = sigAfter(masked, at + quoted.length)
    const keyLike = (/^[A-Za-z_$][\w$]*$/.test(inner) && (after === ':' || before === '['))
      || ('{,'.includes(before) && (after === ':' || after === '('))
      || (before === '[' && after === ']')
    return keepStrings || keyLike ? text.slice(at, at + quoted.length) : `0${' '.repeat(quoted.length - 1)}`
  })
}

export function bracketContext(code) {
  const quotedSpans = [...code.matchAll(/'[^'\n]*'|"[^"\n]*"/g)].map(m => [m.index, m.index + m[0].length])
  const innerBracket = new Int32Array(code.length).fill(-1)
  const stack = []
  for (let i = 0; i < code.length; i++) {
    innerBracket[i] = stack.at(-1) ?? -1
    if ('([{'.includes(code[i])) stack.push(i)
    else if (')]}'.includes(code[i])) {
      const open = stack.at(-1)
      if (open !== undefined && '([{'.indexOf(code[open]) === ')]}'.indexOf(code[i])) stack.pop()
    }
  }
  return { quotedSpans, innerBracket }
}

export const sigBefore = (code, i) => { for (let k = i - 1; k >= 0; k--) if (!/\s/.test(code[k])) return code[k]; return '' }
export const sigAfter = (code, i) => { for (let k = i; k < code.length; k++) if (!/\s/.test(code[k])) return code[k]; return '' }
export const inSpans = (spans, i) => spans.some(([a, b]) => i >= a && i < b)

const bracketCache = new Map()
function bracketMatches(code) {
  let matches = bracketCache.get(code)
  if (matches) return matches
  if (bracketCache.size > 60) bracketCache.clear()
  matches = new Map()
  const pairs = { '{': '}', '[': ']', '(': ')' }
  const stack = []
  for (let i = 0; i < code.length; i++) {
    const c = code[i]
    if (pairs[c]) stack.push([c, i])
    else if ('}])'.includes(c)) {
      const top = stack.at(-1)
      if (top && pairs[top[0]] === c) { stack.pop(); matches.set(top[1], i) }
    }
  }
  bracketCache.set(code, matches)
  return matches
}

export function matchBracket(code, open) {
  return bracketMatches(code).get(open) ?? -1
}

function templateEnd(code, start) {
  let braces = 0
  for (let i = start + 1; i < code.length; i++) {
    if (code[i] === '$' && code[i + 1] === '{') { braces++; i++ }
    else if (code[i] === '}' && braces) braces--
    else if (code[i] === '`' && braces) i = templateEnd(code, i) - 1
    else if (code[i] === '`') return i + 1
  }
  return code.length
}

export function exprEnd(code, start, stops = ',;') {
  let depth = 0
  let prev = '='
  let i = start
  while (i < code.length) {
    const c = code[i]
    if (c === '`') { i = templateEnd(code, i); prev = 'x'; continue }
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) { if (depth === 0) break; depth-- }
    else if (depth === 0 && stops.includes(c)) break
    else if (depth === 0 && c === '\n' && !',=+-*/%&|?:<>!~^'.includes(prev) && !',.?:|&+-*/%'.includes(sigAfter(code, i))) break
    if (!/\s/.test(c)) prev = /[\w$]/.test(c) ? 'x' : c
    i++
  }
  return i
}

export function splitTop(code, start, end) {
  const parts = []
  let depth = 0
  let from = start
  for (let i = start; i < end; i++) {
    const c = code[i]
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    else if (c === ',' && depth === 0) { parts.push([from, i]); from = i + 1 }
  }
  parts.push([from, end])
  return parts
}

export const trimSpan = (code, start, end) => {
  let a = start
  let b = end
  while (a < b && /\s/.test(code[a])) a++
  while (b > a && /\s/.test(code[b - 1])) b--
  return [a, b]
}

export function stringConsts(text) {
  const out = new Map()
  const re = new RegExp(`\\bconst[ \\t]+(${IDENT})[ \\t]*=[ \\t]*((?:'[^'\\n]*'|"[^"\\n]*")(?:[ \\t]*\\+[ \\t]*(?:'[^'\\n]*'|"[^"\\n]*"))*)`, 'g')
  for (const m of text.matchAll(re)) {
    const pieces = [...m[2].matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)].map(x => x[1] ?? x[2])
    if (!out.has(m[1])) out.set(m[1], pieces.join(''))
    else if (out.get(m[1]) !== pieces.join('')) out.delete(m[1])
  }
  return out
}

const topEntriesCache = new Map()
export function topEntries(code, start, end, consts = new Map()) {
  let bySpan = topEntriesCache.get(code)
  if (!bySpan) {
    if (topEntriesCache.size > 60) topEntriesCache.clear()
    bySpan = new Map()
    topEntriesCache.set(code, bySpan)
  }
  const cacheKey = `${start}:${end}:${consts.size}`
  if (bySpan.has(cacheKey)) return bySpan.get(cacheKey)
  const entries = []
  for (const [rawStart, rawEnd] of splitTop(code, start + 1, end)) {
    const [a, b] = trimSpan(code, rawStart, rawEnd)
    if (a >= b) continue
    const seg = code.slice(a, b)
    if (seg.startsWith('...')) {
      entries.push({ key: null, spread: true, entryStart: a, entryEnd: b, valueStart: a + 3, valueEnd: b })
      continue
    }
    let key = null
    let keyAt = a
    let computedIdent = null
    let restAt = a
    const prefix = seg.match(/^(?:async[ \t]+|get[ \t]+|set[ \t]+|\*[ \t]*)+/)
    if (prefix && !/^(?:async|get|set)[ \t]*[:=(]/.test(seg)) restAt = a + prefix[0].length
    const rest = code.slice(restAt, b)
    const quoted = rest.match(/^['"]([^'"]*)['"]/)
    const computed = rest.match(/^\[\s*(?:['"]([^'"]*)['"]|([A-Za-z_$][\w$]*))\s*\]/)
    const ident = rest.match(new RegExp(`^${IDENT}`))
    const numeric = rest.match(/^\d+(?:\.\d+)?/)
    if (quoted) { key = quoted[1]; restAt += quoted[0].length }
    else if (computed) {
      key = computed[1] ?? consts.get(computed[2]) ?? null
      computedIdent = computed[2] ?? null
      restAt += computed[0].length
    } else if (ident) { key = ident[0]; restAt += ident[0].length }
    else if (numeric) { key = numeric[0]; restAt += numeric[0].length }
    else continue
    keyAt = a
    let j = restAt
    while (j < b && /\s/.test(code[j])) j++
    if (code[j] === ':') entries.push({ key, keyAt, computedIdent, entryStart: a, entryEnd: b, valueStart: j + 1, valueEnd: b })
    else if (code[j] === '(') entries.push({ key, keyAt, computedIdent, method: true, entryStart: a, entryEnd: b, valueStart: restAt, valueEnd: b })
    else if (j >= b) entries.push({ key, keyAt, computedIdent, shorthand: true, entryStart: a, entryEnd: b, valueStart: a, valueEnd: b })
    else if (code[j] === '=') entries.push({ key, keyAt, computedIdent, shorthand: true, entryStart: a, entryEnd: b, valueStart: a, valueEnd: restAt, defaultStart: j + 1, defaultEnd: b })
  }
  bySpan.set(cacheKey, entries)
  return entries
}

const declListCache = new Map()
export function declList(code, topOnly) {
  const cacheKey = `${topOnly ? 'top' : 'all'}:${code.length}`
  let byKey = declListCache.get(code)
  if (byKey?.has(cacheKey)) return byKey.get(cacheKey)
  if (!byKey) {
    if (declListCache.size > 60) declListCache.clear()
    byKey = new Map()
    declListCache.set(code, byKey)
  }
  const depths = new Int32Array(code.length + 1)
  for (let i = 0; i < code.length; i++) {
    depths[i + 1] = depths[i] + ('[{('.includes(code[i]) ? 1 : 0) - ('}])'.includes(code[i]) ? 1 : 0)
  }
  const out = []
  const re = /(?:^|[;\n{}()])[ \t]*(export[ \t]+)?(?:const|let|var)[ \t]+/g
  for (const m of code.matchAll(re)) {
    const depth = depths[m.index + ('}])'.includes(code[m.index]) ? 1 : 0)]
    if (topOnly && depth !== 0) continue
    let i = m.index + m[0].length
    while (i < code.length) {
      while (/\s/.test(code[i] ?? '')) i++
      if (code[i] === '{' || code[i] === '[') {
        const close = matchBracket(code, i)
        if (close < 0) break
        let j = close + 1
        while (/[ \t]/.test(code[j] ?? '')) j++
        if (code[j] !== '=') break
        i = exprEnd(code, j + 1)
      } else {
        const idm = code.slice(i).match(new RegExp(`^${IDENT}`))
        if (!idm) break
        const identAt = i
        i += idm[0].length
        let j = i
        while (/[ \t]/.test(code[j] ?? '')) j++
        if (code[j] !== '=' || code[j + 1] === '=') {
          out.push({ exported: !!m[1], ident: idm[0], identAt, initStart: -1, initEnd: -1, depth })
          i = j
        } else {
          const initEnd = exprEnd(code, j + 1)
          out.push({ exported: !!m[1], ident: idm[0], identAt, initStart: j + 1, initEnd, depth })
          i = initEnd
        }
      }
      let j = i
      while (/[ \t]/.test(code[j] ?? '')) j++
      if (code[j] !== ',') break
      i = j + 1
    }
  }
  byKey.set(cacheKey, out)
  return out
}

export function declOf(code, ident) {
  const all = declList(code, false).filter(d => d.ident === ident && d.initStart >= 0)
  return all.find(d => d.depth === 0) ?? all[0] ?? null
}

const MEMBER_HEAD = IDENT + String.raw`(?:\s*\.\s*` + IDENT + String.raw`|\s*\[\s*['"][A-Za-z_$][\w$]*['"]\s*\])*`
const memberParts = head => [...head.matchAll(new RegExp(IDENT + String.raw`|\[\s*['"]([A-Za-z_$][\w$]*)['"]\s*\]`, 'g'))].map(m => m[1] ?? m[0])

function resolveMember(code, head, seen) {
  const parts = memberParts(head)
  const decl = declOf(code, parts[0])
  if (!decl || seen.has(head)) return null
  seen.add(head)
  let obj = componentObject(code, decl.initStart, seen)
  for (const key of parts.slice(1)) {
    if (!obj) return null
    const entry = topEntries(code, obj.start, obj.end).filter(e => e.key === key).at(-1)
    if (!entry) return null
    obj = componentObject(code, entry.valueStart, seen)
  }
  return obj
}

export function componentObject(code, initStart, seen = new Set()) {
  let i = initStart
  while (/\s/.test(code[i] ?? '')) i++
  if (code[i] === '(') return componentObject(code, i + 1, seen)
  if (code[i] === '{') {
    const end = matchBracket(code, i)
    return end < 0 ? null : { start: i, end }
  }
  const head = code.slice(i).match(new RegExp(`^${IDENT}(?:\\s*\\.\\s*${IDENT})*`))
  if (!head) return null
  const after = i + head[0].length
  if (sigAfter(code, after) === '(') {
    const open = code.indexOf('(', after)
    const close = matchBracket(code, open)
    if (close < 0) return null
    let first = null
    for (let j = open + 1; j < close; j++) {
      if (code[j] !== '{') continue
      const end = matchBracket(code, j)
      if (end < 0 || end > close) continue
      if (objectIsComponent(code, { start: j, end }, new Set(seen))) return { start: j, end }
      first ??= { start: j, end }
      j = end
    }
    const arg = code.slice(open + 1, close).trim().match(new RegExp(`^${IDENT}(?:\\s*\\.\\s*${IDENT})*$`))
    if (arg) return resolveMember(code, arg[0], seen) ?? first
    return first
  }
  if (memberParts(head[0]).length > 1) return resolveMember(code, head[0], seen)
  if (!seen.has(head[0])) {
    seen.add(head[0])
    const decl = declOf(code, head[0])
    if (decl) return componentObject(code, decl.initStart, seen)
  }
  return null
}

const COMPONENT_KEYS = ['template', 'render', 'setup', 'extends', 'mixins']

function componentKeys(code, obj, seen, consts) {
  const alive = new Map()
  for (const entry of topEntries(code, obj.start, obj.end, consts)) {
    if (entry.spread) {
      const [a, b] = trimSpan(code, entry.valueStart, entry.valueEnd)
      const head = code.slice(a, b).match(new RegExp(`^${MEMBER_HEAD}$`))
      if (!head || seen.has(head[0])) continue
      const inner = memberParts(head[0]).length > 1 ? resolveMember(code, head[0], new Set(seen)) : (() => {
        const decl = declOf(code, head[0])
        return decl ? componentObject(code, decl.initStart, new Set(seen)) : null
      })()
      if (!inner) continue
      for (const e of topEntries(code, inner.start, inner.end, consts)) if (e.key) alive.delete(e.key)
      for (const key of componentKeys(code, inner, new Set([...seen, head[0]]), consts)) alive.set(key, true)
      continue
    }
    if (!COMPONENT_KEYS.includes(entry.key)) continue
    const value = code.slice(entry.valueStart, entry.valueEnd).trim()
    if (/^(?:undefined|null|void\b)/.test(value)) alive.delete(entry.key)
    else alive.set(entry.key, true)
  }
  return new Set(alive.keys())
}

export function objectIsComponent(code, obj, seen = new Set(), consts = new Map()) {
  return componentKeys(code, obj, seen, consts).size > 0
}

export function resolveSpec(importer, spec) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null
  const joined = path.posix.normalize(path.posix.join(path.posix.dirname(importer), spec))
  return /\.(mjs|js)$/.test(joined) ? joined : `${joined}.mjs`
}

export function literalObject(code, start, end, ctx, seen = new Set()) {
  let [a, b] = trimSpan(code, start, end)
  while (code[a] === '(' && matchBracket(code, a) === b - 1) [a, b] = trimSpan(code, a + 1, b - 1)
  if (code[a] === '{' && matchBracket(code, a) === b - 1) return { start: a, end: b - 1 }
  return componentObject(code, a, new Set(seen))
}

export function literalArray(code, start, end, ctx, seen = new Set()) {
  let [a, b] = trimSpan(code, start, end)
  while (code[a] === '(' && matchBracket(code, a) === b - 1) [a, b] = trimSpan(code, a + 1, b - 1)
  if (code[a] === '[' && matchBracket(code, a) === b - 1) return { start: a, end: b - 1 }
  const head = code.slice(a, b).match(new RegExp(`^${IDENT}$`))
  if (head && !seen.has(head[0])) {
    seen.add(head[0])
    const decl = declOf(code, head[0])
    if (decl) return literalArray(code, decl.initStart, decl.initEnd, ctx, seen)
  }
  const call = code.slice(a, b).match(new RegExp(`^${IDENT}(?:\\s*\\.\\s*${IDENT})*\\s*\\(`))
  if (call) {
    const open = code.indexOf('(', a)
    const close = matchBracket(code, open)
    if (close === b - 1) {
      for (const [s, e] of splitTop(code, open + 1, close)) {
        const arr = literalArray(code, s, e, ctx, seen)
        if (arr) return arr
      }
    }
  }
  return null
}

export function valueAtPath(code, start, end, path, ctx) {
  let current = [start, end]
  for (const step of path) {
    if (step === '*rest') return { rest: true, span: current }
    if (typeof step === 'number') {
      const arr = literalArray(code, current[0], current[1], ctx)
      if (!arr) return { unknown: true, span: current }
      const items = splitTop(code, arr.start + 1, arr.end)
      if (step >= items.length) return { missing: true }
      const [a, b] = trimSpan(code, items[step][0], items[step][1])
      if (a >= b || code.slice(a, b) === 'undefined') return { missing: true }
      current = [a, b]
    } else {
      const obj = literalObject(code, current[0], current[1], ctx)
      if (!obj) return { unknown: true, span: current }
      const entries = topEntries(code, obj.start, obj.end, ctx.consts)
      const entry = entries.filter(e => e.key === step).at(-1)
      if (!entry) {
        if (entries.some(e => e.spread)) return { unknown: true, span: current }
        return { missing: true }
      }
      if (entry.shorthand) current = [entry.valueStart, entry.valueEnd]
      else if (entry.method) current = [entry.entryStart, entry.entryEnd]
      else {
        const [a, b] = trimSpan(code, entry.valueStart, entry.valueEnd)
        if (code.slice(a, b) === 'undefined') return { missing: true }
        current = [a, b]
      }
    }
  }
  return { span: current }
}

