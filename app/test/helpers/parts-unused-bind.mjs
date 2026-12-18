import {
  IDENT, strip, sigBefore, sigAfter, matchBracket, topEntries, exprEnd, splitTop, trimSpan,
  stringConsts, componentObject, objectIsComponent, declOf, literalObject, literalArray, valueAtPath,
} from './parts-unused-parse.mjs'
import {
  wordBefore, wordAt, topOperator, parsePattern, patternBindings, parseDeclarators,
  exportedBindings, importLocals, skipWs,
} from './parts-unused-pattern.mjs'

export { literalObject, literalArray, valueAtPath }
export { exportedBindings, importLocals, skipWs, parsePattern, patternBindings, parseDeclarators, topOperator, wordBefore, wordAt }

const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'function', 'return', 'typeof', 'void', 'delete', 'new', 'in', 'of', 'instanceof', 'else', 'do', 'try', 'finally', 'throw', 'case', 'default', 'const', 'let', 'var', 'class', 'extends', 'import', 'export', 'from', 'as', 'async', 'await', 'yield', 'static', 'get', 'set'])
function functionLikes(code) {
  const out = []
  for (const m of code.matchAll(/\bfunction\b/g)) {
    const at = m.index
    if (sigBefore(code, at) === '.' || sigAfter(code, at + 8) === ':') continue
    let i = skipWs(code, at + 8)
    if (code[i] === '*') i = skipWs(code, i + 1)
    const nameMatch = code.slice(i).match(new RegExp(`^${IDENT}`))
    const name = nameMatch && nameMatch[0] !== 'function' ? nameMatch[0] : null
    const nameAt = name ? i : -1
    if (name) i += name.length
    i = skipWs(code, i)
    if (code[i] !== '(') continue
    const paramsEnd = matchBracket(code, i)
    if (paramsEnd < 0) continue
    const bodyStart = skipWs(code, paramsEnd + 1)
    if (code[bodyStart] !== '{') continue
    const bodyEnd = matchBracket(code, bodyStart)
    if (bodyEnd < 0) continue
    const prevWord = wordBefore(code, at)
    const beforeAsync = prevWord === 'async' ? wordBefore(code, code.slice(0, at).lastIndexOf('async')) : ''
    const declAt = prevWord === 'async' ? code.slice(0, at).lastIndexOf('async') : at
    let prevAt = declAt - 1
    while (prevAt >= 0 && /\s/.test(code[prevAt])) prevAt--
    const declaration = ['export', 'default', 'else', 'do'].includes(prevWord) || ['export', 'default'].includes(beforeAsync)
      || ';{}'.includes(sigBefore(code, declAt)) || sigBefore(code, at) === ''
      || (prevAt >= 0 && code.slice(prevAt, declAt).includes('\n') && !'(,=:[!&|?+-*/%<>~^.'.includes(code[prevAt]))
    out.push({ kind: 'function', start: at, end: bodyEnd + 1, name, nameAt, paramsStart: i + 1, paramsEnd, bodyStart, bodyEnd: bodyEnd + 1, declaration })
  }
  for (const m of code.matchAll(/=>/g)) {
    const at = m.index
    let paramsStart = -1
    let paramsEnd = -1
    let start = -1
    let j = at - 1
    while (j >= 0 && /\s/.test(code[j])) j--
    if (code[j] === ')') {
      let depth = 0
      let k = j
      for (; k >= 0; k--) {
        if (code[k] === ')') depth++
        else if (code[k] === '(') { depth--; if (!depth) break }
      }
      if (k < 0) continue
      paramsStart = k + 1
      paramsEnd = j
      start = k
      const before = wordBefore(code, k)
      if (before === 'async') start = code.slice(0, k).lastIndexOf('async')
    } else {
      const before = code.slice(0, j + 1).match(new RegExp(`(${IDENT})$`))
      if (!before) continue
      paramsStart = j + 1 - before[1].length
      paramsEnd = j + 1
      start = paramsStart
    }
    const bodyAt = skipWs(code, at + 2)
    let bodyStart = bodyAt
    let bodyEnd
    if (code[bodyAt] === '{') {
      const close = matchBracket(code, bodyAt)
      if (close < 0) continue
      bodyEnd = close + 1
    } else {
      bodyEnd = exprEnd(code, bodyAt, ',;)]}')
    }
    out.push({ kind: 'arrow', start, end: bodyEnd, name: null, nameAt: -1, paramsStart, paramsEnd, bodyStart, bodyEnd, declaration: false })
  }
  for (const m of code.matchAll(new RegExp(IDENT, 'g'))) {
    const ident = m[0]
    const at = m.index
    if (KEYWORDS.has(ident)) continue
    const open = skipWs(code, at + ident.length)
    if (code[open] !== '(') continue
    const close = matchBracket(code, open)
    if (close < 0) continue
    const bodyStart = skipWs(code, close + 1)
    if (code[bodyStart] !== '{' || code.slice(close + 1, bodyStart).includes('\n')) continue
    const prev = sigBefore(code, at)
    const prevWord = wordBefore(code, at)
    const prefix = ['get', 'set', 'async', 'static'].includes(prevWord)
    if (!'{,;'.includes(prev) && !prefix && prev !== '*') continue
    if (out.some(f => f.bodyStart === bodyStart)) continue
    const bodyEnd = matchBracket(code, bodyStart)
    if (bodyEnd < 0) continue
    out.push({ kind: 'method', start: at, end: bodyEnd + 1, name: ident, nameAt: at, paramsStart: open + 1, paramsEnd: close, bodyStart, bodyEnd: bodyEnd + 1, declaration: false })
  }
  for (const m of code.matchAll(/\bcatch\b/g)) {
    const at = m.index
    if (sigBefore(code, at) === '.') continue
    let i = skipWs(code, at + 5)
    let paramsStart = -1
    let paramsEnd = -1
    if (code[i] === '(') {
      const close = matchBracket(code, i)
      if (close < 0) continue
      paramsStart = i + 1
      paramsEnd = close
      i = skipWs(code, close + 1)
    }
    if (code[i] !== '{') continue
    const bodyEnd = matchBracket(code, i)
    if (bodyEnd < 0) continue
    out.push({ kind: 'catch', start: at, end: bodyEnd + 1, name: null, nameAt: -1, paramsStart, paramsEnd, bodyStart: i, bodyEnd: bodyEnd + 1, declaration: false })
  }
  return out.sort((a, b) => a.start - b.start || b.end - a.end)
}

