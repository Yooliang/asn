import { babelParse } from 'vue/compiler-sfc'

const METHODS = new Set(['log', 'info', 'warn', 'error', 'debug'])
const FIELDS = new Set(['op', 'id', 'node', 'status', 'name'])
const ESCAPES = new Set(['globalThis', 'self', 'window', 'global', 'process', 'eval', 'Function', 'Reflect', 'reportError', 'arguments'])
const DENO = new Set(['env', 'serve'])
const SETTINGS = new Set(['ASN_LINK', 'ASN_LINK_ENABLED', 'ASN_LINK_UPLINK_ENABLED', 'ASN_PROXY_KEY'])
const BINDING_CALLS = new Set(['ASN_LINK.get', 'ASN_LINK.idFromName'])
const STORAGE_READS = new Set(['get', 'delete', 'setAlarm'])
const STORED = new Set(['LINK_REVOKED_KEY, revoked', 'LINK_USED_KEY, used', 'LINK_USED_KEY, used.set(jti, exp)', 'LINK_GONE_KEY, gone'])
const ATTACHED = /^(0|crypto\.randomUUID\(\)|claims\.(exp|iat)|(Number\()?req\.headers\.get\(LINK_H_\w+\)\)?|(now|nowSec\(\)) \+ LINK_CONN_SECONDS|endsAt\((now|nowSec\(\)), (until|claims\.until)\)|\[minute, used \+ 1\]|kinds\.get\(msg\.kind\) \?\? \[\]|LINK_NEWS\.get\(Math\.min\(msg\.news, LINK_NEWS_TOP\)\)\?\.get\(msg\.kind\) \?\? \[\])$/
const ATTACHED_SPREADS = new Set(['uplinkOn(this.env) ? { up, ...uplinkIdentity(req) } : {}', 'uplink && claims.key ? { key: claims.key } : {}'])
const IMPORTS = /^\.\/(link_\w+|action_retry|signal|presence_token|http_json|attachments|attachment_url|groups|mail_tips|rooms|owner_sign|web_session|web_pin)\.ts$/
const ENTRY_IMPORTS = /^(\.\.\/_shared\/\w+\.ts|jsr:@supabase\/supabase-js@2)$/
const TS_CODE = /^TS(EnumDeclaration|ModuleDeclaration|ImportEqualsDeclaration|ExportAssignment)$/
const LOOKS_ONLY = /^(ExpressionStatement|IfStatement|WhileStatement|DoWhileStatement|SwitchStatement|UnaryExpression|BinaryExpression|TemplateLiteral|SpreadElement)$/
const ONLY_READS = new Set(['JSON.stringify', 'console.log', 'console.info', 'console.warn', 'console.error', 'console.debug'])
const WRAPPERS = new Set(['TSTypeAssertion', 'TSInstantiationExpression', 'TSAsExpression', 'TSNonNullExpression', 'TSSatisfiesExpression', 'ParenthesizedExpression', 'AwaitExpression'])

const isNode = (v) => v !== null && typeof v === 'object' && typeof v.type === 'string'
const isFunction = (n) => /Function|^ClassMethod$|^ObjectMethod$/.test(n.type) && !n.type.startsWith('TS')
const isMember = (n) => n?.type === 'MemberExpression' || n?.type === 'OptionalMemberExpression'
const isCall = (n) => n?.type === 'CallExpression' || n?.type === 'OptionalCallExpression' || n?.type === 'NewExpression'
const bare = (n) => { let at = n; while (at && WRAPPERS.has(at.type)) at = at.expression ?? at.argument; return at }

function childrenOf(node) {
  const out = []
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'extra' || key.endsWith('Comments')) continue
    for (const v of Array.isArray(value) ? value : [value]) if (isNode(v)) out.push(v)
  }
  return out
}

function load(src) {
  const root = babelParse(src, { sourceType: 'module', plugins: ['typescript'] }).program
  const parents = new Map()
  const nodes = []
  const visit = (node, parent) => {
    if (node.type.startsWith('TS') && !WRAPPERS.has(node.type) && !TS_CODE.test(node.type) && node.type !== 'TSParameterProperty') return
    parents.set(node, parent)
    nodes.push(node)
    for (const child of childrenOf(node)) visit(child, node)
  }
  visit(root, null)
  return { nodes, parents, text: (n) => src.slice(n.start, n.end).replace(/\s+/g, ' ') }
}

