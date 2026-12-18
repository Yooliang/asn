import path from 'node:path'
import { exportedNames, exportedDecls } from './dup-exports-scan.mjs'

export const SETTING_PARTS = 'ui/parts/setting-parts.mjs'
const REGEX_AFTER = '(,=:[!&|?{};+-*%<>~^'
const IDENT = '[A-Za-z_$][\\w$]*'

function strip(text, keepStrings) {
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
      if (keepStrings) out.push(text.slice(i, j))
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

const sigBefore = (code, i) => { for (let k = i - 1; k >= 0; k--) if (!/\s/.test(code[k])) return code[k]; return '' }
const sigAfter = (code, i) => { for (let k = i; k < code.length; k++) if (!/\s/.test(code[k])) return code[k]; return '' }
const inSpans = (spans, i) => spans.some(([a, b]) => i >= a && i < b)

function matchBracket(code, open) {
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

function topEntries(code, start, end) {
  const entries = []
  let depth = 0
  let i = start + 1
  while (i < end) {
    const c = code[i]
    if ('([{'.includes(c)) { depth++; i++; continue }
    if (')]}'.includes(c)) { depth--; i++; continue }
    if (depth === 0 && /[A-Za-z_$]/.test(c) && '{,'.includes(sigBefore(code, i))) {
      const m = code.slice(i, end).match(new RegExp(`^${IDENT}`))
      const key = m[0]
      const after = i + key.length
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
    i++
  }
  return entries
}

function declOf(code, name) {
  const m = code.match(new RegExp(`(?:^|\\n)[ \\t]*(export[ \\t]+)?(?:const|let|var)[ \\t]+(${name})[ \\t]*=[ \\t]*`))
  if (!m) return null
  const nameAt = m.index + m[0].indexOf(name, m[0].search(/(?:const|let|var)/))
  return { exported: !!m[1], nameAt, initStart: m.index + m[0].length }
}

function componentObject(code, initStart, seen = new Set()) {
  let i = initStart
  while (/\s/.test(code[i] ?? '')) i++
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
      const keys = topEntries(code, j, end).map(e => e.key)
      if (keys.some(k => ['template', 'render', 'setup'].includes(k))) return { start: j, end }
      first ??= { start: j, end }
      j = end
    }
    return first
  }
  if (!head[0].includes('.') && !seen.has(head[0])) {
    seen.add(head[0])
    const decl = declOf(code, head[0])
    if (decl) return componentObject(code, decl.initStart, seen)
  }
  return null
}

function componentNames(text) {
  const code = strip(text, false)
  const names = new Set()
  for (const decl of exportedDecls(text)) {
    const local = declOf(code, decl.local)
    if (!local) continue
    const obj = componentObject(code, local.initStart)
    if (!obj) continue
    const keys = topEntries(code, obj.start, obj.end).map(e => e.key)
    if (keys.some(k => ['template', 'render', 'setup'].includes(k))) names.add(decl.name)
  }
  return names
}

function resolveSpec(importer, spec) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null
  const joined = path.posix.normalize(path.posix.join(path.posix.dirname(importer), spec))
  return /\.(mjs|js)$/.test(joined) ? joined : `${joined}.mjs`
}

