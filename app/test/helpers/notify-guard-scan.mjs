import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const APP = fileURLToPath(new URL('../../', import.meta.url))
export const UI = path.join(APP, 'ui')
const rel = p => path.relative(APP, p).split(path.sep).join('/')

export const UNDERLYING = ['ui/lib/status/bar-status.mjs', 'ui/lib/notice/banner-host.mjs', 'ui/lib/notice/notice-d-store.mjs']
const ALLOWED = new Set(['ui/lib/notice/notify-sinks.mjs', 'ui/lib/notice/notify.mjs', 'ui/lib/notice/banner-host.mjs', 'ui/lib/notice/message-table.mjs', 'ui/lib/notice/notice-d-store.mjs'])
export const TOAST_CALL = 'windowApi.showToast'

export function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const { name: fileName } = e
    if (fileName === 'vendor' || fileName === 'node_modules') continue
    const p = path.join(dir, fileName)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(mjs|js)$/.test(fileName)) out.push(p)
  }
  return out
}

export function importsOf(src) {
  return [...src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)['"`]([^'"`]+)['"`]/g)].map(m => m[1])
}

export const DRAWING = {
  'ui/lib/status/bar-status.mjs': new Set(['createBarStatus', 'barRecordEntry', 'barView']),
  'ui/lib/notice/banner-host.mjs': new Set(['createBannerHost', 'bannerHost', 'AsnBannerHost']),
  'ui/lib/notice/notice-d-store.mjs': new Set(['createNoticeDStore', 'D_KEY']),
}

export const PASS_THROUGH = {
  'ui/lib/status/bar-status.mjs': new Set(['BAR_PRIORITY_MIN', 'BAR_PRIORITY_MAX', 'BAR_PRIORITY', 'BAR_SECONDS_DEFAULT', 'failHoldMs', 'BAR_LONG_CHARS', 'BAR_RECORD_MAX_CHARS', 'clipRecord', 'BAR_TONES', 'isLongText', 'wantsRecord', 'barTextParts', 'normalizePriority', 'normalizeSeconds']),
  'ui/lib/notice/banner-host.mjs': new Set(['bannerCloseText', 'bannerKind']),
  'ui/lib/notice/notice-d-store.mjs': new Set(['D_KEEP_MS', 'D_MAX', 'pruneEntries', 'readEntries']),
}

const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'delete', 'void', 'in', 'instanceof', 'new', 'yield', 'await', 'else', 'do', 'of', 'throw', 'default', 'extends'])
const IDENT = String.raw`[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*`
const IDENT_RE = new RegExp(`^${IDENT}`, 'u')
const EXPORT_AT = String.raw`(?:^|(?<=[;{}]))[ \t]*export`
const CONTINUES_AFTER_WORD = new Set(['instanceof', 'in', 'typeof', 'void', 'delete', 'new', 'await', 'yield'])

function regexAllowed(prevChar, prevWord) {
  if (prevWord) return REGEX_AFTER_WORD.has(prevWord)
  return prevChar === '' || '([{,;:=!&|?+-*%<>^~'.includes(prevChar)
}

function stripComments(src) {
  let out = ''
  let quote = null
  let inRegex = false
  let regexClass = false
  const templateDepths = []
  let prevChar = ''
  let prevWord = ''
  let separated = false
  let dotRun = 0
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    const next = src[i + 1] ?? ''
    if (quote) {
      out += c
      if (c === '\\') {
        if (next) { out += next; i++ }
        continue
      }
      if (quote === '`' && c === '$' && next === '{') {
        out += next
        i++
        templateDepths.push(0)
        quote = null
        prevChar = '{'
        prevWord = ''
        separated = false
        continue
      }
      if (c === quote) { quote = null; prevChar = 'x'; prevWord = ''; separated = false }
      continue
    }
    if (inRegex) {
      out += c
      if (c === '\\') {
        if (next) { out += next; i++ }
        continue
      }
      if (c === '[') regexClass = true
      else if (c === ']') regexClass = false
      else if (c === '/' && !regexClass) { inRegex = false; prevChar = 'x'; prevWord = ''; separated = false }
      else if (c === '\n') inRegex = false
      continue
    }
    if (c === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++
      i--
      continue
    }
    if (c === '/' && next === '*') {
      out += ' '
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n'
        i++
      }
      i++
      separated = true
      continue
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; out += c; dotRun = 0; continue }
    if (c === '/' && (dotRun >= 3 || regexAllowed(prevChar, prevWord))) { inRegex = true; regexClass = false; out += c; dotRun = 0; continue }
    if (c === '{' && templateDepths.length) templateDepths[templateDepths.length - 1]++
    if (c === '}' && templateDepths.length) {
      if (templateDepths[templateDepths.length - 1] === 0) {
        templateDepths.pop()
        quote = '`'
        out += c
        prevChar = 'x'
        prevWord = ''
        separated = false
        dotRun = 0
        continue
      }
      templateDepths[templateDepths.length - 1]--
    }
    out += c
    if (/[\w$]/.test(c) || c.charCodeAt(0) > 127) {
      if (separated) prevWord = ''
      prevWord += c
      prevChar = 'x'
      separated = false
      dotRun = 0
    } else if (/\s/.test(c)) {
      separated = true
      dotRun = 0
    } else {
      if ((c === '+' || c === '-') && prevChar === c && !separated) prevChar = 'x'
      else prevChar = c
      prevWord = ''
      separated = false
      dotRun = c === '.' ? dotRun + 1 : 0
    }
  }
  return out
}

