import { IDENT, topEntries, trimSpan, literalObject, objectIsComponent, matchBracket, splitTop } from './parts-unused-parse.mjs'
import { exportedBindings, componentNames, valueAtPath } from './parts-unused-bind.mjs'
import { SETTING_PARTS, parseFile } from './parts-unused-scan.mjs'

function sameFileRegistered(parsed, liveBindingIds, liveExportedNames) {
  const { code, consts, bindings, registries, versionFor, resolveLocal } = parsed
  const registered = new Set()
  const directIdents = (start, end, at, seen = new Set()) => {
    let [a, b] = trimSpan(code, start, end)
    while (code[a] === '(' && matchBracket(code, a) === b - 1) [a, b] = trimSpan(code, a + 1, b - 1)
    const seg = code.slice(a, b)
    const ident = seg.match(new RegExp(`^${IDENT}$`))
    if (ident) return [ident[0]]
    const member = seg.match(new RegExp(`^(${IDENT})((?:\\s*\\.\\s*${IDENT})+)$`))
    if (member) {
      const binding = resolveLocal(member[1], a)
      const reg = binding && versionFor(binding, at)
      if (!reg || seen.has(reg)) return []
      seen.add(reg)
      const path = member[2].split('.').map(x => x.trim()).filter(Boolean)
      const value = valueAtPath(code, reg.spans[0][0], reg.spans[0][1], path, { consts })
      return value.span && !value.unknown ? directIdents(value.span[0], value.span[1], at, seen) : []
    }
    const call = seg.match(new RegExp(`^${IDENT}(?:\\s*\\.\\s*${IDENT})*\\s*\\(`))
    if (call) {
      const open = code.indexOf('(', a)
      const close = matchBracket(code, open)
      if (close === b - 1) return splitTop(code, open + 1, close).flatMap(([s, e]) => directIdents(s, e, at, seen))
      return []
    }
    if (code[a] === '{' && matchBracket(code, a) === b - 1) {
      return topEntries(code, a, b - 1, consts)
        .filter(entry => entry.spread)
        .flatMap(entry => directIdents(entry.valueStart, entry.valueEnd, at, seen))
    }
    for (const op of ['?', '||', '&&', '??']) {
      let depth = 0
      for (let i = a; i < b; i++) {
        if ('([{'.includes(code[i])) depth++
        else if (')]}'.includes(code[i])) depth--
        else if (depth === 0 && code.startsWith(op, i) && !(op === '?' && (code[i + 1] === '.' || code[i + 1] === '?'))) {
          return [
            ...directIdents(a, i, at, seen),
            ...directIdents(op === '?' ? i + 1 : i + 2, b, at, seen),
          ]
        }
      }
    }
    return []
  }
  const collectRegistry = (reg, at, seen = new Set()) => {
    if (!reg || seen.has(reg)) return []
    seen.add(reg)
    const [start, end] = reg.spans[0]
    const obj = literalObject(code, start, end, { consts })
    if (!obj) return directIdents(start, end, at, seen)
    const alive = new Map()
    const spreads = []
    for (const entry of topEntries(code, obj.start, obj.end, consts)) {
      if (entry.spread) {
        const spreadIdents = collectSpread(entry.valueStart, entry.valueEnd, at, seen)
        spreads.push(spreadIdents)
        continue
      }
      if (entry.key) alive.set(entry.key, entry)
    }
    const out = []
    for (const spreadIdents of spreads) out.push(...spreadIdents)
    for (const entry of alive.values()) out.push(...directIdents(entry.valueStart, entry.valueEnd, at, seen))
    return out
  }
  const collectSpread = (start, end, at, seen) => {
    const [a, b] = trimSpan(code, start, end)
    const ident = code.slice(a, b).match(new RegExp(`^${IDENT}$`))?.[0]
    if (ident) {
      const binding = resolveLocal(ident, a)
      return collectRegistry(binding && versionFor(binding, at), at, seen)
    }
    return directIdents(a, b, at, seen)
  }
  const collectComponents = (start, end, at) => {
    let [a, b] = trimSpan(code, start, end)
    while (code[a] === '(' && matchBracket(code, a) === b - 1) [a, b] = trimSpan(code, a + 1, b - 1)
    const seg = code.slice(a, b)
    const ident = seg.match(new RegExp(`^${IDENT}$`))?.[0]
    if (ident) {
      const binding = resolveLocal(ident, a)
      return collectRegistry(binding && versionFor(binding, at), at)
    }
    const member = seg.match(new RegExp(`^(${IDENT})((?:\\s*\\.\\s*${IDENT})+)$`))
    if (member) {
      const binding = resolveLocal(member[1], a)
      const reg = binding && versionFor(binding, at)
      if (!reg) return []
      const path = member[2].split('.').map(x => x.trim()).filter(Boolean)
      const value = valueAtPath(code, reg.spans[0][0], reg.spans[0][1], path, { consts })
      return value.span && !value.unknown ? collectComponents(value.span[0], value.span[1], at) : []
    }
    const call = seg.match(new RegExp(`^${IDENT}(?:\\s*\\.\\s*${IDENT})*\\s*\\(`))
    if (call) {
      const open = code.indexOf('(', a)
      const close = matchBracket(code, open)
      if (close === b - 1) return splitTop(code, open + 1, close).flatMap(([s, e]) => collectComponents(s, e, at))
      return []
    }
    if (code[a] === '{' && matchBracket(code, a) === b - 1) {
      const alive = new Map()
      const spreads = []
      for (const entry of topEntries(code, a, b - 1, consts)) {
        if (entry.spread) { spreads.push(entry); continue }
        if (entry.key) alive.set(entry.key, entry)
      }
      const out = []
      for (const entry of spreads) out.push(...collectSpread(entry.valueStart, entry.valueEnd, at, new Set()))
      for (const entry of alive.values()) out.push(...directIdents(entry.valueStart, entry.valueEnd, at))
      return out
    }
    return directIdents(a, b, at)
  }
  if (!parsed.sameFileHosts) {
    parsed.sameFileHosts = []
    for (const binding of bindings) {
      if (binding.kind === 'param' || binding.kind === 'import' || binding.initStart < 0) continue
      const obj = literalObject(code, binding.initStart, binding.initEnd, { consts })
      if (!obj || !objectIsComponent(code, obj, new Set(), consts)) continue
      const comp = topEntries(code, obj.start, obj.end, consts).filter(e => e.key === 'components').at(-1)
      if (comp && !comp.method) {
        parsed.sameFileHosts.push({
          binding, comp,
          idents: collectComponents(comp.valueStart, comp.valueEnd, comp.valueStart),
        })
      }
    }
  }
  const hosts = parsed.sameFileHosts
  const live = new Set()
  let changed = true
  while (changed) {
    changed = false
    for (const { binding, idents } of hosts) {
      const hostLive = liveBindingIds.has(binding.id)
        || (binding.exportedNames ?? []).some(one => liveExportedNames.includes(one))
        || live.has(binding.ident)
      if (!hostLive) continue
      for (const ident of idents) {
        if (!registered.has(ident)) { registered.add(ident); changed = true }
        if (!live.has(ident)) { live.add(ident); changed = true }
      }
    }
  }
  return registered
}