const wordOf = (n) => n?.name
const propOf = (n) => (n.computed ? (n.property.type === 'StringLiteral' ? n.property.value : null) : wordOf(n.property) ?? null)
const keyOf = (p) => (p.computed ? null : wordOf(p.key) ?? p.key?.value ?? null)

function namesIn(pattern, path = null) {
  if (!pattern) return []
  if (pattern.type === 'Identifier') return [{ word: wordOf(pattern), id: pattern, path }]
  if (pattern.type === 'AssignmentPattern') return namesIn(pattern.left, path)
  if (pattern.type === 'TSParameterProperty') return namesIn(pattern.parameter, path)
  if (pattern.type === 'ObjectPattern') return pattern.properties.flatMap((p) => (p.type === 'ObjectProperty' ? namesIn(p.value, path === null ? keyOf(p) ?? '?' : '?') : namesIn(p.argument, '?')))
  if (pattern.type === 'ArrayPattern') return pattern.elements.flatMap((p) => namesIn(p, '?'))
  if (pattern.type === 'RestElement') return namesIn(pattern.argument, '?')
  return []
}

function declaredBy(statement) {
  const node = /^Export(Named|Default)Declaration$/.test(statement.type) ? statement.declaration : statement
  if (!node) return []
  if (node.type === 'VariableDeclaration') return node.declarations.flatMap((d) => namesIn(d.id).map((n) => ({ ...n, kind: node.kind, init: d.init })))
  if (node.type === 'FunctionDeclaration' && node.id) return [{ word: wordOf(node.id), id: node.id, kind: 'function', fn: node, path: null }]
  if (node.type === 'ClassDeclaration' && node.id) return [{ word: wordOf(node.id), id: node.id, kind: 'class', path: null }]
  if (node.type === 'ImportDeclaration') return node.specifiers.map((s) => ({ word: wordOf(s.local), id: s.local, kind: 'import', path: null }))
  return []
}

function scopeNames(node) {
  if (isFunction(node)) return node.params.flatMap((p, index) => namesIn(p).map((n) => ({ ...n, kind: 'param', fn: node, index })))
  if (node.type === 'CatchClause') return namesIn(node.param).map((n) => ({ ...n, kind: 'catch' }))
  if (node.type === 'Program' || node.type === 'BlockStatement') return node.body.flatMap(declaredBy)
  if (node.type === 'SwitchCase') return node.consequent.flatMap(declaredBy)
  const head = node.type === 'ForStatement' ? node.init : /^For(Of|In)Statement$/.test(node.type) ? node.left : null
  return head ? declaredBy(head).map((n) => ({ ...n, kind: 'loop' })) : []
}

function isReference(node, parent) {
  if (node.type !== 'Identifier' || !parent) return false
  if (isMember(parent) && parent.property === node) return parent.computed
  if ((parent.type === 'ObjectProperty' || parent.type === 'ObjectMethod' || parent.type === 'ClassMethod' || parent.type === 'ClassProperty') && parent.key === node) return parent.computed || parent.value === node
  return !/^(Import|Export)\w*Specifier$|^LabeledStatement$|^BreakStatement$|^ContinueStatement$/.test(parent.type)
}