function splitClause(inner) {
  const parts = []
  let quote = null
  let start = 0
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = null
    } else if (c === "'" || c === '"') quote = c
    else if (c === ',') { parts.push(inner.slice(start, i)); start = i + 1 }
  }
  parts.push(inner.slice(start))
  return parts
}

function namedParts(part) {
  const m = new RegExp(String.raw`^\s*(?:(["'])([\s\S]*?)\1|(${IDENT}))(?:\s*\bas\b\s*(?:(["'])([\s\S]*?)\4|(${IDENT})))?\s*$`, 'u').exec(part)
  if (!m) return [part.trim().replace(/^['"`]|['"`]$/g, '')]
  const first = m[2] ?? m[3]
  const second = m[5] ?? m[6]
  return second === undefined ? [first] : [first, second]
}

function skipQuoted(src, start) {
  const quote = src[start]
  let i = start + 1
  while (i < src.length) {
    const c = src[i]
    if (c === '\\') { i += 2; continue }
    if (quote === '`' && c === '$' && src[i + 1] === '{') {
      i += 2
      while (i < src.length) {
        i = expressionEnd(src, i)
        if (src[i] === ',') { i++; continue }
        break
      }
      if (src[i] === '}') i++
      continue
    }
    i++
    if (c === quote) break
    if (quote !== '`' && c === '\n') break
  }
  return i
}

function expressionEnd(src, start) {
  let i = start
  let depth = 0
  let prevChar = '='
  let prevWord = ''
  let separated = false
  let dotRun = 0
  while (i < src.length) {
    const c = src[i]
    if (c === "'" || c === '"' || c === '`') { i = skipQuoted(src, i); prevChar = 'x'; prevWord = ''; separated = false; dotRun = 0; continue }
    if (c === '/' && (dotRun >= 3 || regexAllowed(prevChar, prevWord))) {
      i++
      let regexClass = false
      while (i < src.length && src[i] !== '\n') {
        if (src[i] === '\\') { i += 2; continue }
        if (src[i] === '[') regexClass = true
        else if (src[i] === ']') regexClass = false
        else if (src[i] === '/' && !regexClass) { i++; break }
        i++
      }
      while (/[\w$]/.test(src[i] ?? '')) i++
      prevChar = 'x'
      prevWord = ''
      separated = false
      dotRun = 0
      continue
    }
    if (depth === 0 && (c === ',' || c === ';' || c === ')' || c === ']' || c === '}')) return i
    if (depth === 0 && c === '\n') {
      let j = i + 1
      while (j < src.length && /\s/.test(src[j])) j++
      const ahead = src[j] ?? ''
      const aheadWord = /^[\w$]+/.exec(src.slice(j))?.[0] ?? ''
      const continues = CONTINUES_AFTER_WORD.has(prevWord) || (prevChar !== 'x' && '+-*/%&|^?:<>=!.,([{'.includes(prevChar)) || '.([`+-*/%&|^?:<>='.includes(ahead) || aheadWord === 'instanceof' || aheadWord === 'in'
      if (!continues) return i
      i++
      separated = true
      continue
    }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    i++
    if (/[\w$]/.test(c) || c.charCodeAt(0) > 127) {
      if (separated) prevWord = ''
      prevWord += c
      prevChar = 'x'
      separated = false
      dotRun = 0
    } else if (/\s/.test(c)) {
      separated = true
      dotRun = 0
    } else {
      if ((c === '+' || c === '-') && prevChar === c && !separated) prevChar = 'x'
      else prevChar = c
      prevWord = ''
      separated = false
      dotRun = c === '.' ? dotRun + 1 : 0
    }
  }
  return i
}

function patternNames(src, start) {
  const found = []
  let i = start
  const skipWs = () => { while (i < src.length && /\s/.test(src[i])) i++ }
  const parsePattern = () => {
    skipWs()
    if (src[i] === '{' || src[i] === '[') {
      const closer = src[i] === '{' ? '}' : ']'
      i++
      while (i < src.length) {
        const before = i
        skipWs()
        if (src[i] === closer) { i++; return }
        if (src[i] === ',') { i++; continue }
        if (src.startsWith('...', i)) { i += 3; parsePattern() }
        else if (closer === '}') {
          if (src[i] === "'" || src[i] === '"') {
            i = skipQuoted(src, i)
            skipWs()
            if (src[i] === ':') i++
            parsePattern()
          } else if (src[i] === '[') {
            i++
            while (i < src.length) {
              i = expressionEnd(src, i)
              if (src[i] === ',') { i++; continue }
              break
            }
            if (src[i] === ']') i++
            skipWs()
            if (src[i] === ':') i++
            parsePattern()
          } else {
            const prop = IDENT_RE.exec(src.slice(i))?.[0] ?? ''
            if (prop) {
              i += prop.length
              skipWs()
              if (src[i] === ':') { i++; parsePattern() }
              else found.push(prop)
            } else {
              const key = /^[^\s:,=}\]]+/.exec(src.slice(i))?.[0] ?? ''
              i += key.length
              skipWs()
              if (src[i] === ':') { i++; parsePattern() }
            }
          }
        } else parsePattern()
        skipWs()
        if (src[i] === '=') { i++; i = expressionEnd(src, i) }
        skipWs()
        if (src[i] === ',') i++
        if (i === before) i++
      }
      return
    }
    const bound = IDENT_RE.exec(src.slice(i))?.[0] ?? ''
    if (bound) { found.push(bound); i += bound.length }
  }
  parsePattern()
  return [found, i]
}

function declaratorNames(src, start) {
  const found = []
  let i = start
  while (i < src.length) {
    while (i < src.length && /\s/.test(src[i])) i++
    if (src[i] === '{' || src[i] === '[') {
      const [bound, end] = patternNames(src, i)
      found.push(...bound)
      i = end
    } else {
      const bound = IDENT_RE.exec(src.slice(i))?.[0] ?? ''
      if (!bound) break
      found.push(bound)
      i += bound.length
    }
    while (i < src.length && /[ \t]/.test(src[i])) i++
    if (src[i] === '=') { i++; i = expressionEnd(src, i) }
    while (i < src.length && /\s/.test(src[i])) i++
    if (src[i] !== ',') break
    i++
  }
  return found
}

export function underlyingExports(src) {
  const clean = stripComments(src)
  const entries = []
  let seq = 0
  const add = (at, shown) => { if (shown) entries.push([at, seq++, shown]) }
  for (const m of clean.matchAll(new RegExp(String.raw`${EXPORT_AT}\s+(?:async\s+)?(?:function\*?\s*|class\s+)(${IDENT})`, 'gmu'))) add(m.index, m[1])
  for (const m of clean.matchAll(new RegExp(String.raw`${EXPORT_AT}\s+(?:const|let|var)\s+`, 'gm'))) for (const shown of declaratorNames(clean, m.index + m[0].length)) add(m.index, shown)
  for (const m of clean.matchAll(new RegExp(String.raw`${EXPORT_AT}\s*\{([^}]*)\}`, 'gm'))) {
    for (const part of splitClause(m[1])) add(m.index, namedParts(part).at(-1))
  }
  const fallback = new RegExp(String.raw`${EXPORT_AT}\s+default\b`, 'm').exec(clean)
  if (fallback) add(fallback.index, 'default')
  const star = new RegExp(String.raw`${EXPORT_AT}\s*\*`, 'm').exec(clean)
  if (star) add(star.index, '*')
  return entries.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(e => e[2])
}

export function unclassifiedExports(src, targetPath) {
  return underlyingExports(src).filter(n => !DRAWING[targetPath].has(n) && !PASS_THROUGH[targetPath].has(n))
}

export function bypassImports(src, fromDir, targetPath) {
  const drawing = DRAWING[targetPath]
  if (!drawing) return false
  const hits = spec => spec.startsWith('.') && rel(path.resolve(fromDir, spec)) === targetPath
  const clean = stripComments(src)
  for (const m of clean.matchAll(new RegExp(String.raw`\b(?:import|export)\s*(\{[^}]*\}|\*(?:\s*as\s*${IDENT})?|${IDENT}(?:\s*,\s*(?:\{[^}]*\}|\*\s*as\s*${IDENT}))?)\s*from\s*['"\x60]([^'"\x60]+)['"\x60]`, 'gu'))) {
    if (!hits(m[2])) continue
    const named = /^\{([\s\S]*)\}$/.exec(m[1].trim())
    if (!named) return true
    const names = splitClause(named[1]).map(s => namedParts(s)[0]).filter(Boolean)
    if (names.some(n => drawing.has(n))) return true
  }
  for (const m of clean.matchAll(/\bimport\s*(?:\(\s*)?['"`]([^'"`]+)['"`]/g)) {
    if (hits(m[1])) return true
  }
  return false
}

export function scanBypass(files, read = f => fs.readFileSync(f, 'utf8')) {
  const found = Object.fromEntries([...UNDERLYING, TOAST_CALL].map(k => [k, []]))
  for (const f of files) {
    const r = rel(f)
    const src = read(f)
    const clean = stripComments(src)
    for (const spec of importsOf(clean)) {
      if (!spec.startsWith('.')) continue
      const target = rel(path.resolve(path.dirname(f), spec))
      if (UNDERLYING.includes(target) && !ALLOWED.has(r) && bypassImports(clean, path.dirname(f), target)) found[target].push(r)
    }
    if (src.includes(TOAST_CALL + '(') && !ALLOWED.has(r)) found[TOAST_CALL].push(r)
  }
  for (const k of Object.keys(found)) found[k] = [...new Set(found[k])].sort()
  return found
}

const CHAT_DIRS = ['ui/lib/chat/', 'ui/lib/usage/']

function callArgs(src, open) {
  const args = []
  let depth = 0, start = open + 1, quote = null
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = null
      continue
    }
    if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') {
      if (--depth === 0) { args.push(src.slice(start, i)); return args }
    } else if (c === ',' && depth === 1) { args.push(src.slice(start, i)); start = i + 1 }
  }
  return args
}

function keyStrings(expr, src) {
  const keys = []
  for (const m of expr.matchAll(/(^|[(?:]|\?\?|\|\||&&)\s*['"]([^'"]+)['"]/g)) keys.push(m[2])
  for (const m of expr.matchAll(/(^|[(?:]|\?\?|\|\||&&)\s*([A-Za-z_$][\w$]*)\s*(?=\[|\)|$|\?\?|\|\||&&)/g)) {
    const def = new RegExp(`\\bconst\\s+${m[2]}\\s*=\\s*`).exec(src)
    if (!def) continue
    let depth = 0, quote = null, end = src.length
    for (let i = def.index + def[0].length; i < src.length; i++) {
      const c = src[i]
      if (quote) {
        if (c === '\\') i++
        else if (c === quote) quote = null
        continue
      }
      if (c === "'" || c === '"' || c === '`') quote = c
      else if (c === '(' || c === '[' || c === '{') depth++
      else if (c === ')' || c === ']' || c === '}') depth--
      else if ((c === ';' || c === '\n') && depth === 0) { end = i; break }
    }
    for (const s of src.slice(def.index + def[0].length, end).matchAll(/['"]([^'"]+)['"]/g)) keys.push(s[1])
  }
  return keys
}

export function scanNotifyKeys(files, read = f => fs.readFileSync(f, 'utf8')) {
  const used = new Map()
  const add = (k, f) => used.set(k, [...(used.get(k) ?? []), rel(f)])
  for (const f of files) {
    const src = read(f)
    for (const m of src.matchAll(/\btableRecordRow\s*\(/g)) {
      const [first] = callArgs(src, m.index + m[0].length - 1)
      if (first !== undefined) for (const k of keyStrings(first, src)) add(k, f)
    }
    const chat = CHAT_DIRS.some(d => rel(f).startsWith(d))
    const imports = importsOf(src).some(s => /notice\/(?:notify|banner-bind)\.mjs$|^\.\/(?:notify|banner-bind)\.mjs$/.test(s))
    if (!imports && !chat) continue
    const names = chat ? '(?:notify|tell|untell)' : 'notify'
    for (const m of src.matchAll(new RegExp(`\\b${names}\\s*\\(`, 'g'))) {
      const [first] = callArgs(src, m.index + m[0].length - 1)
      if (first !== undefined) for (const k of keyStrings(first, src)) add(k, f)
    }
    for (const m of src.matchAll(/\bbindBanner\s*\(/g)) {
      const [, second] = callArgs(src, m.index + m[0].length - 1)
      if (second !== undefined) for (const k of keyStrings(second, src)) add(k, f)
    }
  }
  return used
}

const SYS_ROWS = new Set(['ui/lib/status/bar-status.mjs'])
const ROW_BUILDERS = new Set(['ui/lib/status/bar-status.mjs', 'ui/lib/notice/notify-sinks.mjs'])

export function scanRecordRows(files, read = f => fs.readFileSync(f, 'utf8')) {
  return files.flatMap(f => {
    const r = rel(f)
    const src = read(f).replace(/(^|\s)\/\/.*$/gm, '$1')
    return [
      ...(!SYS_ROWS.has(r) && /\bk:\s*['"]sys['"]/.test(src) ? [`${r} 直接寫系統小字`] : []),
      ...(!ROW_BUILDERS.has(r) && /\bbarRecordEntry\b/.test(src) ? [`${r} 直接組記錄行`] : []),
    ]
  })
}