function classLikes(code) {
  const out = []
  for (const m of code.matchAll(/\bclass\b/g)) {
    const at = m.index
    if (sigBefore(code, at) === '.' || sigAfter(code, at + 5) === ':') continue
    let i = skipWs(code, at + 5)
    const nameMatch = code.slice(i).match(new RegExp(`^${IDENT}`))
    const name = nameMatch && nameMatch[0] !== 'extends' ? nameMatch[0] : null
    const nameAt = name ? i : -1
    if (name) i += name.length
    let depth = 0
    let bodyStart = -1
    for (let j = i; j < code.length; j++) {
      if ('(['.includes(code[j])) depth++
      else if (')]'.includes(code[j])) depth--
      else if (code[j] === '{' && depth === 0) { bodyStart = j; break }
      else if (code[j] === ';' && depth === 0) break
    }
    if (bodyStart < 0) continue
    const bodyEnd = matchBracket(code, bodyStart)
    if (bodyEnd < 0) continue
    const prevWord = wordBefore(code, at)
    let prevAt = at - 1
    while (prevAt >= 0 && /\s/.test(code[prevAt])) prevAt--
    const declaration = ['export', 'default'].includes(prevWord) || ';{}'.includes(sigBefore(code, at)) || sigBefore(code, at) === ''
      || (prevAt >= 0 && code.slice(prevAt, at).includes('\n') && !'(,=:[!&|?+-*/%<>~^.'.includes(code[prevAt]))
    out.push({ start: at, end: bodyEnd + 1, name, nameAt, extendsStart: i, extendsEnd: bodyStart, bodyStart, bodyEnd: bodyEnd + 1, declaration })
  }
  return out
}

