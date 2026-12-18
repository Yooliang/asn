import path from 'node:path'
import { exportedDecls } from './dup-exports-scan.mjs'

const REGEX_AFTER = '(,=:[!&|?{};+-*%<>~^'
export const IDENT = '[A-Za-z_$][\\w$]*'

export function strip(text, keepStrings) {
  const out = []
  let prev = ''
  let i = 0
  const blank = (from, to) => { for (let k = from; k < to; k++) out.push(text[k] === '\n' ? '\n' : ' ') }
  while (i < text.length) {
    const c = text[i]
    const next = text[i + 1] ?? ''
    if (c === '/' && next === '/') {
      let j = i
      while (j < text.length && text[j] !== '\n') j++
      blank(i, j); i = j
    } else if (c === '/' && next === '*') {
      let j = text.indexOf('*/', i + 2)
      j = j < 0 ? text.length : j + 2
      blank(i, j); i = j
    } else if (c === "'" || c === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1
      if (text[j] === c) j++
      const inner = text.slice(i + 1, j - 1)
      const keyLike = /^[A-Za-z_$][\w$]*$/.test(inner) && (sigAfter(text, j) === ':' || prev === '[')
      if (keepStrings || keyLike) out.push(text.slice(i, j))
      else blank(i, j)
      i = j; prev = 'x'
    } else if (c === '`') {
      let j = i + 1
      out.push(' ')
      while (j < text.length && text[j] !== '`') {
        if (text[j] === '\\') { blank(j, j + 2); j += 2 } else if (text[j] === '$' && text[j + 1] === '{') {
          out.push('  ')
          let depth = 1
          j += 2
          const start = j
          while (j < text.length && depth > 0) {
            if (text[j] === '{') depth++
            else if (text[j] === '}') depth--
            if (depth > 0) j++
          }
          out.push(strip(text.slice(start, j), keepStrings))
          out.push(' ')
          j++
        } else { out.push(text[j] === '\n' ? '\n' : ' '); j++ }
      }
      out.push(' ')
      i = j + 1; prev = 'x'
    } else if (c === '/' && REGEX_AFTER.includes(prev)) {
      let j = i + 1
      let inClass = false
      while (j < text.length && text[j] !== '\n') {
        if (text[j] === '\\') j++
        else if (text[j] === '[') inClass = true
        else if (text[j] === ']') inClass = false
        else if (text[j] === '/' && !inClass) { j++; break }
        j++
      }
      while (j < text.length && /[a-z]/.test(text[j])) j++
      blank(i, j); i = j; prev = 'x'
    } else {
      out.push(c)
      if (!/\s/.test(c)) prev = /[\w$]/.test(c) ? 'x' : c
      i++
    }
  }
  return out.join('')
}

export const sigBefore = (code, i) => { for (let k = i - 1; k >= 0; k--) if (!/\s/.test(code[k])) return code[k]; return '' }
export const sigAfter = (code, i) => { for (let k = i; k < code.length; k++) if (!/\s/.test(code[k])) return code[k]; return '' }
export const inSpans = (spans, i) => spans.some(([a, b]) => i >= a && i < b)

export function matchBracket(code, open) {
  const pairs = { '{': '}', '[': ']', '(': ')' }
  const stack = [pairs[code[open]]]
  for (let i = open + 1; i < code.length; i++) {
    const c = code[i]
    if (pairs[c]) stack.push(pairs[c])
    else if (c === stack[stack.length - 1]) { stack.pop(); if (!stack.length) return i }
    else if ('}])'.includes(c)) return -1
  }
  return -1
}

