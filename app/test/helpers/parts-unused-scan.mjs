import {
  IDENT, strip, sigBefore, sigAfter, matchBracket, topEntries, exprEnd, splitTop, trimSpan,
  stringConsts, componentObject, objectIsComponent, resolveSpec, bracketContext,
} from './parts-unused-parse.mjs'
import {
  collectBindings, exportedBindings, parsePattern, patternBindings,
  valueAtPath, literalObject, componentNames, wordBefore, wordAt, skipWs,
} from './parts-unused-bind.mjs'
import { fakeAndComponents, conditionalAssign } from './parts-unused-fake.mjs'
export { auditPartsExports, unusedPartsExports } from './parts-unused-audit.mjs'

export const SETTING_PARTS = 'ui/parts/setting-parts.mjs'
const ASSIGN_OPS = ['**=', '>>>=', '<<=', '>>=', '&&=', '||=', '??=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '=']
const assignOpAt = (code, i) => ASSIGN_OPS.find(op => code.startsWith(op, i) && !(op === '=' && (code[i + 1] === '=' || code[i + 1] === '>')))

export function parseFile(file, text) {
  const code = strip(text, false)
  const withStrings = strip(text, true)
  const consts = stringConsts(text)
  const importSpans = []
  const exportSpans = []
  const imports = []
  const namespaces = []
  for (const m of withStrings.matchAll(/(?:^|\n)\s*import\s+([^'";]+?)\s+from\s+['"]([^'"]+)['"]/g)) {
    importSpans.push([m.index, m.index + m[0].length])
    const dest = resolveSpec(file, m[2])
    if (!dest || dest === file) continue
    const clause = m[1]
    const clauseAt = m.index + m[0].indexOf(clause)
    const ns = clause.match(new RegExp(`\\*\\s+as\\s+(${IDENT})`))
    if (ns) namespaces.push({ dest, local: ns[1], identAt: clauseAt + clause.indexOf(ns[1]) })
    const named = clause.match(/\{([^}]*)\}/)
    if (named) {
      for (const part of named[1].split(',')) {
        const bits = part.trim().split(/\s+as\s+/)
        if (bits[0]) imports.push({ dest, imported: bits[0], local: bits[1] ?? bits[0], identAt: clauseAt + clause.indexOf(bits[1] ?? bits[0]) })
      }
    }
    const rest = clause.replace(/\{[^}]*\}/, '').replace(new RegExp(`\\*\\s+as\\s+${IDENT}`), '').replace(/,/g, ' ').trim()
    if (new RegExp(`^${IDENT}$`).test(rest)) imports.push({ dest, imported: 'default', local: rest, identAt: clauseAt + clause.indexOf(rest) })
  }
  for (const m of withStrings.matchAll(/export\s*\{[^}]*\}(\s*from\s*['"][^'"]*['"])?/g)) exportSpans.push([m.index, m.index + m[0].length])
  for (const m of withStrings.matchAll(/export\s*\*(\s+as\s+[A-Za-z_$][\w$]*)?\s+from\s*['"][^'"]*['"]/g)) exportSpans.push([m.index, m.index + m[0].length])
  const exportsList = exportedBindings(text)
  const { bindings, functions, classes, scopes } = collectBindings(code, [...imports, ...namespaces])
  const bindingsByIdent = new Map()
  const indexBinding = binding => {
    if (!bindingsByIdent.has(binding.ident)) bindingsByIdent.set(binding.ident, [])
    bindingsByIdent.get(binding.ident).push(binding)
  }
  bindings.forEach(indexBinding)
  const resolveLocal = (ident, at) => (bindingsByIdent.get(ident) ?? [])
    .filter(b => b.scopeStart <= at && at < b.scopeEnd)
    .sort((a, b) => (a.scopeEnd - a.scopeStart) - (b.scopeEnd - b.scopeStart) || b.identAt - a.identAt)[0] ?? null
  const topBinding = ident => bindings.find(b => b.ident === ident && b.scopeStart === 0 && b.scopeEnd === code.length)
  for (const exp of exportsList) {
    if (!exp.local || exp.kind === 'reexport') continue
    const binding = bindings.find(b => b.identAt === exp.identAt) ?? topBinding(exp.local)
    if (binding) {
      binding.exported = true
      binding.exportedNames = [...new Set([...(binding.exportedNames ?? []), exp.exportedName])]
    }
  }
  for (const binding of bindings) if (binding.exported && !binding.exportedNames) binding.exportedNames = [binding.ident]
  const ownExports = new Set(exportsList.map(e => e.exportedName).filter(Boolean))
  const registries = []
  const deadSpans = []
  const addRegistry = reg => {
    reg.members = []
    reg.liveLocal = !!reg.seedLive
    reg.liveExternal = false
    reg.externalUsed = false
    registries.push(reg)
    return reg
  }
  const isHostInit = (start, end) => {
    const [a, b] = trimSpan(code, start, end)
    if (code[a] === '{' && matchBracket(code, a) === b - 1) return objectIsComponent(code, { start: a, end: b - 1 }, new Set(), consts)
    return /^(?:[\w$]+\.)?defineComponent\s*\(/.test(code.slice(a, b))
  }
  const seedFile = /^ui\/(?:pages|shells)\//.test(file)
  const compNames = seedFile ? componentNames(text, { code, consts, bindings, exportsList }) : new Set()
  for (const binding of bindings) {
    if (binding.kind === 'param' || binding.kind === 'import') continue
    let spans = null
    let excludeSpans = []
    if (binding.kind === 'function') spans = [[binding.func.paramsStart, binding.func.bodyEnd]]
    else if (binding.kind === 'class') spans = [[binding.cls.extendsStart, binding.cls.bodyEnd]]
    else if (binding.pattern && binding.bound && binding.initStart >= 0) {
      const ctx = { consts }
      const value = valueAtPath(code, binding.initStart, binding.initEnd, binding.bound.path, ctx)
      deadSpans.push([binding.initStart, binding.initEnd])
      if (value.rest) {
        spans = [[binding.initStart, binding.initEnd]]
        const obj = literalObject(code, binding.initStart, binding.initEnd, ctx)
        if (obj) {
          const named = new Set(patternBindings(binding.pattern).flatMap(bound => bound.path[0] === '*rest' ? [] : [bound.path[0]]))
          excludeSpans = topEntries(code, obj.start, obj.end, consts)
            .filter(entry => named.has(entry.key)).map(entry => [entry.entryStart, entry.entryEnd])
        }
      } else if (value.missing) {
        spans = binding.bound.defaultStart >= 0 ? [[binding.bound.defaultStart, binding.bound.defaultEnd]] : []
      } else if (value.unknown) {
        spans = [[binding.initStart, binding.initEnd]]
        if (binding.bound.defaultStart >= 0) spans.push([binding.bound.defaultStart, binding.bound.defaultEnd])
      } else spans = [value.span]
    } else if (binding.initStart >= 0) spans = [[binding.initStart, binding.initEnd]]
    if (!spans) continue
    addRegistry({
      binding, ident: binding.ident, identAt: binding.identAt, spans, excludeSpans,
      exported: binding.exported, exportedNames: binding.exportedNames ?? [],
      versionAt: binding.declStart ?? binding.identAt,
      propOwn: !(binding.initStart >= 0 && isHostInit(binding.initStart, binding.initEnd)),
      seedLive: seedFile && binding.exported && (binding.exportedNames ?? []).some(one => compNames.has(one))
        && (binding.kind === 'function' || binding.kind === 'class'
          || (binding.initStart >= 0 && (isHostInit(binding.initStart, binding.initEnd)
            || /=>\s*\(?\s*(?:h|createVNode|createElement)\s*\(/.test(code.slice(binding.initStart, binding.initEnd))))),
    })
  }
  const patternSpans = []
  for (const binding of bindings) {
    if (!binding.pattern) continue
    patternSpans.push([binding.pattern.start, binding.pattern.end])
    if (binding.kind !== 'param' && binding.initStart >= 0 && binding.bound?.defaultStart >= 0) {
      deadSpans.push([binding.bound.defaultStart, binding.bound.defaultEnd])
    }
  }
  const inSpans = (spans, at) => spans.some(([a, b]) => at >= a && at < b)
  const pseudoBinding = (ident, at) => {
    let binding = resolveLocal(ident, at)
    if (!binding) {
      binding = { id: Math.max(0, ...bindings.map(b => b.id)) + 1, ident, identAt: at, kind: 'var', scopeStart: 0, scopeEnd: code.length, exported: false }
      bindings.push(binding)
      indexBinding(binding)
    }
    return binding
  }
  for (let i = 0; i < code.length; i++) {
    if (code[i] !== '{' && code[i] !== '[') continue
    const prev = sigBefore(code, i)
    const prevWord = wordBefore(code, i)
    if (!';{}()'.includes(prev) && prev !== '' && !['return', 'throw', 'case'].includes(prevWord)) continue
    if (inSpans(patternSpans, i) || inSpans(importSpans, i) || inSpans(exportSpans, i)) continue
    const close = matchBracket(code, i)
    if (close < 0) continue
    const after = skipWs(code, close + 1)
    if (!assignOpAt(code, after) || code[after] !== '=') continue
    const pattern = parsePattern(code, i, close + 1)
    const rhsStart = after + 1
    const rhsEnd = exprEnd(code, rhsStart, ',;)]}')
    patternSpans.push([i, close + 1])
    deadSpans.push([rhsStart, rhsEnd])
    for (const bound of patternBindings(pattern)) {
      if (bound.defaultStart >= 0) deadSpans.push([bound.defaultStart, bound.defaultEnd])
      const binding = pseudoBinding(bound.ident, bound.identAt)
      const value = valueAtPath(code, rhsStart, rhsEnd, bound.path, { consts })
      let spans
      if (value.rest || value.unknown) {
        spans = [[rhsStart, rhsEnd]]
        if (bound.defaultStart >= 0) spans.push([bound.defaultStart, bound.defaultEnd])
      } else if (value.missing) spans = bound.defaultStart >= 0 ? [[bound.defaultStart, bound.defaultEnd]] : []
      else spans = [value.span]
      addRegistry({
        binding, ident: bound.ident, identAt: bound.identAt, spans, excludeSpans: [],
        exported: binding.exported, exportedNames: binding.exportedNames ?? [],
        versionAt: i, propOwn: true,
      })
    }
    i = close
  }
  const { quotedSpans, innerBracket } = bracketContext(code)
  const scopeStarts = new Set(scopes.map(s => s.start))
  const classStarts = new Set(classes.map(c => c.bodyStart))
  const bindingAts = new Set(bindings.map(b => b.identAt))
  for (const m of code.matchAll(new RegExp(IDENT, 'g'))) {
    const ident = m[0]
    const at = m.index
    if (bindingAts.has(at) || inSpans(importSpans, at) || inSpans(exportSpans, at) || inSpans(patternSpans, at)) continue
    if (inSpans(quotedSpans, at) || sigBefore(code, at) === '.') continue
    let j = skipWs(code, at + ident.length)
    let member = false
    const props = []
    while (true) {
      if (code[j] === '.' || (code[j] === '?' && code[j + 1] === '.')) {
        const prop = code.slice(j).match(new RegExp(`^\\??\\.\\s*(${IDENT})`))
        if (!prop) break
        member = true
        props.push(prop[1])
        j = skipWs(code, j + prop[0].length)
      } else if (code[j] === '[') {
        const close = matchBracket(code, j)
        if (close < 0) break
        member = true
        props.push(code.slice(j + 1, close).trim().replace(/^['"]|['"]$/g, ''))
        j = skipWs(code, close + 1)
      } else break
    }
    const op = assignOpAt(code, j)
    if (!op) continue
    const rhsStart = j + op.length
    const rhsEnd = exprEnd(code, rhsStart, ',;)]}')
    const enclosingClass = classes
      .filter(c => c.bodyStart <= at && at < c.bodyEnd)
      .sort((a, b) => (a.bodyEnd - a.bodyStart) - (b.bodyEnd - b.bodyStart))[0]
    const classBinding = enclosingClass && bindings.find(b => b.kind === 'class' && b.cls === enclosingClass)
    if (member) {
      const base = ident === 'this' ? classBinding : resolveLocal(ident, at)
      if (!base || base.kind === 'import' || base.kind === 'param') { deadSpans.push([rhsStart, rhsEnd]); continue }
      addRegistry({
        binding: base, ident: base.ident, identAt: at, spans: [[rhsStart, rhsEnd]], excludeSpans: [],
        exported: base.exported, exportedNames: base.exportedNames ?? [],
        versionAt: at, propOwn: true, partialAssign: true, propKey: props.join('.'),
        conditionalAssign: conditionalAssign(code, scopes, at),
      })
    } else if (enclosingClass && innerBracket[at] === enclosingClass.bodyStart && classBinding) {
      addRegistry({
        binding: classBinding, ident: classBinding.ident, identAt: at, spans: [[rhsStart, rhsEnd]], excludeSpans: [],
        exported: classBinding.exported, exportedNames: classBinding.exportedNames ?? [],
        versionAt: at, propOwn: true, partialAssign: true, propKey: ident,
      })
    } else {
      const binding = pseudoBinding(ident, at)
      if (binding.kind === 'import') continue
      addRegistry({
        binding, ident, identAt: at, spans: [[rhsStart, rhsEnd]], excludeSpans: [],
        exported: binding.exported, exportedNames: binding.exportedNames ?? [],
        versionAt: at, propOwn: !isHostInit(rhsStart, rhsEnd), conditionalAssign: conditionalAssign(code, scopes, at),
      })
    }
  }
  for (const m of code.matchAll(/\bfor\s*\(/g)) {
    const open = code.indexOf('(', m.index)
    const close = matchBracket(code, open)
    if (close < 0) continue
    const header = code.slice(open + 1, close)
    const ofMatch = header.match(/\b(?:of|in)\b/)
    if (!ofMatch) continue
    const iterableStart = open + 1 + ofMatch.index + ofMatch[0].length
    for (const binding of bindings) {
      if (binding.identAt <= open || binding.identAt >= open + 1 + ofMatch.index) continue
      if (binding.initStart >= 0) continue
      if (registries.some(r => r.binding === binding && r.versionAt === binding.identAt)) continue
      addRegistry({
        binding, ident: binding.ident, identAt: binding.identAt,
        spans: [[iterableStart, close], ...(binding.bound?.defaultStart >= 0 ? [[binding.bound.defaultStart, binding.bound.defaultEnd]] : [])],
        excludeSpans: [],
        exported: false, exportedNames: [], versionAt: binding.identAt, propOwn: true,
      })
    }
  }
  const allSpans = []
  for (const reg of registries) for (const span of reg.spans) allSpans.push({ span, reg, order: allSpans.length })
  for (const span of deadSpans) allSpans.push({ span, reg: null, order: allSpans.length })
  const spansByStart = [...allSpans].sort((a, b) => a.span[0] - b.span[0] || a.order - b.order)
  let spanCursor = 0
  let activeSpans = []
  for (const reg of registries) {
    const owner = allSpans
      .filter(one => one.reg !== reg && one.span[0] <= reg.versionAt && reg.versionAt < one.span[1])
      .sort((a, b) => (a.span[1] - a.span[0]) - (b.span[1] - b.span[0]))[0]
    reg.enclosing = owner?.reg ?? null
    reg.enclosingDead = !!owner && !owner.reg
  }
  const { fakeSpans, computedKeySpans, componentsSpans, componentsAllowed } = fakeAndComponents({
    code, withStrings, consts, scopes, classes, patternSpans, importSpans, exportSpans, registries, resolveLocal,
  })
  const tokens = []
  for (const m of code.matchAll(new RegExp(IDENT, 'g'))) {
    const at = m.index
    const ident = m[0]
    const prev = sigBefore(code, at)
    const next = sigAfter(code, at + ident.length)
    const spread = /\.\.\.\s*$/.test(code.slice(Math.max(0, at - 8), at))
    const afterRaw = code.slice(at + ident.length).match(/^[ \t]*(.)/)?.[1] ?? ''
    const beforeOnLine = code.slice(code.lastIndexOf('\n', at) + 1, at).trim()
    const inner = innerBracket[at]
    const bareContext = inner < 0 || scopeStarts.has(inner) || classStarts.has(inner)
    const bare = bareContext
      && (beforeOnLine === '' || /^[;{}]+$/.test(beforeOnLine) || prev === '' || ';{}'.includes(prev))
      && (afterRaw === '' || afterRaw === ';' || afterRaw === '\n' || (next === '}' && ';{}'.includes(prev)))
    const prevWord = wordBefore(code, at)
    const nextWord = wordAt(code, at + ident.length)
    let targetEnd = skipWs(code, at + ident.length)
    while (true) {
      const prop = code.slice(targetEnd).match(new RegExp(`^\\??\\.\\s*${IDENT}`))
      if (prop) { targetEnd = skipWs(code, targetEnd + prop[0].length); continue }
      if (code[targetEnd] === '[') {
        const close = matchBracket(code, targetEnd)
        if (close < 0) break
        targetEnd = skipWs(code, close + 1)
        continue
      }
      break
    }
    const assignTarget = prev !== '.' && !!assignOpAt(code, targetEnd)
    const callOpen = next === '(' ? code.indexOf('(', at + ident.length) : -1
    const methodLike = callOpen >= 0 && sigAfter(code, matchBracket(code, callOpen) + 1) === '{'
    const pascal = /^[A-Z][a-z]/.test(ident) || /^[A-Z][A-Za-z]*[a-z][A-Za-z]*$/.test(ident)
    const weak = pascal && (prev === '!' || prev === '~'
      || /^(?:===|!==|==|!=|<=|>=|<|>)/.test(code.slice(at + ident.length).trimStart())
      || /(?:===|!==|==|!=|<=|>=|<|(?<![-=])>)\s*$/.test(code.slice(0, at))
      || nextWord === 'instanceof' || prevWord === 'instanceof')
    let value = !inSpans(importSpans, at) && !inSpans(exportSpans, at) && !inSpans(quotedSpans, at) && !bare && !weak
      && !bindingAts.has(at)
      && !/\b(?:void|typeof|delete)\s*$/.test(code.slice(Math.max(0, at - 12), at))
      && !['break', 'continue'].includes(prevWord)
      && (prev !== '.' || spread)
      && !(next === ':' && '{,;}'.includes(prev))
      && !(methodLike && '{,;}'.includes(prev))
      && !(methodLike && ['get', 'set', 'async', 'static'].includes(prevWord))
      && !assignTarget
      && code.slice(at + ident.length, at + ident.length + 2) !== '++'
      && code.slice(at + ident.length, at + ident.length + 2) !== '--'
      && code.slice(Math.max(0, at - 2), at) !== '++'
      && code.slice(Math.max(0, at - 2), at) !== '--'
      && !(pascal && inSpans(computedKeySpans, at))
      && !inSpans(fakeSpans, at)
    if (value && inSpans(componentsSpans, at) && !componentsAllowed.has(at)) value = false
    while (spanCursor < spansByStart.length && spansByStart[spanCursor].span[0] <= at) {
      activeSpans.push(spansByStart[spanCursor++])
    }
    activeSpans = activeSpans.filter(one => at < one.span[1])
    const owner = activeSpans
      .sort((x, y) => (x.span[1] - x.span[0]) - (y.span[1] - y.span[0]) || x.order - y.order)[0]
    tokens.push({
      ident, at, value, owner: owner?.reg ?? null, contained: !!owner,
      binding: resolveLocal(ident, at),
    })
  }
  const registriesByBinding = new Map()
  for (const reg of registries) {
    if (!registriesByBinding.has(reg.binding.id)) registriesByBinding.set(reg.binding.id, [])
    registriesByBinding.get(reg.binding.id).push(reg)
  }
  for (const versions of registriesByBinding.values()) {
    versions.sort((a, b) => a.versionAt - b.versionAt)
    versions.forEach((reg, idx) => { reg.prevVersion = versions[idx - 1] ?? null })
  }
  const versionFor = (binding, at) => {
    const versions = registriesByBinding.get(binding.id) ?? []
    const before = versions.filter(r => r.versionAt <= at)
    if (before.length) return before.at(-1)
    if (binding.kind === 'function' || binding.kind === 'var' || binding.kind === 'class') return versions[0] ?? null
    return null
  }
  const paramDefaultDead = token => {
    const fn = functions
      .filter(f => f.paramsStart >= 0 && f.paramsStart <= token.at && token.at < f.paramsEnd)
      .sort((a, b) => (a.paramsEnd - a.paramsStart) - (b.paramsEnd - b.paramsStart))[0]
    if (!fn) return false
    const params = splitTop(code, fn.paramsStart, fn.paramsEnd)
    const idx = params.findIndex(([s, e]) => s <= token.at && token.at < e)
    if (idx < 0) return false
    const [ps, pe] = trimSpan(code, params[idx][0], params[idx][1])
    const pattern = parsePattern(code, ps, pe)
    const bound = patternBindings(pattern)
    const inDefault = bound.some(b => b.defaultStart >= 0 && b.defaultStart <= token.at && token.at < b.defaultEnd)
      || (pattern.defaultStart >= 0 && pattern.defaultStart <= token.at && token.at < pattern.defaultEnd)
    if (!inDefault) return false
    const binding = bindings.find(b => b.func === fn && b.kind === 'function')
      ?? bindings.find(b => b.initStart >= 0 && b.initStart <= fn.start && fn.end <= b.initEnd && b.scopeStart === 0)
    if (!binding || binding.exported) return false
    const uses = tokens.filter(t => t.binding === binding && t.value && t.at !== binding.identAt)
    if (!uses.length) return true
    return uses.every(use => {
      const open = skipWs(code, use.at + use.ident.length)
      if (code[open] !== '(') return false
      const close = matchBracket(code, open)
      if (close < 0) return false
      const args = splitTop(code, open + 1, close).filter(([s, e]) => trimSpan(code, s, e)[0] < trimSpan(code, s, e)[1])
      if (args.some(([s, e]) => code.slice(s, e).trimStart().startsWith('...'))) return false
      if (idx >= args.length) return false
      const arg = code.slice(args[idx][0], args[idx][1]).trim()
      return arg !== 'undefined'
    })
  }
  const importsByLocal = new Map()
  for (const imp of imports) {
    if (!importsByLocal.has(imp.local)) importsByLocal.set(imp.local, [])
    importsByLocal.get(imp.local).push(imp)
  }
  const namespacesByLocal = new Map()
  for (const ns of namespaces) {
    if (!namespacesByLocal.has(ns.local)) namespacesByLocal.set(ns.local, [])
    namespacesByLocal.get(ns.local).push(ns)
  }
  const memberOf = (token, reg = null) => {
    const out = []
    const binding = token.binding
    if (binding?.kind === 'import') {
      for (const imp of importsByLocal.get(token.ident) ?? []) out.push({ kind: 'import', dest: imp.dest, imported: imp.imported })
      for (const ns of namespacesByLocal.get(token.ident) ?? []) {
        if (ns.local !== token.ident) continue
        const after = skipWs(code, token.at + token.ident.length)
        if (code[after] !== '.' && !(code[after] === '?' && code[after + 1] === '.') && code[after] !== '[') {
          const path = reg?.binding?.bound?.path
          const imported = path?.length === 1 && typeof path[0] === 'string' ? path[0] : '*'
          out.push({ kind: 'import', dest: ns.dest, imported })
        }
      }
      return out
    }
    if (binding && binding.kind !== 'param') {
      const reg = versionFor(binding, token.at)
      if (reg) out.push({ kind: 'local', reg })
      if (binding.scopeStart === 0 && binding.scopeEnd === code.length) {
        for (const exportedName of binding.exportedNames ?? []) out.push({ kind: 'own', ident: exportedName })
      }
      return out
    }
    if (!binding && ownExports.has(token.ident)) out.push({ kind: 'own', ident: token.ident })
    return out
  }
  const bareMember = (head, member) => {
    const inner = innerBracket[head.at]
    if (inner >= 0 && !scopeStarts.has(inner) && !classStarts.has(inner)) return false
    const before = code.slice(code.lastIndexOf('\n', head.at) + 1, head.at).trim()
    const after = code.slice(member.at + member.ident.length).match(/^[ \t]*(.)/)?.[1] ?? ''
    return (before === '' || /^[;{}]+$/.test(before)) && (after === '' || after === ';' || after === '\n')
  }
  for (const reg of registries) {
    const seen = new Set()
    const add = member => {
      const key = JSON.stringify(member.kind === 'local' ? { kind: 'local', id: registries.indexOf(member.reg) } : member)
      if (!seen.has(key)) { seen.add(key); reg.members.push(member) }
    }
    tokens.forEach((token, idx) => {
      if (token.owner !== reg || inSpans(reg.excludeSpans, token.at)) return
      if (token.value && !paramDefaultDead(token)) memberOf(token, reg).forEach(add)
      const prevToken = tokens[idx - 1]
      if (!prevToken?.value || bareMember(prevToken, token)) return
      if (!/^\s*\??\.\s*$/.test(code.slice(prevToken.at + prevToken.ident.length, token.at))) return
      for (const ns of namespacesByLocal.get(prevToken.ident) ?? []) {
        if (prevToken.binding?.kind === 'import') add({ kind: 'import', dest: ns.dest, imported: token.ident })
      }
    })
  }
  const roots = new Set()
  for (const token of tokens) {
    if (!token.value || token.contained) continue
    if (token.binding?.kind === 'import') {
      for (const member of memberOf(token)) {
        if (member.kind === 'import') roots.add(`${member.dest}: ${member.imported}`)
      }
    } else if (token.binding && token.binding.kind !== 'param') {
      const reg = versionFor(token.binding, token.at)
      if (reg) reg.liveLocal = true
    }
  }
  tokens.forEach((token, idx) => {
    if (token.contained || inSpans(importSpans, token.at) || inSpans(exportSpans, token.at)) return
    const prevToken = tokens[idx - 1]
    if (!prevToken?.value || prevToken.contained || bareMember(prevToken, token)) return
    if (!/^\s*\??\.\s*$/.test(code.slice(prevToken.at + prevToken.ident.length, token.at))) return
    if (sigBefore(code, prevToken.at) === '.' && !/\.\.\.\s*$/.test(code.slice(Math.max(0, prevToken.at - 8), prevToken.at))) return
    for (const ns of namespacesByLocal.get(prevToken.ident) ?? []) {
      if (prevToken.binding?.kind === 'import') roots.add(`${ns.dest}: ${token.ident}`)
    }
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
  return {
    file, text, code, consts, tokens, registries, roots, reExports, starReExports,
    bindings, exportsList, versionFor, resolveLocal,
  }
}

