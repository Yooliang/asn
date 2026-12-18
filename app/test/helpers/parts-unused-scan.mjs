import { exportedNames } from './dup-exports-scan.mjs'
import {
  IDENT, strip, sigBefore, sigAfter, inSpans, topEntries, declList, componentObject,
  objectIsComponent, componentNames, resolveSpec, plainRegistrySpan,
} from './parts-unused-parse.mjs'

export const SETTING_PARTS = 'ui/parts/setting-parts.mjs'
function parseFile(file, text) {
  const code = strip(text, false)
  const withStrings = strip(text, true)
  const importSpans = []
  const exportSpans = []
  const imports = []
  const namespaces = []
  for (const m of withStrings.matchAll(/(?:^|\n)\s*import\s+([^'";]+?)\s+from\s+['"]([^'"]+)['"]/g)) {
    importSpans.push([m.index, m.index + m[0].length])
    const dest = resolveSpec(file, m[2])
    if (!dest || dest === file) continue
    const clause = m[1]
    const ns = clause.match(new RegExp(`\\*\\s+as\\s+(${IDENT})`))
    if (ns) namespaces.push({ dest, local: ns[1] })
    const named = clause.match(/\{([^}]*)\}/)
    if (named) {
      for (const part of named[1].split(',')) {
        const bits = part.trim().split(/\s+as\s+/)
        if (bits[0]) imports.push({ dest, imported: bits[0], local: bits[1] ?? bits[0] })
      }
    }
    const rest = clause.replace(/\{[^}]*\}/, '').replace(new RegExp(`\\*\\s+as\\s+${IDENT}`), '').replace(/,/g, ' ').trim()
    if (new RegExp(`^${IDENT}$`).test(rest)) imports.push({ dest, imported: 'default', local: rest })
  }
  for (const m of withStrings.matchAll(/export\s*\{[^}]*\}(\s*from\s*['"][^'"]*['"])?/g)) exportSpans.push([m.index, m.index + m[0].length])
  for (const m of withStrings.matchAll(/export\s*\*(\s+as\s+[A-Za-z_$][\w$]*)?\s+from\s*['"][^'"]*['"]/g)) exportSpans.push([m.index, m.index + m[0].length])
  const tokens = []
  for (const m of code.matchAll(new RegExp(IDENT, 'g'))) {
    const at = m.index
    const prev = sigBefore(code, at)
    const next = sigAfter(code, at + m[0].length)
    const spread = /\.\.\.\s*$/.test(code.slice(Math.max(0, at - 8), at))
    const afterRaw = code.slice(at + m[0].length).match(/^[ \t]*(.)/)?.[1] ?? ''
    const beforeOnLine = code.slice(code.lastIndexOf('\n', at) + 1, at).trim()
    const bare = (beforeOnLine === '' || /^[;{}]+$/.test(beforeOnLine) || prev === '' || ';{}'.includes(prev))
      && (afterRaw === '' || afterRaw === ';' || afterRaw === '\n')
    const value = !inSpans(importSpans, at) && !inSpans(exportSpans, at) && !bare
      && !/\b(?:void|typeof)\s*$/.test(code.slice(Math.max(0, at - 10), at))
      && (prev !== '.' || spread)
      && !(next === ':' && '{,'.includes(prev))
      && !(next === '(' && '{,'.includes(prev))
    tokens.push({ ident: m[0], at, value })
  }
  const registries = []
  for (const m of code.matchAll(new RegExp(`(?:^|\\n)[ \\t]*(export[ \\t]+)?(?:const|let|var)[ \\t]+(${IDENT})[ \\t]*=[ \\t]*`, 'g'))) {
    const span = plainRegistrySpan(code, m.index + m[0].length)
    if (!span) continue
    const identAt = m.index + m[0].lastIndexOf(m[2])
    registries.push({ ident: m[2], exported: !!m[1], identAt, span, members: [], liveLocal: false, liveExternal: false })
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
      registries.push({ ident: t[0], exported: !!m[1], identAt: at, span, members: [], liveLocal: false, liveExternal: false })
    }
  }
  const extraSpans = []
  for (const m of code.matchAll(new RegExp(`(?:^|[;\\n])[ \\t]*(${IDENT})([ \\t]*\\.[ \\t]*${IDENT})?[ \\t]*=(?![=>])`, 'g'))) {
    const span = plainRegistrySpan(code, m.index + m[0].length)
    if (!span) continue
    if (m[2]) extraSpans.push(span)
    else registries.push({ ident: m[1], exported: false, identAt: m.index + m[0].indexOf(m[1]), span, members: [], liveLocal: false, liveExternal: false })
  }
  const registrySpans = [...registries.map(r => r.span), ...extraSpans]
  const declAts = new Set(declList(code, false).map(d => d.identAt))
  const ownExports = exportedNames(text)
  const memberOf = token => {
    const out = []
    for (const imp of imports) if (imp.local === token.ident) out.push({ kind: 'import', dest: imp.dest, imported: imp.imported })
    for (const reg of registries) if (reg.ident === token.ident) out.push({ kind: 'local', reg })
    if (ownExports.has(token.ident)) out.push({ kind: 'own', ident: token.ident })
    return out
  }
  for (const reg of registries) {
    const seen = new Set()
    const add = member => {
      const key = JSON.stringify(member.kind === 'local' ? { kind: 'local', ident: member.reg.ident } : member)
      if (!seen.has(key)) { seen.add(key); reg.members.push(member) }
    }
    tokens.forEach((token, idx) => {
      if (token.at < reg.span[0] || token.at >= reg.span[1] || token.at === reg.identAt) return
      if (token.value && token.ident !== reg.ident) memberOf(token).forEach(add)
      const prevToken = tokens[idx - 1]
      if (prevToken?.value && /^\s*\??\.\s*$/.test(code.slice(prevToken.at + prevToken.ident.length, token.at))) {
        for (const ns of namespaces) if (ns.local === prevToken.ident) add({ kind: 'import', dest: ns.dest, imported: token.ident })
      }
    })
    reg.liveLocal = tokens.some(t => t.ident === reg.ident && t.value && t.at !== reg.identAt && !declAts.has(t.at) && !inSpans(registrySpans, t.at))
  }
  const roots = new Set()
  for (const token of tokens) {
    if (!token.value || inSpans(registrySpans, token.at)) continue
    for (const imp of imports) if (imp.local === token.ident) roots.add(`${imp.dest}: ${imp.imported}`)
  }
  tokens.forEach((token, idx) => {
    if (inSpans(registrySpans, token.at) || inSpans(importSpans, token.at) || inSpans(exportSpans, token.at)) return
    const prevToken = tokens[idx - 1]
    if (!prevToken?.value || inSpans(registrySpans, prevToken.at)) return
    if (!/^\s*\??\.\s*$/.test(code.slice(prevToken.at + prevToken.ident.length, token.at))) return
    if (sigBefore(code, prevToken.at) === '.' && !/\.\.\.\s*$/.test(code.slice(Math.max(0, prevToken.at - 8), prevToken.at))) return
    for (const ns of namespaces) if (ns.local === prevToken.ident) roots.add(`${ns.dest}: ${token.ident}`)
  })
  const reExports = []
  for (const m of withStrings.matchAll(/export\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    const dest = resolveSpec(file, m[2])
    if (!dest) continue
    for (const part of m[1].split(',')) {
      const bits = part.trim().split(/\s+as\s+/)
      if (bits[0]) reExports.push({ exported: bits[1] ?? bits[0], dest, imported: bits[0] })
    }
  }
  for (const m of withStrings.matchAll(new RegExp(`export\\s*\\*\\s+as\\s+(${IDENT})\\s+from\\s*['"]([^'"]+)['"]`, 'g'))) {
    const dest = resolveSpec(file, m[2])
    if (dest) reExports.push({ exported: m[1], dest, imported: '*' })
  }
  const starReExports = []
  for (const m of withStrings.matchAll(/export\s*\*\s+from\s*['"]([^'"]+)['"]/g)) {
    const dest = resolveSpec(file, m[1])
    if (dest) starReExports.push(dest)
  }
  return { file, text, code, tokens, registries, roots, reExports, starReExports }
}