export function topEntries(code, start, end) {
  const entries = []
  let depth = 0
  let i = start + 1
  while (i < end) {
    const c = code[i]
    if (depth === 0 && /[A-Za-z_$'"\[]/.test(c) && '{,'.includes(sigBefore(code, i))) {
      const m = code.slice(i, end).match(new RegExp(`^(?:${IDENT}|['"](${IDENT})['"]|\\[\\s*['"](${IDENT})['"]\\s*\\])`))
      if (!m) { i++; continue }
      const key = m[1] ?? m[2] ?? m[0]
      const after = i + m[0].length
      const next = sigAfter(code, after)
      if (next === ':') {
        const colon = code.indexOf(':', after)
        let d = 0
        let j = colon + 1
        for (; j < end; j++) {
          if ('([{'.includes(code[j])) d++
          else if (')]}'.includes(code[j])) { if (d === 0) break; d-- }
          else if (code[j] === ',' && d === 0) break
        }
        entries.push({ key, valueStart: colon + 1, valueEnd: j })
        i = j
        continue
      }
      if (next === ',' || next === '}' || next === '(') entries.push({ key, valueStart: i, valueEnd: after })
      i = after
      continue
    }
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    i++
  }
  return entries
}

export function declList(code, topOnly) {
  const out = []
  const re = topOnly
    ? /(?:^|\n)(export[ \t]+)?(?:const|let|var)[ \t]+/g
    : /(?:^|\n)[ \t]*(export[ \t]+)?(?:const|let|var)[ \t]+/g
  for (const m of code.matchAll(re)) {
    let i = m.index + m[0].length
    while (i < code.length) {
      const idm = code.slice(i).match(new RegExp(`^${IDENT}`))
      if (!idm) break
      const identAt = i
      i += idm[0].length
      let j = i
      while (/[ \t]/.test(code[j] ?? '')) j++
      if (code[j] !== '=') { out.push({ exported: !!m[1], ident: idm[0], identAt, initStart: -1 }); break }
      out.push({ exported: !!m[1], ident: idm[0], identAt, initStart: j + 1 })
      let depth = 0
      let prev = '='
      i = j + 1
      let more = false
      while (i < code.length) {
        const c = code[i]
        if ('([{'.includes(c)) depth++
        else if (')]}'.includes(c)) { if (depth === 0) break; depth-- }
        else if (depth === 0 && c === ',') { more = true; i++; break }
        else if (depth === 0 && c === ';') break
        else if (depth === 0 && c === '\n' && !',=+-*/%&|?:<>'.includes(prev) && !',.?:|&'.includes(sigAfter(code, i))) break
        if (!/\s/.test(c)) prev = /[\w$]/.test(c) ? 'x' : c
        i++
      }
      if (!more) break
      while (/\s/.test(code[i] ?? '')) i++
    }
  }
  return out
}

export function declOf(code, ident) {
  return declList(code, false).find(d => d.ident === ident && d.initStart >= 0) ?? null
}

function resolveMember(code, head, seen) {
  const parts = head.split('.').map(x => x.trim())
  const decl = declOf(code, parts[0])
  if (!decl || seen.has(head)) return null
  seen.add(head)
  let obj = componentObject(code, decl.initStart, seen)
  for (const key of parts.slice(1)) {
    if (!obj) return null
    const entry = topEntries(code, obj.start, obj.end).find(e => e.key === key)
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
  if (head[0].includes('.')) return resolveMember(code, head[0], seen)
  if (!seen.has(head[0])) {
    seen.add(head[0])
    const decl = declOf(code, head[0])
    if (decl) return componentObject(code, decl.initStart, seen)
  }
  return null
}

export function objectIsComponent(code, obj, seen = new Set()) {
  const keys = topEntries(code, obj.start, obj.end).map(e => e.key)
  if (keys.some(k => ['template', 'render', 'setup'].includes(k))) return true
  let depth = 0
  for (let i = obj.start + 1; i < obj.end; i++) {
    const c = code[i]
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    else if (depth === 0 && code.startsWith('...', i)) {
      const m = code.slice(i + 3, obj.end).match(new RegExp(`^\\s*(${IDENT})`))
      if (!m || seen.has(m[1])) continue
      seen.add(m[1])
      const decl = declOf(code, m[1])
      const inner = decl && componentObject(code, decl.initStart, seen)
      if (inner && objectIsComponent(code, inner, seen)) return true
    }
  }
  return false
}

export function componentNames(text) {
  const code = strip(text, false)
  const names = new Set()
  for (const decl of exportedDecls(text)) {
    const local = declOf(code, decl.local)
    if (!local) continue
    const obj = componentObject(code, local.initStart)
    if (!obj) continue
    if (objectIsComponent(code, obj)) names.add(decl.name)
  }
  return names
}

export function resolveSpec(importer, spec) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null
  const joined = path.posix.normalize(path.posix.join(path.posix.dirname(importer), spec))
  return /\.(mjs|js)$/.test(joined) ? joined : `${joined}.mjs`
}

export function plainRegistrySpan(code, initStart) {
  let i = initStart
  while (/\s/.test(code[i] ?? '')) i++
  let body = null
  let end = -1
  if (code[i] === '{' || code[i] === '[') {
    const close = matchBracket(code, i)
    if (close < 0) return null
    end = close + 1
    body = code.slice(i, end)
  } else {
    const freeze = code.slice(i).match(/^Object\s*\.\s*(?:freeze|seal)\s*\(/)
    if (freeze) {
      const open = i + freeze[0].length - 1
      const close = matchBracket(code, open)
      if (close < 0) return null
      end = close + 1
      body = code.slice(open + 1, close)
    } else {
      const member = code.slice(i).match(new RegExp(`^${IDENT}(?:\\s*\\??\\.\\s*${IDENT})?`))
      if (!member) return null
      end = i + member[0].length
      if (!';,\n'.includes(sigAfter(code, end)) && sigAfter(code, end) !== '') return null
      body = member[0]
    }
  }
  if (!/^[\w$\s,:\[\]{}().+\-*/%<>=!&|?~^]+$/.test(body)) return null
  if (/\b(?:template|components|function|class|new|return|typeof|instanceof|in|of)\b/.test(body)) return null
  if (/[()]/.test(body)) return null
  return [i, end]
}