export function collectBindings(code, imports = []) {
  const functions = functionLikes(code)
  const classes = classLikes(code)
  const bodyBraces = new Map()
  for (const f of functions) if (code[f.bodyStart] === '{') bodyBraces.set(f.bodyStart, f.kind === 'catch' ? 'catch' : 'function')
  const scopes = [{ start: 0, end: code.length, kind: 'module' }]
  for (let i = 0; i < code.length; i++) {
    if (code[i] !== '{') continue
    const close = matchBracket(code, i)
    if (close < 0) continue
    let kind = bodyBraces.get(i)
    if (!kind) {
      const prev = sigBefore(code, i)
      const prevWord = wordBefore(code, i)
      if (prev === ')' || ['else', 'try', 'finally', 'do'].includes(prevWord) || ';{}'.includes(prev) || prev === '') kind = 'block'
      else continue
    }
    scopes.push({ start: i, end: close + 1, kind })
  }
  const enclosing = (at, kinds) => scopes
    .filter(s => s.start <= at && at < s.end && (!kinds || kinds.includes(s.kind)))
    .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0] ?? scopes[0]
  const bindings = []
  let nextId = 1
  const add = binding => { binding.id = nextId++; bindings.push(binding); return binding }
  for (const imp of imports) add({ ident: imp.local, identAt: imp.identAt ?? -1, kind: 'import', scopeStart: 0, scopeEnd: code.length, exported: false })
  for (const f of functions) {
    if (f.paramsStart < 0) continue
    for (const [s, e] of splitTop(code, f.paramsStart, f.paramsEnd)) {
      const [a, b] = trimSpan(code, s, e)
      if (a >= b) continue
      const pattern = parsePattern(code, a, b)
      for (const bound of patternBindings(pattern)) {
        add({
          ident: bound.ident, identAt: bound.identAt, kind: 'param', scopeStart: f.paramsStart, scopeEnd: f.bodyEnd,
          exported: false, pattern, bound, func: f,
        })
      }
    }
    if (f.kind === 'function' && f.name) {
      const scope = f.declaration ? enclosing(f.start - 1) : { start: f.paramsStart, end: f.bodyEnd }
      add({
        ident: f.name, identAt: f.nameAt, kind: 'function', scopeStart: scope.start, scopeEnd: scope.end,
        exported: wordBefore(code, f.start) === 'export' || (wordBefore(code, f.start) === 'async' && wordBefore(code, code.slice(0, f.start).lastIndexOf('async')) === 'export'),
        func: f, initStart: f.start, initEnd: f.end,
      })
    }
  }
  for (const cls of classes) {
    if (!cls.name) continue
    const scope = cls.declaration ? enclosing(cls.start - 1) : { start: cls.bodyStart, end: cls.bodyEnd }
    add({
      ident: cls.name, identAt: cls.nameAt, kind: 'class', scopeStart: scope.start, scopeEnd: scope.end,
      exported: wordBefore(code, cls.start) === 'export', cls, initStart: cls.start, initEnd: cls.end,
    })
  }
  for (const m of code.matchAll(/\b(const|let|var)\b/g)) {
    const at = m.index
    const kind = m[1]
    if (sigBefore(code, at) === '.' || ':('.includes(sigAfter(code, at + kind.length))) continue
    const exported = wordBefore(code, at) === 'export'
    const declarators = parseDeclarators(code, at + kind.length)
    let loopScope = null
    const openParen = code.lastIndexOf('(', at)
    if (openParen >= 0 && wordBefore(code, openParen) === 'for' && matchBracket(code, openParen) > at) {
      const closeParen = matchBracket(code, openParen)
      const bodyAt = skipWs(code, closeParen + 1)
      let bodyEnd
      if (code[bodyAt] === '{') bodyEnd = matchBracket(code, bodyAt) + 1
      else bodyEnd = exprEnd(code, bodyAt, ';')
      loopScope = { start: openParen, end: bodyEnd }
    }
    for (const decl of declarators) {
      const scope = kind === 'var'
        ? enclosing(at, ['function', 'module'])
        : loopScope ?? enclosing(at)
      if (decl.ident) {
        add({
          ident: decl.ident, identAt: decl.identAt, kind, scopeStart: scope.start, scopeEnd: scope.end,
          exported, initStart: decl.initStart, initEnd: decl.initEnd, declStart: at,
        })
      } else if (decl.pattern) {
        for (const bound of patternBindings(decl.pattern)) {
          add({
            ident: bound.ident, identAt: bound.identAt, kind, scopeStart: scope.start, scopeEnd: scope.end,
            exported, initStart: decl.initStart, initEnd: decl.initEnd, pattern: decl.pattern, bound, declStart: at,
          })
        }
      }
    }
  }
  return { bindings, functions, classes, scopes }
}