function plainRegistrySpan(code, initStart) {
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

function parseFile(file, text) {
  const code = strip(text, false)
  const withStrings = strip(text, true)
  const importSpans = []
  const exportSpans = []
  const imports = []
  const namespaces = []
  for (const m of withStrings.matchAll(/(?:^|\n)\s*import\s+([^'";]+?)\s+from\s+['"]([^'"]+)['"]/g)) {
    importSpans.push([m.index, m.index + m[0].length])
    const target = resolveSpec(file, m[2])
    if (!target || target === file) continue
    const clause = m[1]
    const ns = clause.match(new RegExp(`\\*\\s+as\\s+(${IDENT})`))
    if (ns) namespaces.push({ target, local: ns[1] })
    const named = clause.match(/\{([^}]*)\}/)
    if (named) {
      for (const part of named[1].split(',')) {
        const bits = part.trim().split(/\s+as\s+/)
        if (bits[0]) imports.push({ target, imported: bits[0], local: bits[1] ?? bits[0] })
      }
    }
    const rest = clause.replace(/\{[^}]*\}/, '').replace(new RegExp(`\\*\\s+as\\s+${IDENT}`), '').replace(/,/g, ' ').trim()
    if (new RegExp(`^${IDENT}$`).test(rest)) imports.push({ target, imported: 'default', local: rest })
  }
  for (const m of withStrings.matchAll(/export\s*\{[^}]*\}(\s*from\s*['"][^'"]*['"])?/g)) exportSpans.push([m.index, m.index + m[0].length])
  for (const m of withStrings.matchAll(/export\s*\*(\s+as\s+[A-Za-z_$][\w$]*)?\s+from\s*['"][^'"]*['"]/g)) exportSpans.push([m.index, m.index + m[0].length])
  const tokens = []
  for (const m of code.matchAll(new RegExp(IDENT, 'g'))) {
    const at = m.index
    const prev = sigBefore(code, at)
    const next = sigAfter(code, at + m[0].length)
    const spread = /\.\.\.\s*$/.test(code.slice(Math.max(0, at - 8), at))
    const value = !inSpans(importSpans, at) && !inSpans(exportSpans, at)
      && (prev !== '.' || spread)
      && !(next === ':' && '{,'.includes(prev))
      && !(next === '(' && '{,'.includes(prev))
    tokens.push({ name: m[0], at, value })
  }
  const registries = []
  for (const m of code.matchAll(new RegExp(`(?:^|\\n)[ \\t]*(export[ \\t]+)?(?:const|let|var)[ \\t]+(${IDENT})[ \\t]*=[ \\t]*`, 'g'))) {
    const span = plainRegistrySpan(code, m.index + m[0].length)
    if (!span) continue
    const nameAt = m.index + m[0].lastIndexOf(m[2])
    registries.push({ name: m[2], exported: !!m[1], nameAt, span, members: [], liveLocal: false, liveExternal: false })
  }
  for (const m of code.matchAll(new RegExp(`(?:^|\\n)[ \\t]*(export[ \\t]+)?(?:const|let|var)[ \\t]*([\\{\\[][\\s\\S]*?[\\}\\]])[ \\t]*=[ \\t]*`, 'g'))) {
    const span = plainRegistrySpan(code, m.index + m[0].length)
    if (!span) continue
    const patternAt = m.index + m[0].indexOf(m[2])
    for (const t of m[2].matchAll(new RegExp(IDENT, 'g'))) {
      const at = patternAt + t.index
      const prev = sigBefore(code, at)
      const next = sigAfter(code, at + t[0].length)
      const spread = /\.\.\.\s*$/.test(code.slice(Math.max(0, at - 8), at))
      if (!('{,[:'.includes(prev) || spread) || !',}]=]'.includes(next)) continue
      registries.push({ name: t[0], exported: !!m[1], nameAt: at, span, members: [], liveLocal: false, liveExternal: false })
    }
  }
  const registrySpans = registries.map(r => r.span)
  const ownExports = exportedNames(text)
  const memberOf = token => {
    const out = []
    for (const imp of imports) if (imp.local === token.name) out.push({ kind: 'import', target: imp.target, imported: imp.imported })
    for (const reg of registries) if (reg.name === token.name) out.push({ kind: 'local', reg })
    if (ownExports.has(token.name)) out.push({ kind: 'own', name: token.name })
    return out
  }
  for (const reg of registries) {
    const seen = new Set()
    const add = member => {
      const key = JSON.stringify(member.kind === 'local' ? { kind: 'local', name: member.reg.name } : member)
      if (!seen.has(key)) { seen.add(key); reg.members.push(member) }
    }
    tokens.forEach((token, idx) => {
      if (token.at < reg.span[0] || token.at >= reg.span[1] || token.at === reg.nameAt) return
      if (token.value && token.name !== reg.name) memberOf(token).forEach(add)
      const prevToken = tokens[idx - 1]
      if (prevToken?.value && /^\s*\??\.\s*$/.test(code.slice(prevToken.at + prevToken.name.length, token.at))) {
        for (const ns of namespaces) if (ns.local === prevToken.name) add({ kind: 'import', target: ns.target, imported: token.name })
      }
    })
    reg.liveLocal = tokens.some(t => t.name === reg.name && t.value && t.at !== reg.nameAt && !inSpans(registrySpans, t.at))
  }
  const roots = new Set()
  for (const token of tokens) {
    if (!token.value || inSpans(registrySpans, token.at)) continue
    for (const imp of imports) if (imp.local === token.name) roots.add(`${imp.target}: ${imp.imported}`)
  }
  tokens.forEach((token, idx) => {
    if (inSpans(registrySpans, token.at) || inSpans(importSpans, token.at) || inSpans(exportSpans, token.at)) return
    const prevToken = tokens[idx - 1]
    if (!prevToken?.value || inSpans(registrySpans, prevToken.at)) return
    if (!/^\s*\??\.\s*$/.test(code.slice(prevToken.at + prevToken.name.length, token.at))) return
    if (sigBefore(code, prevToken.at) === '.' && !/\.\.\.\s*$/.test(code.slice(Math.max(0, prevToken.at - 8), prevToken.at))) return
    for (const ns of namespaces) if (ns.local === prevToken.name) roots.add(`${ns.target}: ${token.name}`)
  })
  const reExports = []
  for (const m of withStrings.matchAll(/export\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    const target = resolveSpec(file, m[2])
    if (!target) continue
    for (const part of m[1].split(',')) {
      const bits = part.trim().split(/\s+as\s+/)
      if (bits[0]) reExports.push({ exported: bits[1] ?? bits[0], target, imported: bits[0] })
    }
  }
  const starReExports = []
  for (const m of withStrings.matchAll(/export\s*\*\s+from\s*['"]([^'"]+)['"]/g)) {
    const target = resolveSpec(file, m[1])
    if (target) starReExports.push(target)
  }
  return { file, text, code, tokens, registries, roots, reExports, starReExports }
}

function sameFileRegistered(parsed) {
  const { code, tokens, registries } = parsed
  const registered = new Set()
  const collectRegistry = (name, seen) => {
    if (seen.has(name)) return
    seen.add(name)
    const reg = registries.find(r => r.name === name)
    if (!reg) return
    for (const token of tokens) {
      if (!token.value || token.at < reg.span[0] || token.at >= reg.span[1]) continue
      registered.add(token.name)
      if (registries.some(r => r.name === token.name)) collectRegistry(token.name, seen)
    }
  }
  for (let i = 0; i < code.length; i++) {
    if (code[i] !== '{') continue
    const end = matchBracket(code, i)
    if (end < 0) continue
    const entries = topEntries(code, i, end)
    const keys = entries.map(e => e.key)
    if (!keys.some(k => ['template', 'render', 'setup'].includes(k))) continue
    const comp = entries.find(e => e.key === 'components')
    if (!comp) continue
    const value = code.slice(comp.valueStart, comp.valueEnd).trim()
    if (value.startsWith('{')) {
      for (const token of tokens) {
        if (!token.value || token.at < comp.valueStart || token.at >= comp.valueEnd) continue
        registered.add(token.name)
        if (/\.\.\.\s*$/.test(code.slice(Math.max(0, token.at - 8), token.at))) collectRegistry(token.name, new Set())
      }
    } else if (new RegExp(`^${IDENT}$`).test(value)) collectRegistry(value, new Set())
  }
  return registered
}

export function auditPartsExports(files, allowance = {}) {
  const parsed = new Map([...files].map(([file, text]) => [file, parseFile(file, text)]))
  const used = new Set()
  for (const p of parsed.values()) for (const root of p.roots) used.add(root)
  let changed = true
  while (changed) {
    changed = false
    for (const p of parsed.values()) {
      for (const re of p.reExports) {
        const key = `${re.target}: ${re.imported}`
        if (used.has(`${p.file}: ${re.exported}`) && !used.has(key)) { used.add(key); changed = true }
      }
      for (const target of p.starReExports) {
        if (!files.has(target)) continue
        for (const name of exportedNames(files.get(target))) {
          const key = `${target}: ${name}`
          if (used.has(`${p.file}: ${name}`) && !used.has(key)) { used.add(key); changed = true }
        }
      }
      for (const reg of p.registries) {
        if (reg.exported && !reg.liveExternal && used.has(`${p.file}: ${reg.name}`)) { reg.liveExternal = true; changed = true }
        if (!reg.liveLocal && !reg.liveExternal) continue
        for (const member of reg.members) {
          if (member.kind === 'import') {
            const key = `${member.target}: ${member.imported}`
            if (!used.has(key)) { used.add(key); changed = true }
          } else if (member.kind === 'local') {
            if (reg.liveLocal && !member.reg.liveLocal) { member.reg.liveLocal = true; changed = true }
            if (reg.liveExternal && !member.reg.liveExternal) { member.reg.liveExternal = true; changed = true }
          } else if (member.kind === 'own' && reg.liveExternal) {
            const key = `${p.file}: ${member.name}`
            if (!used.has(key)) { used.add(key); changed = true }
          }
        }
      }
    }
  }
  const strictUnused = []
  const unallowed = []
  const stale = []
  const seenAllowance = new Set()
  let guarded = 0
  let components = 0
  for (const [file, text] of files) {
    if (!/^ui\/parts\/[^/]+\.mjs$/.test(file)) continue
    const p = parsed.get(file)
    const registered = file === SETTING_PARTS ? new Set() : sameFileRegistered(p)
    const compNames = componentNames(text)
    const strictNames = new Map()
    for (const name of exportedNames(text)) strictNames.set(name, file === SETTING_PARTS || compNames.has(name))
    const withStrings = strip(text, true)
    for (const m of withStrings.matchAll(/export\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
      for (const part of m[1].split(',')) {
        const bits = part.trim().split(/\s+as\s+/)
        if (bits[0]) strictNames.set(bits[1] ?? bits[0], true)
      }
    }
    for (const m of withStrings.matchAll(/export\s*\*\s+from\s*['"]([^'"]+)['"]/g)) {
      const target = resolveSpec(file, m[1])
      if (target && files.has(target)) for (const name of exportedNames(files.get(target))) strictNames.set(name, true)
    }
    if (/(?:^|\n)\s*export\s+default\b/.test(p.code)) strictNames.set('default', true)
    components += [...strictNames].filter(([, strict]) => strict && file !== SETTING_PARTS).length
    for (const [name, strict] of strictNames) {
      guarded++
      const key = `${file}: ${name}`
      const isUsed = used.has(key) || registered.has(name)
      if (key in allowance) seenAllowance.add(key)
      if (strict) {
        if (!isUsed) strictUnused.push(key)
        if (key in allowance) stale.push(`${key}（嚴格守門不准放行）`)
      } else if (!isUsed) {
        if (typeof allowance[key] === 'string' && allowance[key].trim()) continue
        unallowed.push(key)
      } else if (key in allowance) stale.push(`${key}（已有人用，請從允許清單拿掉）`)
    }
  }
  for (const key of Object.keys(allowance)) if (!seenAllowance.has(key)) stale.push(`${key}（匯出已不存在，請從允許清單拿掉）`)
  return { strictUnused: strictUnused.sort(), unallowed: unallowed.sort(), stale: stale.sort(), guarded, components }
}

export const unusedPartsExports = (files, allowance) => {
  const audit = auditPartsExports(files, allowance)
  return [...audit.strictUnused, ...audit.unallowed].sort()
}