function sameFileRegistered(parsed, liveIdents) {
  const { code, tokens, registries } = parsed
  const registered = new Set()
  const live = new Set(liveIdents)
  const collectRegistry = (ident, seen) => {
    if (seen.has(ident)) return
    seen.add(ident)
    const reg = registries.find(r => r.ident === ident)
    if (!reg) return
    for (const token of tokens) {
      if (!token.value || token.at < reg.span[0] || token.at >= reg.span[1]) continue
      registered.add(token.ident)
      live.add(token.ident)
      if (registries.some(r => r.ident === token.ident)) collectRegistry(token.ident, seen)
    }
  }
  const hosts = []
  for (const decl of declList(code, true)) {
    if (decl.initStart < 0) continue
    const obj = componentObject(code, decl.initStart)
    if (!obj || !objectIsComponent(code, obj)) continue
    const comp = topEntries(code, obj.start, obj.end).find(e => e.key === 'components')
    if (comp) hosts.push({ decl, comp })
  }
  let changed = true
  while (changed) {
    changed = false
    for (const { decl, comp } of hosts) {
      if (!live.has(decl.ident)) continue
      const value = code.slice(comp.valueStart, comp.valueEnd).trim()
      const before = registered.size
      if (value.startsWith('{')) {
        for (const token of tokens) {
          if (!token.value || token.at < comp.valueStart || token.at >= comp.valueEnd) continue
          registered.add(token.ident)
          live.add(token.ident)
          if (/\.\.\.\s*$/.test(code.slice(Math.max(0, token.at - 8), token.at))) collectRegistry(token.ident, new Set())
        }
      } else if (new RegExp(`^${IDENT}$`).test(value)) collectRegistry(value, new Set())
      if (registered.size !== before) changed = true
    }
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
        if (!used.has(`${p.file}: ${re.exported}`)) continue
        const imported = re.imported === '*' && files.has(re.dest) ? [...exportedNames(files.get(re.dest))] : [re.imported]
        for (const one of imported) {
          const key = `${re.dest}: ${one}`
          if (!used.has(key)) { used.add(key); changed = true }
        }
      }
      for (const dest of p.starReExports) {
        if (!files.has(dest)) continue
        for (const ident of exportedNames(files.get(dest))) {
          const key = `${dest}: ${ident}`
          if (used.has(`${p.file}: ${ident}`) && !used.has(key)) { used.add(key); changed = true }
        }
      }
      for (const reg of p.registries) {
        if (reg.exported && !reg.liveExternal && used.has(`${p.file}: ${reg.ident}`)) { reg.liveExternal = true; changed = true }
        if (!reg.liveLocal && !reg.liveExternal) continue
        for (const member of reg.members) {
          if (member.kind === 'import') {
            const key = `${member.dest}: ${member.imported}`
            if (!used.has(key)) { used.add(key); changed = true }
          } else if (member.kind === 'local') {
            if (reg.liveLocal && !member.reg.liveLocal) { member.reg.liveLocal = true; changed = true }
            if (reg.liveExternal && !member.reg.liveExternal) { member.reg.liveExternal = true; changed = true }
          } else if (member.kind === 'own' && reg.liveExternal) {
            const key = `${p.file}: ${member.ident}`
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
    if (!/^ui\/parts\/.+\.(mjs|js)$/.test(file)) continue
    const p = parsed.get(file)
    const compNames = componentNames(text)
    const strictNames = new Map()
    for (const ident of exportedNames(text)) strictNames.set(ident, file === SETTING_PARTS || compNames.has(ident))
    const withStrings = strip(text, true)
    for (const m of withStrings.matchAll(/export\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
      for (const part of m[1].split(',')) {
        const bits = part.trim().split(/\s+as\s+/)
        if (bits[0]) strictNames.set(bits[1] ?? bits[0], true)
      }
    }
    for (const m of withStrings.matchAll(/export\s*\*\s+from\s*['"]([^'"]+)['"]/g)) {
      const dest = resolveSpec(file, m[1])
      if (dest && files.has(dest)) for (const ident of exportedNames(files.get(dest))) strictNames.set(ident, true)
    }
    if (/(?:^|\n)\s*export\s+default\b/.test(p.code)) strictNames.set('default', true)
    for (const m of p.code.matchAll(new RegExp(`(?:^|\\n)export[ \\t]+(?:const|let|var)[ \\t]*([\\{\\[][\\s\\S]*?[\\}\\]])[ \\t]*=[ \\t]*`, 'g'))) {
      const initAt = m.index + m[0].length
      const obj = componentObject(p.code, initAt)
      const entries = obj ? topEntries(p.code, obj.start, obj.end) : []
      const isArray = m[1].startsWith('[')
      m[1].slice(1, -1).split(',').forEach((part, idx) => {
        const bits = part.trim().split(/\s*:\s*|\s*=\s*/)
        const key = isArray ? String(idx) : bits[0]
        const ident = (isArray ? bits[0] : bits[1] ?? bits[0])?.replace(/^\.\.\./, '')
        if (!ident || !new RegExp(`^${IDENT}$`).test(ident)) return
        const entry = isArray ? null : entries.find(e => e.key === key)
        const inner = entry ? componentObject(p.code, entry.valueStart) : null
        strictNames.set(ident, file === SETTING_PARTS || !!(inner && objectIsComponent(p.code, inner)))
      })
    }
    for (const re of p.reExports) strictNames.set(re.exported, true)
    const liveIdents = [...strictNames.keys()].filter(one => used.has(`${file}: ${one}`))
    const registered = file === SETTING_PARTS ? new Set() : sameFileRegistered(p, liveIdents)
    components += [...strictNames].filter(([, strict]) => strict && file !== SETTING_PARTS).length
    for (const [ident, strict] of strictNames) {
      guarded++
      const key = `${file}: ${ident}`
      const isUsed = used.has(key) || registered.has(ident)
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