function flow({ nodes, parents }, trustImports) {
  const cache = new Map()
  const namesAt = (scope) => { if (!cache.has(scope)) cache.set(scope, scopeNames(scope)); return cache.get(scope) }
  const find = (id) => {
    for (let at = parents.get(id); at; at = parents.get(at)) {
      const hit = namesAt(at).find((d) => d.word === wordOf(id))
      if (hit) return hit
    }
    return null
  }
  const refs = Map.groupBy(nodes.filter((n) => isReference(n, parents.get(n))), wordOf)
  const used = new Map()
  const uses = (d) => {
    if (!used.has(d.id)) used.set(d.id, (refs.get(d.word) ?? []).filter((n) => n !== d.id && find(n)?.id === d.id))
    return used.get(d.id)
  }

  const isPart = (at) => isMember(parents.get(at)) && parents.get(at).object === at

  function climb(n) {
    let at = n
    let whole = true
    while (WRAPPERS.has(parents.get(at).type) || isPart(at)) {
      if (isPart(at)) whole = false
      at = parents.get(at)
    }
    return { at, up: parents.get(at), whole }
  }

  function changedAt(at, up) {
    if (up.left === at && /^AssignmentExpression$|^For(Of|In)Statement$/.test(up.type)) return true
    if (/^(UpdateExpression|ArrayPattern|RestElement|AssignmentPattern)$/.test(up.type) || (up.type === 'UnaryExpression' && up.operator === 'delete')) return true
    if (up.type === 'ObjectProperty' && parents.get(up).type === 'ObjectPattern') return true
    return isCall(up) && up.arguments[0] === at && isMember(up.callee) && wordOf(up.callee.object) === 'Object'
  }

  function isGiven(raw) {
    let n = bare(raw)
    while (isMember(n)) n = bare(n.object)
    const d = n?.type === 'Identifier' ? find(n) : null
    if (d?.kind !== 'param' || d.path !== null || uses(d).some((u) => changedAt(climb(u).at, climb(u).up))) return false
    return callsOf(d.fn)?.every((call) => isGiven(call.arguments[d.index])) ?? false
  }

  function handedTo(call, at, seen, boxed = false) {
    const callee = bare(call.callee)
    const index = call.arguments.indexOf(at)
    if (isMember(callee)) return !(ONLY_READS.has(`${wordOf(callee.object)}.${propOf(callee)}`) && !find(callee.object)) && !isGiven(callee.object)
    if (callee.type !== 'Identifier' || call.arguments.slice(0, index).some((a) => a.type === 'SpreadElement')) return true
    const d = find(callee)
    if (d?.kind === 'import') return !trustImports
    const fn = d ? functionOf(callee) : null
    const param = fn?.params[index]
    if (!param) return true
    if (param.type === 'ObjectPattern') return boxed
    const inside = namesAt(fn).find((p) => p.index === index && p.path === null)
    return param.type === 'RestElement' || !inside || touched(inside, seen) || (boxed && partsTouched(inside))
  }

  function handedOver(at, up, seen) {
    if (up.type === 'TemplateLiteral' && parents.get(up).type === 'TaggedTemplateExpression') return true
    if (LOOKS_ONLY.test(up.type) || (up.type === 'ConditionalExpression' && up.test === at)) return false
    if (/^(LogicalExpression|ConditionalExpression)$/.test(up.type) || WRAPPERS.has(up.type)) return handedOver(up, parents.get(up), seen)
    if (isMember(up)) return up.object === at && changedAt(climb(at).at, climb(at).up)
    if (isCall(up)) return up.callee !== at && handedTo(up, at, seen)
    const box = up.type === 'ObjectProperty' && up.value === at ? parents.get(up) : null
    if (box && isCall(parents.get(box)) && parents.get(box).callee !== box) return handedTo(parents.get(box), box, seen, true)
    if (up.type !== 'VariableDeclarator') return up.type !== 'ForInStatement'
    return up.id.type === 'Identifier' ? touched(find(up.id), seen) : up.id.type !== 'ObjectPattern'
  }

  function touched(d, seen = new Set()) {
    if (seen.has(d.id)) return false
    const next = new Set(seen).add(d.id)
    return uses(d).some((n) => {
      const { at, up, whole } = climb(n)
      return changedAt(at, up) || (whole && handedOver(at, up, next))
    })
  }

  const partsTouched = (d) => uses(d).some((n) => {
    const { at, up, whole } = climb(n)
    return up.type === 'VariableDeclarator' ? !whole || up.id.type !== 'Identifier' : !whole && up.type !== 'ObjectProperty' && !(isCall(up) && find(bare(up.callee))?.kind === 'import') && handedOver(at, up, new Set())
  })

  function isOutside(raw) {
    let n = bare(raw)
    while (isMember(n)) n = bare(n.object)
    const d = n?.type === 'Identifier' ? find(n) : null
    if (!d || d.path !== null || touched(d) || partsTouched(d)) return false
    if (d.kind === 'const') return bare(d.init)?.type === 'CallExpression' && find(bare(d.init).callee)?.kind === 'import'
    return d.kind === 'param' && (callsOf(d.fn)?.every((call) => isOutside(call.arguments[d.index])) ?? false)
  }

  function functionOf(id) {
    const d = find(id)
    if (!d || touched(d)) return null
    if (d.kind === 'function') return d.fn
    const init = d.kind === 'const' && d.path === null ? bare(d.init) : null
    return init && isFunction(init) ? init : null
  }

  function callsOf(fn) {
    const holder = fn.type === 'FunctionDeclaration' ? fn : parents.get(fn)
    if (fn.type !== 'FunctionDeclaration' && holder?.type !== 'VariableDeclarator') return null
    const d = holder.id?.type === 'Identifier' ? find(holder.id) : null
    if (!d) return null
    const calls = uses(d).map((n) => (parents.get(n).type === 'CallExpression' && parents.get(n).callee === n ? parents.get(n) : null))
    return calls.includes(null) ? null : calls
  }

  function returnsOf(fn) {
    if (fn.body.type !== 'BlockStatement') return [fn.body]
    const own = (n) => { let at = parents.get(n); while (!isFunction(at)) at = parents.get(at); return at === fn }
    return nodes.filter((n) => n.type === 'ReturnStatement' && own(n)).map((n) => n.argument)
  }

  const isFixed = (raw) => {
    const n = bare(raw)
    if (!n) return false
    if (/^(String|Numeric|Boolean|Null)Literal$/.test(n.type)) return true
    if (n.type === 'TemplateLiteral') return n.expressions.length === 0
    return n.type === 'ConditionalExpression' && isFixed(n.consequent) && isFixed(n.alternate)
  }

  const isReply = (raw) => {
    const n = bare(raw)
    if (n?.type !== 'CallExpression') return false
    if (isMember(n.callee)) return propOf(n.callee) === 'rpc' && isOutside(n.callee.object)
    const returned = wordOf(n.callee) === 'rpc' && functionOf(n.callee) ? returnsOf(functionOf(n.callee)) : []
    return returned.length > 0 && returned.every(isReply)
  }

  const isData = (d) => d?.kind === 'const' && d.path === 'data' && isReply(d.init) && !touched(d)

  const rowsTouched = (d) => uses(d).some((n) => {
    let at = n
    while (WRAPPERS.has(parents.get(at).type) || parents.get(at).type === 'LogicalExpression') at = parents.get(at)
    const up = parents.get(at)
    if (LOOKS_ONLY.test(up.type) && up.type !== 'SpreadElement') return false
    if (!isPart(at)) return true
    const call = parents.get(up)
    if (propOf(up) === 'length') return false
    const each = propOf(up) === 'map' && isCall(call) && call.callee === up ? call.arguments[0] : null
    if (!each || !isFunction(each) || each.params.length > 2) return true
    return namesAt(each).some((p) => p.index === 0 && p.path === null && touched(p))
  })

  function isRows(raw) {
    const n = bare(raw)
    if (n?.type === 'LogicalExpression') return isRows(n.left) && isRows(n.right)
    return n?.type === 'Identifier' ? isData(find(n)) && !rowsTouched(find(n)) : n?.type === 'ArrayExpression' && n.elements.length === 0
  }

  function isRowOf(d) {
    const call = parents.get(d.fn)
    return d.index === 0 && isCall(call) && call.arguments[0] === d.fn && isMember(call.callee) && propOf(call.callee) === 'map' && isRows(call.callee.object)
  }

  const onlyOne = (word) => {
    const all = nodes.flatMap(scopeNames).filter((d) => d.word === word)
    if (all.length !== 1 || all[0].kind !== 'const' || touched(all[0])) return false
    let from = bare(all[0].init)
    while (isMember(from)) from = bare(from.object)
    return from?.type !== 'Identifier' || !find(from) || !touched(find(from))
  }

  function cleanValue(raw, seen) {
    const n = bare(raw)
    if (!n || seen.has(n)) return false
    const next = new Set(seen).add(n)
    if (isFixed(n)) return true
    if (n.type === 'ConditionalExpression') return cleanValue(n.consequent, next) && cleanValue(n.alternate, next)
    if (n.type === 'CallExpression' && n.callee.type === 'Identifier') {
      const fn = functionOf(n.callee)
      const returned = fn ? returnsOf(fn) : []
      return returned.length > 0 && returned.every(isFixed)
    }
    if (isMember(n)) return FIELDS.has(propOf(n)) && cleanField(n.object, propOf(n), next)
    if (n.type !== 'Identifier') return false
    const d = find(n)
    if (!d || touched(d)) return false
    if (d.kind === 'const') return d.path === null ? cleanValue(d.init, next) : FIELDS.has(d.path) && cleanField(d.init, d.path, next)
    if (d.kind !== 'param' || d.path !== null || !FIELDS.has(wordOf(n))) return false
    return callsOf(d.fn)?.every((call) => cleanValue(call.arguments[d.index], next)) ?? false
  }

  function cleanField(raw, field, seen) {
    const n = bare(raw)
    if (!n || seen.has(n)) return false
    const next = new Set(seen).add(n)
    if (n.type === 'ConditionalExpression') return cleanField(n.consequent, field, next) && cleanField(n.alternate, field, next)
    if (n.type === 'CallExpression') {
      if (field !== 'status') return false
      return isMember(n.callee) ? propOf(n.callee) === 'fetch' && isOutside(n.callee.object) : wordOf(n.callee) === 'fetch' && !find(n.callee)
    }
    if (n.type === 'ObjectExpression') {
      if (n.properties.some((p) => p.type === 'ObjectMethod' || keyOf(p) === '__proto__' || isFunction(bare(p.value) ?? p))) return false
      const last = n.properties.findLastIndex((p) => p.type === 'SpreadElement' || p.computed || keyOf(p) === field)
      const p = n.properties[last]
      if (!p) return true
      if (p.type === 'SpreadElement') return cleanField(p.argument, field, next)
      return p.type === 'ObjectProperty' && !p.computed && cleanValue(p.value, next)
    }
    if (n.type !== 'Identifier') return false
    const d = find(n)
    if (!d || touched(d)) return false
    if (d.kind === 'catch') return field === 'name' && d.path === null
    if (field === 'name') return false
    if (d.kind === 'const') return d.path === null ? cleanField(d.init, field, next) : isData(d)
    if (d.kind !== 'param' || d.path !== null) return false
    if (isRowOf(d)) return true
    return callsOf(d.fn)?.every((call) => cleanField(call.arguments[d.index], field, next)) ?? false
  }

  function caught(node, seen = new Set()) {
    for (let at = node; parents.get(at); at = parents.get(at)) {
      const up = parents.get(at)
      if (up.type === 'TryStatement' && up.block === at && up.handler) return true
      if (!isFunction(up)) continue
      const calls = seen.has(up) ? null : callsOf(up)
      return Boolean(calls?.length) && calls.every((call) => caught(call, new Set(seen).add(up)))
    }
    return false
  }

  const constInit = (raw, whole) => {
    const d = raw?.type === 'Identifier' ? find(raw) : null
    return d?.kind === 'const' && d.path === null && !(whole && touched(d)) ? bare(d.init) : raw
  }

  return { constInit, find, caught, onlyOne, isClean: (n) => cleanValue(n, new Set()) }
}