export function resolveBinding(bindings, ident, at) {
  const candidates = bindings.filter(b => b.ident === ident && b.scopeStart <= at && at < b.scopeEnd)
  if (!candidates.length) return null
  return candidates.sort((a, b) => (a.scopeEnd - a.scopeStart) - (b.scopeEnd - b.scopeStart) || b.identAt - a.identAt)[0]
}

const pascal = ident => /^[A-Z][a-z]/.test(ident ?? '') || /^[A-Z][A-Za-z]*[a-z][A-Za-z]*$/.test(ident ?? '')

function isRenderFunction(code, start, end) {
  const seg = code.slice(start, end)
  return /\breturn\b\s*\(?\s*(?:\b(?:h|createVNode|createElement|jsx|jsxs)\s*\(|\[\s*(?:h|createVNode|createElement)\s*\()/.test(seg)
    || /\breturn\b\s*\(?\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\(?\s*(?:h|createVNode|createElement|jsx|jsxs)\s*\(/.test(seg)
    || /=>\s*(?:\(?\s*(?:h|createVNode|createElement|jsx|jsxs)\s*\()/.test(seg)
    || /\bdefineComponent\s*\(/.test(seg)
}

export function isComponentExpr(code, start, end, ctx, seen = new Set()) {
  let [a, b] = trimSpan(code, start, end)
  if (a >= b) return false
  while (code[a] === '(' && matchBracket(code, a) === b - 1) [a, b] = trimSpan(code, a + 1, b - 1)
  const seg = code.slice(a, b)
  const ternary = topOperator(code, a, b, ['?'])
  if (ternary && code[ternary.at + 1] !== '.' && code[ternary.at + 1] !== '?') {
    let depth = 0
    let nested = 0
    for (let i = ternary.at + 1; i < b; i++) {
      if ('([{'.includes(code[i])) depth++
      else if (')]}'.includes(code[i])) depth--
      else if (depth === 0 && code[i] === '?') nested++
      else if (depth === 0 && code[i] === ':') {
        if (!nested) return isComponentExpr(code, ternary.at + 1, i, { ...ctx, exportedName: null }, seen)
          || isComponentExpr(code, i + 1, b, { ...ctx, exportedName: null }, seen)
        nested--
      }
    }
  }
  const logical = topOperator(code, a, b, ['||', '&&', '??'])
  if (logical) {
    const left = isComponentExpr(code, a, logical.at, { ...ctx, exportedName: null }, seen)
    const right = isComponentExpr(code, logical.at + 2, b, { ...ctx, exportedName: null }, seen)
    return logical.op === '&&' ? right : left || right
  }
  const assign = topOperator(code, a, b, ['='])
  if (assign) return isComponentExpr(code, assign.at + 1, b, ctx, seen)
  if (/^(?:await|yield)\b/.test(seg)) return isComponentExpr(code, a + seg.match(/^(?:await|yield)\s*/)[0].length, b, ctx, seen)
  if (code[a] === '{' && matchBracket(code, a) === b - 1) {
    if (objectIsComponent(code, { start: a, end: b - 1 }, new Set(seen), ctx.consts)) return true
    const keys = topEntries(code, a, b - 1, ctx.consts).map(e => e.key)
    if (keys.some(k => ['props', 'emits', 'data', 'computed', 'methods', 'watch', 'components', 'directives', 'inject', 'provide', 'mounted', 'created', 'beforeMount', 'updated', 'unmounted', 'inheritAttrs'].includes(k))) return true
    return pascal(ctx.exportedName)
  }
  if (code[a] === '[' && matchBracket(code, a) === b - 1) return pascal(ctx.exportedName)
  if (/^(?:async\s+)?function\b/.test(seg) || seg.includes('=>') && topOperator(code, a, b, ['=>'])) {
    return pascal(ctx.exportedName) || isRenderFunction(code, a, b)
  }
  if (/^class\b/.test(seg)) {
    return pascal(ctx.exportedName) || /\bextends\s+[\w$.]*Component\b/.test(seg) || /\brender\s*\(/.test(seg)
  }
  const call = seg.match(new RegExp(`^(${IDENT}(?:\\s*\\.\\s*${IDENT})*)\\s*\\(`))
  if (call) {
    const callee = call[1].replace(/\s/g, '')
    if (/(?:^|\.)(?:defineComponent|defineAsyncComponent)$/.test(callee)) return true
    const open = code.indexOf('(', a)
    const close = matchBracket(code, open)
    if (close === b - 1) {
      for (const [s, e] of splitTop(code, open + 1, close)) {
        if (isComponentExpr(code, s, e, { ...ctx, exportedName: null }, seen)) return true
      }
    }
    return pascal(ctx.exportedName)
  }
  if (/^new\b/.test(seg)) return pascal(ctx.exportedName)
  const ident = seg.match(new RegExp(`^${IDENT}$`))
  if (ident) {
    const binding = ctx.topBindings?.get(ident[0])
    if (!binding) return pascal(ctx.exportedName) || ctx.aliasStrict === true
    if (binding.kind === 'import') return true
    if (seen.has(ident[0])) return false
    seen.add(ident[0])
    return bindingIsComponent(code, binding, ctx, seen)
  }
  const member = seg.match(new RegExp(`^(${IDENT})((?:\\s*\\.\\s*${IDENT}|\\s*\\[\\s*['"][A-Za-z_$][\\w$]*['"]\\s*\\])+)$`))
  if (member) {
    const obj = componentObject(code, a, new Set(seen))
    if (obj && objectIsComponent(code, obj, new Set(seen), ctx.consts)) return true
    const decl = declOf(code, member[1])
    if (decl) {
      const path = [...member[2].matchAll(new RegExp(IDENT + String.raw`|\[\s*['"]([A-Za-z_$][\w$]*)['"]\s*\]`, 'g'))].map(m => m[1] ?? m[0])
      const value = valueAtPath(code, decl.initStart, decl.initEnd, path, ctx)
      if (value.span && !value.unknown) return isComponentExpr(code, value.span[0], value.span[1], { ...ctx, exportedName: null }, seen)
    }
    return pascal(ctx.exportedName)
  }
  return false
}

export function bindingIsComponent(code, binding, ctx, seen = new Set()) {
  if (binding.kind === 'import') return true
  if (binding.kind === 'function') return pascal(ctx.exportedName) || isRenderFunction(code, binding.initStart, binding.initEnd)
  if (binding.kind === 'class') return isComponentExpr(code, binding.initStart, binding.initEnd, ctx, seen)
  if (binding.pattern && binding.bound) return patternValueIsComponent(code, binding, ctx, seen)
  if (binding.initStart >= 0) {
    const seg = code.slice(binding.initStart, binding.initEnd).trim()
    if (new RegExp(`^${IDENT}$`).test(seg) && ctx.topBindings?.get(seg)?.kind === 'import') return true
    if (isComponentExpr(code, binding.initStart, binding.initEnd, ctx, seen)) return true
  }
  for (const span of assignmentSpans(code, binding.ident)) {
    if (isComponentExpr(code, span[0], span[1], ctx, new Set(seen))) return true
  }
  return false
}

export function patternValueIsComponent(code, binding, ctx, seen = new Set()) {
  const bound = binding.bound
  if (binding.initStart < 0) return pascal(ctx.exportedName)
  const value = valueAtPath(code, binding.initStart, binding.initEnd, bound.path, ctx)
  if (value.rest) {
    const obj = literalObject(code, value.span[0], value.span[1], ctx)
    if (obj && objectIsComponent(code, obj, new Set(seen), ctx.consts)) return true
    return pascal(ctx.exportedName)
  }
  if (value.missing) {
    return bound.defaultStart >= 0
      ? isComponentExpr(code, bound.defaultStart, bound.defaultEnd, ctx, seen)
      : false
  }
  if (value.unknown) {
    if (bound.defaultStart >= 0 && isComponentExpr(code, bound.defaultStart, bound.defaultEnd, { ...ctx, exportedName: null }, seen)) return true
    return pascal(ctx.exportedName)
  }
  return isComponentExpr(code, value.span[0], value.span[1], ctx, seen)
}

const assignmentCache = new Map()
export function assignmentSpans(code, ident) {
  let byIdent = assignmentCache.get(code)
  if (!byIdent) {
    if (assignmentCache.size > 60) assignmentCache.clear()
    byIdent = new Map()
    assignmentCache.set(code, byIdent)
    const re = new RegExp(`(?:^|[;\\n{}])\\s*(${IDENT})\\s*=(?![=>])`, 'g')
    for (const m of code.matchAll(re)) {
      const start = m.index + m[0].length
      if (!byIdent.has(m[1])) byIdent.set(m[1], [])
      byIdent.get(m[1]).push([start, exprEnd(code, start)])
    }
  }
  return byIdent.get(ident) ?? []
}

export function componentNames(text, pre = null) {
  const code = pre?.code ?? strip(text, false)
  const consts = pre?.consts ?? stringConsts(text)
  const bindings = pre?.bindings ?? collectBindings(code, importLocals(text)).bindings
  const topBindings = new Map()
  for (const binding of bindings) {
    if (binding.scopeStart === 0 && binding.scopeEnd === code.length && !topBindings.has(binding.ident)) topBindings.set(binding.ident, binding)
  }
  const names = new Set()
  for (const exp of pre?.exportsList ?? exportedBindings(text)) {
    if (!exp.exportedName || exp.kind === 'reexport' || exp.kind === 'star') continue
    const ctx = { consts, topBindings, exportedName: exp.exportedName }
    let strict = false
    if (exp.kind === 'default') strict = true
    else if (exp.pattern && exp.bound) {
      const binding = bindings.find(b => b.identAt === exp.identAt)
      strict = binding ? patternValueIsComponent(code, binding, ctx) : pascal(exp.exportedName)
    } else if (exp.kind === 'list') {
      const binding = topBindings.get(exp.local)
      strict = !binding ? pascal(exp.exportedName) : bindingIsComponent(code, binding, ctx)
    } else if (['function', 'class', 'async'].includes(exp.kind)) {
      const binding = topBindings.get(exp.local)
      strict = binding ? bindingIsComponent(code, binding, ctx) : pascal(exp.exportedName)
    } else if (exp.initStart >= 0) {
      const seg = code.slice(exp.initStart, exp.initEnd).trim()
      if (new RegExp(`^${IDENT}$`).test(seg) && topBindings.get(seg)?.kind === 'import') strict = true
      else strict = isComponentExpr(code, exp.initStart, exp.initEnd, ctx)
      if (!strict) {
        for (const span of assignmentSpans(code, exp.local)) {
          if (isComponentExpr(code, span[0], span[1], ctx)) { strict = true; break }
        }
      }
    } else {
      for (const span of assignmentSpans(code, exp.local)) {
        if (isComponentExpr(code, span[0], span[1], ctx)) { strict = true; break }
      }
    }
    if (strict) names.add(exp.exportedName)
  }
  return names
}