export function auditPartsExports(files, allowance = {}) {
  const parsed = new Map([...files].map(([file, text]) => [file, parseFile(file, text)]))
  const used = new Set()
  const usedByFile = new Map()
  const addUsed = (file, ident) => {
    const key = `${file}: ${ident}`
    if (used.has(key)) return false
    used.add(key)
    if (!usedByFile.has(file)) usedByFile.set(file, new Set())
    usedByFile.get(file).add(ident)
    return true
  }
  for (const p of parsed.values()) {
    for (const root of p.roots) {
      const at = root.indexOf(': ')
      addUsed(root.slice(0, at), root.slice(at + 2))
    }
    p.finalVersions = new Map()
    for (const reg of p.registries) {
      if (reg.enclosing || reg.enclosingDead) continue
      const current = p.finalVersions.get(reg.binding)
      if (!current || reg.versionAt > current.versionAt) p.finalVersions.set(reg.binding, reg)
    }
  }
  const exportedNamesOf = file => files.has(file)
    ? exportedBindings(files.get(file)).map(e => e.exportedName).filter(Boolean)
    : []
  let changed = true
  while (changed) {
    changed = false
    for (const p of parsed.values()) {
      for (const re of p.reExports) {
        if (!used.has(`${p.file}: ${re.exported}`)) continue
        const imported = re.imported === '*' ? exportedNamesOf(re.dest) : [re.imported]
        for (const one of imported) if (addUsed(re.dest, one)) changed = true
      }
      for (const dest of p.starReExports) {
        for (const ident of exportedNamesOf(dest)) {
          if (used.has(`${p.file}: ${ident}`) && addUsed(dest, ident)) changed = true
        }
      }
      for (const reg of p.registries) {
        const isFinal = p.finalVersions.get(reg.binding) === reg
        if (isFinal && !reg.externalUsed && (reg.exportedNames ?? []).some(one => used.has(`${p.file}: ${one}`))) {
          reg.externalUsed = true
          changed = true
        }
        if ((reg.liveLocal || reg.externalUsed) && (reg.partialAssign || reg.conditionalAssign)) {
          let prev = reg.prevVersion
          while (prev && reg.partialAssign && prev.partialAssign && prev.propKey === reg.propKey && !reg.conditionalAssign) {
            prev = prev.prevVersion
          }
          if (prev && !prev.liveLocal) { prev.liveLocal = true; changed = true }
        }
        const enclosingLive = !reg.enclosing || reg.enclosing.liveLocal || reg.enclosing.externalUsed
        if (reg.enclosingDead || !enclosingLive) continue
        if (!reg.liveLocal && !reg.externalUsed) continue
        for (const member of reg.members) {
          if (member.kind === 'import') {
            const imported = member.imported === '*' ? exportedNamesOf(member.dest) : [member.imported]
            for (const one of imported) if (addUsed(member.dest, one)) changed = true
          } else if (member.kind === 'local') {
            if (!member.reg.liveLocal) { member.reg.liveLocal = true; changed = true }
          } else if (member.kind === 'own' && reg.propOwn && reg.externalUsed) {
            if (addUsed(p.file, member.ident)) changed = true
          }
        }
      }
      if (/^ui\/parts\/.+\.(mjs|js)$/.test(p.file) && p.file !== SETTING_PARTS) {
        const liveBindingIds = new Set(p.registries
          .filter(reg => (reg.liveLocal || reg.externalUsed) && !reg.enclosingDead
            && (!reg.enclosing || reg.enclosing.liveLocal || reg.enclosing.externalUsed))
          .map(reg => reg.binding.id))
        const liveExported = [...(usedByFile.get(p.file) ?? [])]
        for (const ident of sameFileRegistered(p, liveBindingIds, liveExported)) {
          if (addUsed(p.file, ident)) changed = true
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
    const compNames = componentNames(text, { code: p.code, consts: p.consts, bindings: p.bindings, exportsList: p.exportsList })
    const strictNames = new Map()
    for (const exp of p.exportsList) {
      if (!exp.exportedName) continue
      const strict = file === SETTING_PARTS || compNames.has(exp.exportedName)
        || exp.kind === 'reexport' || exp.kind === 'default'
      strictNames.set(exp.exportedName, strictNames.get(exp.exportedName) || strict)
    }
    for (const dest of p.starReExports) {
      for (const ident of exportedNamesOf(dest)) strictNames.set(ident, true)
    }
    components += [...strictNames].filter(([, strict]) => strict && file !== SETTING_PARTS).length
    for (const [ident, strict] of strictNames) {
      guarded++
      const key = `${file}: ${ident}`
      const isUsed = used.has(key)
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