export function logLeaks(src, { strict = true, known = '' } = {}) {
  const tree = load(src)
  const { nodes, parents, text } = tree
  const { constInit, find, caught, onlyOne, isClean } = flow(tree, !strict)
  const isKnown = (n) => known !== '' && text(n) === known && find(n.object) && onlyOne(wordOf(n.object))
  const leaks = []
  const stored = []
  const isEnv = (n) => (n.type === 'Identifier' ? wordOf(n) === 'env' : isMember(n) && propOf(n) === 'env' && wordOf(n.object) !== 'Deno')

  function consoleUse(n) {
    const member = parents.get(n)
    const call = parents.get(member)
    const direct = member.type === 'MemberExpression' && member.object === n && !member.computed && METHODS.has(wordOf(member.property)) && call?.type === 'CallExpression' && call.callee === member
    if (!direct || find(n)) leaks.push('console 不是直接呼叫')
    else for (const arg of call.arguments) if (!isClean(arg) && !isKnown(arg)) leaks.push(`記錄：${text(arg)}`)
  }

  function parserUse(n, what) {
    const call = parents.get(n)
    if (!(isCall(call) && call.callee === n)) leaks.push(`解析函式被拿走：${what}`)
  }

  function attachedUse(n) {
    const call = parents.get(n)
    const kept = isCall(call) && call.callee === n && call.arguments.length === 1 ? bare(call.arguments[0]) : null
    const fine = (p) => {
      if (p.type === 'SpreadElement') { const from = constInit(bare(p.argument), true); return ATTACHED_SPREADS.has(text(from)) || isCall(from) && isMember(from.callee) && propOf(from.callee) === 'deserializeAttachment' }
      return p.type === 'ObjectProperty' && !p.computed && ATTACHED.test(text(constInit(bare(p.value), false)))
    }
    if (kept?.type !== 'ObjectExpression' || !kept.properties.every(fine)) leaks.push(`儲存：${text(call)}`)
  }

  function rejectUse(n) {
    const parent = parents.get(n)
    const made = parent.type === 'NewExpression' && parent.callee === n && isFunction(parent.arguments[0]) && parent.arguments[0].params.length < 2 && parent.arguments[0].params[0]?.type !== 'RestElement'
    if (!made && !(isMember(parent) && parent.object === n && propOf(parent) !== null)) leaks.push(`丟例外：${text(parent)}`)
  }

  function storageUse(n) {
    const member = parents.get(n)
    const call = parents.get(member)
    const method = isMember(member) && member.object === n && call?.type === 'CallExpression' && call.callee === member ? propOf(member) : null
    if (STORAGE_READS.has(method)) return
    const what = method === 'put' ? call.arguments.map(text).join(', ') : method ?? '整個拿走'
    if (STORED.has(what) && !stored.includes(what)) stored.push(what)
    else leaks.push(`儲存：${what}`)
  }

  for (const n of nodes) {
    const parent = parents.get(n)
    if (isReference(n, parent)) {
      if (wordOf(n) === 'console') consoleUse(n)
      else if (wordOf(n) === 'Promise') rejectUse(n)
      else if (strict && wordOf(n) === 'JSON' && !(isMember(parent) && parent.object === n && ['parse', 'stringify'].includes(propOf(parent)))) leaks.push('解析函式被拿走：JSON')
      else if (ESCAPES.has(wordOf(n)) && !find(n)) leaks.push(`繞過：${wordOf(n)}`)
      else if (wordOf(n) === 'Deno' && !(isMember(parent) && parent.object === n && DENO.has(propOf(parent)))) leaks.push(`繞過：${text(parent)}`)
    }
    if (isMember(n) && propOf(n) === 'console') leaks.push('console 不是直接呼叫')
    if (n.type === 'AssignmentExpression' && bare(n.left).type === 'Identifier' && !find(bare(n.left))) leaks.push(`改掉全域：${text(n.left)}`)
    if (TS_CODE.test(n.type)) leaks.push(`看不懂的寫法：${n.type}`)
    if (n.type === 'ImportDeclaration' && !(strict ? IMPORTS : ENTRY_IMPORTS).test(n.source.value)) leaks.push(`繞過：${n.source.value}`)
    if (n.type === 'Import' || n.type === 'ImportExpression') leaks.push('繞過：動態載入')
    if (n.type === 'ThrowStatement' && (strict || !(isCall(bare(n.argument)) && bare(n.argument).arguments.every((a) => isClean(a))))) leaks.push(strict ? '丟例外會被平台記下來' : `丟例外：${text(n.argument)}`)
    if (isMember(n) && ['reject', 'withResolvers'].includes(propOf(n))) leaks.push(`丟例外：${text(parent)}`)
    if (isMember(n) && propOf(n) === 'abort' && !(isCall(parent) && parent.callee === n && parent.arguments.length === 0)) leaks.push(`丟例外：${text(parent)}`)
    if (!strict) continue
    if (isMember(n) && propOf(n) === 'serializeAttachment') attachedUse(n)
    if (isMember(n) && (propOf(n) === 'json' || (propOf(n) === 'parse' && wordOf(n.object) === 'JSON'))) parserUse(n, text(n))
    if (n.type === 'ObjectPattern' && n.properties.some((p) => keyOf(p) === 'json')) leaks.push(`解析函式被拿走：${text(n)}`)
    if (isMember(n) && propOf(n) === 'storage') storageUse(n)
    if (isMember(n) && n.object.type === 'MemberExpression' && propOf(n.object) === 'state' && propOf(n) === null) leaks.push(`儲存：${text(n)}`)
    if (n.type === 'ObjectPattern' && n.properties.some((p) => ['storage', 'env', 'console'].includes(keyOf(p)))) leaks.push(`整個拿走：${text(n)}`)
    if (isMember(n) && isEnv(n.object) && parent.callee !== n && !(n.computed ? /_ENV$/.test(wordOf(n.property) ?? '') : SETTINGS.has(propOf(n)))) leaks.push(`設定：${text(n)}`)
    if (isMember(n) && isMember(n.object) && isEnv(n.object.object) && !BINDING_CALLS.has(`${propOf(n.object)}.${propOf(n)}`)) leaks.push(`設定：${text(n)}`)
    if (n.type === 'VariableDeclarator' && n.init && isEnv(bare(n.init))) leaks.push(`設定：${text(n)}`)
    if (isMember(n) && propOf(n) === 'writeDataPoint') leaks.push('記錄：writeDataPoint')
    const parses = n.type === 'CallExpression' && isMember(n.callee) && ((propOf(n.callee) === 'parse' && wordOf(n.callee.object) === 'JSON') || (propOf(n.callee) === 'json' && wordOf(n.callee.object) !== 'Response'))
    if (parses && !caught(n)) leaks.push(`解析失敗會帶出內容：${text(n)}`)
  }
  return leaks
}
