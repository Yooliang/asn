const UNKNOWN = Symbol('unknown'); const NAMED_REFS = { period: '.', sol: '/', bsol: '\\', colon: ':', percnt: '%', hyphen: '-', Tab: '\t', NewLine: '\n', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decodeRefs = (text, octal = false) => { const chr = cp => cp <= 0x10ffff ? String.fromCodePoint(cp) : '�'; let out = text; for (let i = 0; i < 12; i++) { const prev = out
    out = out.replace(/%([0-9a-fA-F]{2})/g, (_, hex) => chr(parseInt(hex, 16))) .replace(/&#x([0-9a-fA-F]+);?/gi, (_, hex) => chr(parseInt(hex, 16))).replace(/&#(\d+);?/g, (_, dec) => chr(Number(dec)))
      .replace(/&(period|sol|bsol|colon|percnt|hyphen|Tab|NewLine|amp|lt|gt|quot|apos);/g, (_, named) => NAMED_REFS[named])
      .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => chr(parseInt(hex, 16))).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => chr(parseInt(hex, 16))) .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => chr(parseInt(hex, 16)))
      .replace(octal ? /\\([0-7]{1,3})/g : /\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_, n) => chr(parseInt(n, octal ? 8 : 16))).replace(/\\([\s\S])/g, '$1'); if (out === prev) break; }; return out }
const isMark = (v, kind) => v !== null && typeof v === 'object' && v.__kind === kind
const isMulti = v => isMark(v, 'multi'); const multiOf = vals => { const out = []
  for (const v of vals) for (const x of isMulti(v) ? v.values : [v]) if (!out.includes(x) && out.length < 64) out.push(x)
  return out.length === 1 ? out[0] : { __kind: 'multi', values: out } }; const expand = v => isMulti(v) ? v.values : [v]
const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v) && !v.__kind && !(v instanceof RegExp) && !(v instanceof Map) && !(v instanceof Set) && !(v instanceof WeakMap) && !(v instanceof WeakSet) && !(v instanceof Date) && !(v instanceof URL) && !ArrayBuffer.isView(v) && !(v instanceof ArrayBuffer)
const NAMESPACES = new Set(['String', 'Number', 'Boolean', 'Array', 'Object', 'Function', 'RegExp', 'Buffer', 'Uint8Array', 'Uint16Array', 'Uint32Array', 'Int8Array', 'Int16Array', 'Int32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'ArrayBuffer', 'DataView', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise', 'Symbol', 'BigInt', 'Date', 'URL', 'URLSearchParams', 'TextDecoder', 'TextEncoder', 'Reflect', 'JSON', 'Math', 'Proxy', 'Intl', 'Error', 'TypeError', 'RangeError', 'SyntaxError'])
const BUILTINS = new Set(['atob', 'btoa', 'decodeURIComponent', 'decodeURI', 'encodeURIComponent', 'encodeURI', 'unescape', 'escape', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'eval', 'structuredClone'])
const unescapeJs = raw => raw.replace(/\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|([0-7]{1,3})|(\r\n|[\s\S]))/g, (_, hex, braced, uni, oct, ch) => {
  if (hex || braced || uni) return String.fromCodePoint(parseInt(hex ?? braced ?? uni, 16)); if (oct) return String.fromCodePoint(parseInt(oct, 8))
  return { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' }[ch] ?? (/[\n\r\u2028\u2029]/.test(ch) ? '' : ch) }); let primHook = null; const toPrimitive = v => {
  if (v === UNKNOWN || isMark(v, 'fn') || isMark(v, 'builtin') || isMark(v, 'ns') || isMark(v, 'method') || isMark(v, 'bound') || isMark(v, 'class')) return UNKNOWN
  if (Array.isArray(v)) return v.map(x => x === null || x === undefined || x === UNKNOWN ? '' : String(toPrimitive(x))).join(',')
  if (ArrayBuffer.isView(v)) return Buffer.from(v.buffer ?? v, v.byteOffset ?? 0, v.byteLength).toString('utf8'); if (v instanceof RegExp) return String(v); if (v instanceof URL) return v.href; if (v instanceof Date) return v.toISOString()
  if (isPlain(v)) { const hooked = primHook ? primHook(v) : undefined; return hooked === undefined ? '[object Object]' : hooked }
  if (v instanceof Map || v instanceof Set) return '[object Object]'; if (isMark(v, 'proxy')) return toPrimitive(v.target); return v }
const truthy = v => { if (isMulti(v)) { const ts = v.values.map(truthy); return ts.every(t => t === true) ? true : ts.every(t => t === false) ? false : UNKNOWN }
  return v === UNKNOWN ? UNKNOWN : Boolean(toPrimitive(v) === UNKNOWN ? v : toPrimitive(v)) }; const sanitize = v => { if (typeof v === 'function' || typeof v === 'symbol' || v instanceof Promise) return UNKNOWN
  if (v !== null && typeof v === 'object' && v.constructor && !['Object', 'Array', 'RegExp', 'Map', 'Set', 'Date', 'URL', 'URLSearchParams', 'Buffer', 'Uint8Array', 'Uint16Array', 'Uint32Array', 'Int8Array', 'Int16Array', 'Int32Array', 'Float32Array', 'Float64Array', 'ArrayBuffer', 'DataView', 'TextDecoder', 'TextEncoder', 'String', 'Number', 'Boolean', 'WeakMap', 'WeakSet', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError', 'DOMException'].includes(v.constructor.name) && !v.__kind) return UNKNOWN
  return v }; function makeParser(text, env, ctx, opts = {}) { let i = 0; const n = text.length; const err = () => { throw { parse: true } }; const step = () => { if (++ctx.steps > 4000000) throw { budget: true } }; const record = v => { if (ctx.probe) return
    if (isMulti(v)) { if (!ctx.probe) for (const x of v.values) record(x); return }
    if (typeof v === 'string') { if (v.length <= 50000 && ctx.collect.size < 30000) ctx.collect.add(v); return }; if (v === UNKNOWN || v === null || typeof v !== 'object') return
    if (ArrayBuffer.isView(v)) { record(Buffer.from(v.buffer ?? v, v.byteOffset ?? 0, v.byteLength).toString('utf8')); return }; if (v instanceof RegExp) { record(v.source); return }; if (v instanceof URL) { record(v.href); return }
    if (ctx.recorded.has(v)) return; ctx.recorded.add(v); if (Array.isArray(v)) { for (const x of v.slice(0, 2000)) record(x); if (v.raw) record(v.raw) } else if (v instanceof Map) { for (const [k, x] of v) { record(k); record(x) } }
    else if (v instanceof Set) { for (const x of v) record(x) } else if (isPlain(v)) { for (const x of Object.values(v)) record(x) } else if (isMark(v, 'proxy')) record(v.target) }
  const node = (v, extra = {}) => { record(v); return { v, ...extra } }; const collectSnap = () => new Set(ctx.collect); const collectRollback = snap => { for (const x of [...ctx.collect]) if (!snap.has(x)) ctx.collect.delete(x) }; const protoMap = () => ctx.protoOf ??= new WeakMap(); const classMap = () => ctx.instanceClass ??= new WeakMap(); const symKey = k => typeof k === 'string' && k.startsWith('Symbol.') && Symbol[k.slice(7)] ? Symbol[k.slice(7)] : k; const ws = () => { while (i < n) { const c = text[i]; if (/\s/.test(c) || c === '\uFEFF') { i++; continue }
      if (c === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i++; continue }; if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue }; break; } }
  const peek = () => { ws(); return text[i] ?? '' }; const CONT = { '=': '=>', '!': '=', '<': '=<', '>': '=>', '+': '+=', '-': '-=', '*': '*=', '/': '=/', '%': '=', '&': '&=', '|': '|=', '^': '=', '?': '?.', '.': '.' }
  const eat = s => { ws(); if (!text.startsWith(s, i)) return false; const next = text[i + s.length] ?? ''; if (/[\w$]/.test(s[s.length - 1]) && /[\w$]/.test(next)) return false
    if (s.length === 1 && next && (CONT[s] ?? '').includes(next)) return false; i += s.length; return true }; const expect = s => { if (!eat(s)) err() }; const ident = () => { ws()
    const m = /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(text.slice(i, i + 128)); if (!m) return ''; i += m[0].length; return m[0] }; const peekIdent = () => { const save = i; const v = ident(); i = save; return v }
  const snapshot = () => new Map(env); const restore = snap => { env.clear(); for (const [k, v] of snap) env.set(k, v) }
  const mergeEnvs = (a, b, extra) => { for (const k of new Set([...a.keys(), ...b.keys(), ...(extra ? extra.keys() : [])])) {
      const va = a.has(k) ? a.get(k) : undefined, vb = b.has(k) ? b.get(k) : undefined, logged = extra?.get(k) ?? []
      if (va === vb && !logged.some(v => v !== va)) { if (a.has(k) || b.has(k)) env.set(k, va); continue }
      env.set(k, multiOf([va, vb, ...logged])) } }
  const registerDeclared = names => { for (let f = ctx.scopes.length - 1; f >= 0; f--) if (ctx.scopes[f].env === env) { for (const n of names) ctx.scopes[f].names.add(n); return } }
  const trackAssign = (identName, value) => { for (const f of ctx.tracks) if (f.env === env) { if (!f.log.has(identName)) f.log.set(identName, []); f.log.get(identName).push(value) } }
  const withTrack = fn => { const frame = { env, log: new Map() }; ctx.tracks.push(frame); try { return { result: fn(), log: frame.log } } finally { ctx.tracks.pop() } }
  const restoreNames = (snap, names) => { for (const n of names) if (snap.has(n)) env.set(n, snap.get(n)); else env.delete(n) }
  const syncCells = frame => { if (frame.cells) for (const [k, cell] of frame.cells) if (env.has(k)) cell.value = env.get(k) }; const scanMatching = from => { const pairs = { '(': ')', '[': ']', '{': '}' }; const stack = [pairs[text[from]]]
    let j = from + 1, prev = text[from]; while (j < n && stack.length) { const c = text[j]; if (c === "'" || c === '"' || c === '`') { j++
        while (j < n && text[j] !== c) { if (text[j] === '\\') j++; else if (c === '`' && text[j] === '$' && text[j + 1] === '{') { stack.push('}'); j++ } j++ }; j++; prev = c; continue; }
      if (c === '/' && text[j + 1] === '/') { while (j < n && text[j] !== '\n') j++; continue }; if (c === '/' && text[j + 1] === '*') { const e = text.indexOf('*/', j + 2); j = e < 0 ? n : e + 2; continue }
      if (c === '/' && !/[\w$)\]}]/.test(prev)) { j++; let inClass = false; while (j < n && text[j] !== '\n') { if (text[j] === '\\') j++
          else if (text[j] === '[') inClass = true; else if (text[j] === ']') inClass = false; else if (text[j] === '/' && !inClass) break; j++ }
        j++; while (j < n && /[a-z]/.test(text[j])) j++; prev = '/'; continue }
      if (pairs[c]) stack.push(pairs[c]); else if (c === stack[stack.length - 1]) stack.pop(); if (!/\s/.test(c)) prev = c; j++; }; return stack.length ? -1 : j - 1 }; const patternNames = (pat, out = []) => { if (!pat) return out; if (pat.identName) out.push(pat.identName)
    for (const p of pat.elems ?? []) patternNames(p, out); for (const p of pat.props ?? []) patternNames(p.pattern, out); if (pat.rest) patternNames(pat.rest, out); return out }; const materialize = v => { if (!isMark(v, 'ns') || v.identName !== 'Global') return v; const obj = {}
    for (const b of BUILTINS) obj[b] = { __kind: 'builtin', identName: b }; for (const ns of NAMESPACES) obj[ns] = { __kind: 'ns', identName: ns }
    obj.globalThis = v; obj.window = v; obj.self = v; for (const [k, x] of env) obj[k] = x; return obj }
  const assignInto = (obj, src) => { const sources = expand(src).map(materialize)
    if (sources.length === 1) { const one = sources[0]; if (isPlain(one) || Array.isArray(one)) for (const [k, x] of Object.entries(one)) obj[k] = isMark(x, 'getter') ? callValue(x.fn, one, []) : x; return obj }
    const keys = new Set(sources.flatMap(one => isPlain(one) || Array.isArray(one) ? Object.keys(one) : []))
    for (const k of keys) obj[k] = multiOf(sources.map(one => isPlain(one) || Array.isArray(one) ? (k in one ? (isMark(one[k], 'getter') ? callValue(one[k].fn, one, []) : one[k]) : undefined) : UNKNOWN)); return obj }
  const bindPattern = (pat, value) => { if (!pat) return
    if (pat.identName) { const bound = 'defaultValue' in pat || 'defaultText' in pat
        ? multiOf(expand(value).map(one => one === undefined ? evalDefault(pat) : one)) : value
      env.set(pat.identName, bound); trackAssign(pat.identName, bound); return }
    if (pat.ref) { setRef(pat.ref, value === undefined && ('defaultValue' in pat || 'defaultText' in pat) ? evalDefault(pat) : value); return }
    const v = materialize(value === undefined && ('defaultValue' in pat || 'defaultText' in pat) ? evalDefault(pat) : value); if (pat.elems) { const itemsOf = x => iterate(x)
      pat.elems.forEach((p, idx) => { if (p) bindPattern(p, isMulti(v) ? multiOf(v.values.map(x => { const items = itemsOf(x); return items ? items[idx] : UNKNOWN })) : itemsOf(v) ? itemsOf(v)[idx] : UNKNOWN) })
      if (pat.rest) bindPattern(pat.rest, isMulti(v) ? multiOf(v.values.map(x => itemsOf(x) ? itemsOf(x).slice(pat.elems.length) : UNKNOWN)) : itemsOf(v) ? itemsOf(v).slice(pat.elems.length) : UNKNOWN) }; if (pat.props) { const used = new Set()
      for (const { key, pattern } of pat.props) { used.add(String(key)); bindPattern(pattern, v === UNKNOWN || v === null || v === undefined ? UNKNOWN : getProp(v, key)) }; if (pat.rest) { const rest = {}
        for (const one of expand(v)) if (isPlain(one)) for (const [k, x] of Object.entries(one)) if (!used.has(k)) rest[k] = k in rest ? multiOf([rest[k], x]) : x
        bindPattern(pat.rest, isPlain(v) || isMulti(v) ? rest : UNKNOWN) } } }; const getProp = (v, key) => { if (isMulti(v) || isMulti(key)) return multiOf(expand(v).flatMap(one => expand(key).map(k => getProp(one, k))))
    if (v === null || v === undefined) { if (!ctx.probe) ctx.throwRisk++; return UNKNOWN }
    if (v === UNKNOWN) return UNKNOWN; if (isMark(key, 'builtin') || isMark(key, 'ns') || isMark(key, 'symbol')) key = key.identName; if (isMark(v, 'promise') || isMark(v, 'iterator')) return { __kind: 'method', recv: v, identName: String(key) }; const k = typeof key === 'number' ? String(key) : key; if (typeof k !== 'string') return UNKNOWN; if (isMark(v, 'proxy')) {
      const trap = isPlain(v.handler) ? v.handler.get : UNKNOWN; return isMark(trap, 'fn') || isMark(trap, 'builtin') ? callValue(trap, v.handler, [v.target, k, v]) : getProp(v.target, k) }; if (isMark(v, 'ns')) {
      if (v.identName === 'Global') { if (env.has(k) && !['globalThis', 'window', 'self', 'global'].includes(k)) { const x = env.get(k); return isMark(x, 'getter') ? callValue(x.fn, v, []) : x }; if (['globalThis', 'window', 'self', 'global'].includes(k)) return v; return { __kind: 'builtin', identName: k } } if (k === 'prototype') return { __kind: 'ns', identName: v.identName + '.prototype' }; return { __kind: 'builtin', identName: v.identName + '.' + k } }
    if (isMark(v, 'super')) { const cls = v.cls; if (!cls) return UNKNOWN; if (v.isStatic) { const x = getProp(cls, k); return x } for (let c = cls; isMark(c, 'class'); c = c.superClass) if (k in c.methods) { const x = c.methods[k]; return isMark(x, 'getter') ? callValue(x.fn, v.thisArg, []) : x } return isMark(cls, 'class') ? UNKNOWN : getProp(cls, k) }
    if (isMark(v, 'class')) { if (k === '__proto__') return isMark(v.superClass, 'class') ? v.superClass : {}; if (k in v.statics) { const x = v.statics[k]; return isMark(x, 'getter') ? callValue(x.fn, v, []) : x }
      if (k === 'prototype') { if (!v.protoObj) { v.protoObj = {}; const chain = []; for (let c = v; isMark(c, 'class'); c = c.superClass) chain.unshift(c); for (const c of chain) Object.assign(v.protoObj, c.methods) } return v.protoObj }
      if (isMark(v.superClass, 'class')) return getProp(v.superClass, k); return UNKNOWN }; if (isMark(v, 'fn') || isMark(v, 'builtin') || isMark(v, 'method') || isMark(v, 'bound') || isMark(v, 'native')) { if (['call', 'apply', 'bind'].includes(k)) return { __kind: 'method', recv: v, identName: k }
      if (k === 'constructor') return { __kind: 'ns', identName: 'Function' }; if (k === 'prototype' && isMark(v, 'fn')) return v.protoObj ??= {}; if (isMark(v, 'fn') && v.props && k in v.props) { const x = v.props[k]; return isMark(x, 'getter') ? callValue(x.fn, v, []) : x }; return UNKNOWN }; if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') {
      const proto = typeof v === 'string' ? String.prototype : typeof v === 'number' ? Number.prototype : typeof v === 'boolean' ? Boolean.prototype : BigInt.prototype; if (k === 'length' && typeof v === 'string') return v.length
      if (/^\d+$/.test(k) && typeof v === 'string') return v[Number(k)]
      if (k === 'constructor') return { __kind: 'ns', identName: typeof v === 'string' ? 'String' : typeof v === 'number' ? 'Number' : typeof v === 'boolean' ? 'Boolean' : 'BigInt' }
      return typeof proto[symKey(k)] === 'function' ? { __kind: 'method', recv: v, identName: k } : undefined }; if (Array.isArray(v)) { if (k === 'length') return v.length
      if (Object.prototype.hasOwnProperty.call(v, k)) { const x = v[k]; return isMark(x, 'getter') ? callValue(x.fn, v, []) : sanitize(x) }; if (k === '__proto__') return protoMap().get(v) ?? {}; const ap = protoMap().get(v); if (ap) return getProp(ap, k); if (k === 'constructor') return { __kind: 'ns', identName: 'Array' }
      return typeof Array.prototype[symKey(k)] === 'function' ? { __kind: 'method', recv: v, identName: k } : ctx.partial.has(v) ? UNKNOWN : undefined }; if (isPlain(v)) {
      if (Object.prototype.hasOwnProperty.call(v, k)) { const x = v[k]; return isMark(x, 'getter') ? callValue(x.fn, v, []) : x }; if (k === '__proto__') return protoMap().get(v) ?? {}; const pp = protoMap().get(v); if (pp) return getProp(pp, k); if (k === 'constructor') return classMap().get(v) ?? { __kind: 'ns', identName: 'Object' }
      return typeof Object.prototype[symKey(k)] === 'function' ? { __kind: 'method', recv: v, identName: k } : ctx.partial.has(v) ? UNKNOWN : undefined }; try { const x = v[symKey(k)]; if (typeof x === 'function') return v instanceof Map || v instanceof Set || v instanceof WeakMap || v instanceof WeakSet ? { __kind: 'method', recv: v, identName: k } : { __kind: 'native', recv: v, identName: k }
      if (k === 'constructor' && x && x.name) return { __kind: 'ns', identName: x.name }; return sanitize(x) } catch { return UNKNOWN } }; const setRef = (ref, value) => { if (!ref) return; if (ref.identName) { env.set(ref.identName, value); trackAssign(ref.identName, value); return }
    let { obj, key } = ref; if (isMark(key, 'builtin') || isMark(key, 'ns') || isMark(key, 'symbol')) key = key.identName; if (isMulti(obj) || isMulti(key)) { for (const one of expand(obj)) for (const k of expand(key))
        if ((isPlain(one) || Array.isArray(one)) && expand(key).length > 1) { one[k] = multiOf([one[k], value]); ctx.recorded.delete(one); record(one) }
        else setRef({ obj: one, key: k }, value); return }
    if (isMark(obj, 'class')) { obj.statics[String(key)] = value; record(obj.statics); return }
    if (isMark(obj, 'fn')) { obj.props ??= {}; const ex = obj.props[String(key)]; if (isMark(ex, 'setter')) callValue(ex.fn, obj, [value]); else if (isMark(ex, 'getter') && ex.setter) callValue(ex.setter, obj, [value]); else obj.props[String(key)] = value; record(value); return }
    if (isMark(obj, 'ns') && obj.identName === 'Global') { const ex = env.get(String(key)); if (isMark(ex, 'setter')) callValue(ex.fn, obj, [value]); else if (isMark(ex, 'getter') && ex.setter) callValue(ex.setter, obj, [value]); else { env.set(String(key), value); trackAssign(String(key), value) } return }
    if (isMark(obj, 'proxy')) { const trap = isPlain(obj.handler) ? obj.handler.set : UNKNOWN; if (isMark(trap, 'fn')) callValue(trap, obj.handler, [obj.target, key, value, obj])
      else setRef({ obj: obj.target, key }, value); return; }; if ((isPlain(obj) || Array.isArray(obj)) && String(key) === '__proto__') { if (isPlain(value) || Array.isArray(value) || isMark(value, 'ns') || isMark(value, 'class')) protoMap().set(obj, value); else if (value === null) protoMap().delete(obj); return }
    if (isPlain(obj) || Array.isArray(obj)) { const existing = Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : getProp(obj, key); if (isMark(existing, 'setter')) callValue(existing.fn, obj, [value])
      else if (isMark(existing, 'getter') && existing.setter) callValue(existing.setter, obj, [value]); else obj[key] = value; ctx.recorded.delete(obj); record(obj) } else if (ArrayBuffer.isView(obj)) obj[key] = value; else if (obj === UNKNOWN) expose(value) }; const wrapCallback = fn => (...args) => {
    const r = callValue(fn, undefined, args.map(sanitize)); return r === UNKNOWN ? undefined : r }; const convertArg = a => { if (a === UNKNOWN) return UNKNOWN
    if (isMark(a, 'fn') || isMark(a, 'builtin') || isMark(a, 'method') || isMark(a, 'bound')) return wrapCallback(a); if (isMark(a, 'ns') || isMark(a, 'class')) return UNKNOWN; if (isMark(a, 'proxy')) return convertArg(a.target); return a }
  const iterate = v => { if (typeof v === 'string' || Array.isArray(v) || v instanceof Map || v instanceof Set || ArrayBuffer.isView(v)) return [...v]; if (isMark(v, 'iterator')) { const out = v.values.slice(v.index ?? 0); v.index = v.values.length; return out } if (v !== null && typeof v === 'object' && typeof v[Symbol.iterator] === 'function' && !isPlain(v)) { try { return [...v].map(sanitize) } catch { return null } }
    if (isPlain(v)) { const m = getProp(v, 'Symbol.iterator'); if (isMark(m, 'fn') || isMark(m, 'builtin') || isMark(m, 'method') || isMark(m, 'bound')) { const it = callValue(m, v, []); return it === v ? drainNext(v) : iterate(it) }; if (isMark(getProp(v, 'next'), 'fn')) return drainNext(v) }
    return null }; const drainNext = v => { const out = []; for (let guard = 0; guard < 500; guard++) { const r = callValue(getProp(v, 'next'), v, []); if (!isPlain(r) && !Array.isArray(r)) return null ; const done = getProp(r, 'done'); out.push(getProp(r, 'value')); if (done === true) { out.pop(); break } if (done === UNKNOWN) break } return out }
  const expose = (v, seen = new Set()) => { if (v === null || typeof v !== 'object' || seen.has(v) || (ctx.exposeDepth ?? 0) > 6) return; seen.add(v) ; if (isMark(v, 'fn')) { ctx.exposeDepth = (ctx.exposeDepth ?? 0) + 1; try { const child = new Map(v.closure ?? []); for (const [k, cell] of v.cells ?? []) child.set(k, cell.value)
        makeParser(v.paramsText, child, ctx).bindParams([]); const body = makeParser(v.bodyText, child, ctx, { inFunction: true, thisValue: v.arrow ? v.thisValue : UNKNOWN })
        if (v.exprBody) body.parseComma(); else body.parseProgram(false) } catch (e) { if (e.budget) throw e } finally { ctx.exposeDepth-- } return }; if (isMark(v, 'getter') || isMark(v, 'setter')) { expose(v.fn, seen); if (v.setter) expose(v.setter, seen); return }
    if (isMark(v, 'class')) { for (const m of [...Object.values(v.statics), ...Object.values(v.methods), v.ctor]) expose(m, seen); return }; if (Array.isArray(v)) { for (const x of v) expose(x, seen); return }
    if (v instanceof Map || v instanceof Set) { for (const x of v) expose(x, seen); return }; if (isPlain(v)) for (const x of Object.values(v)) expose(x, seen) }; const applyNative = (fn, recv, args) => { const recvVariants = isMulti(recv) ? recv.values
      : Array.isArray(recv) && recv.some(isMulti) ? recv.reduce((acc, x) => acc.flatMap(part => expand(x).map(one => [...part, one])), [[]]).slice(0, 16)
      : isPlain(recv) && Object.values(recv).some(isMulti) ? [recv] : [recv]
    if (recvVariants.length > 1 || args.some(isMulti)) return multiOf(recvVariants.flatMap(one => args.reduce((acc, a) => acc.flatMap(part => expand(a).map(x => [...part, x])), [[]]).slice(0, 16).map(part => applyNative(fn, one, part))))
    const converted = args.map(convertArg); if (converted.includes(UNKNOWN)) return UNKNOWN; try { let r = fn.apply(recv, converted)
      if (r !== null && typeof r === 'object' && typeof r[Symbol.iterator] === 'function' && !Array.isArray(r) && typeof r !== 'string' && !(r instanceof Map) && !(r instanceof Set) && !ArrayBuffer.isView(r) && !(r instanceof URLSearchParams)) return { __kind: 'iterator', values: [...r].map(sanitize), index: 0 }; return sanitize(r)
    } catch { return UNKNOWN } }; const callUser = (fn, thisArg, args) => { if (ctx.calls > 250) return UNKNOWN; if (fn.arrow) thisArg = fn.thisValue; const superCls = fn.superClass; if (isMark(thisArg, 'super')) thisArg = thisArg.thisArg; ctx.calls++; try {
      const defEnv = fn.defEnv ?? env; const child = new Map(defEnv); const captured = fn.captured ?? new Map()
      for (let f = ctx.scopes.length - 1; f >= 0; f--) { const frame = ctx.scopes[f]; if (frame.env !== defEnv || frame.fn || !frame.snapshot) continue
        for (const k of frame.names) if (!captured.has(k)) { if (frame.snapshot.has(k)) child.set(k, frame.snapshot.get(k)); else child.delete(k) } }
      const declaredHere = new Set(ctx.scopes.filter(f => f.env === env).flatMap(f => [...f.names])); const callerOnly = []
      for (const [k, v] of env) if (!child.has(k) && !declaredHere.has(k)) { child.set(k, v); callerOnly.push(k) }
      for (const [k, frame] of captured) { if (frame.withObj && (isPlain(frame.withObj) || Array.isArray(frame.withObj)) && k in frame.withObj) child.set(k, getProp(frame.withObj, k))
        else if (!ctx.scopes.includes(frame) && fn.cells?.has(k)) child.set(k, fn.cells.get(k).value)
        else if (!ctx.scopes.includes(frame) && fn.closure.has(k)) child.set(k, fn.closure.get(k)) }
      const paramNames = makeParser(fn.paramsText, child, ctx).bindParams(args)
      if (!paramNames.includes('arguments')) child.set('arguments', fn.arrow ? env.get('arguments') : [...args])
      if (fn.identName && !paramNames.includes(fn.identName)) child.set(fn.identName, fn)
      const frame = { env: child, names: new Set(paramNames), fn: true }; ctx.scopes.push(frame); let r; const yieldFrame = { values: [] }
      if (fn.generator) ctx.yieldStack.push(yieldFrame)
      try { const body = makeParser(fn.bodyText, child, ctx, { inFunction: true, thisValue: thisArg, superValue: superCls !== undefined ? { __kind: 'super', cls: superCls, thisArg, isStatic: Boolean(fn.isStatic) } : opts.superValue }); r = fn.exprBody ? body.parseComma().v : body.parseProgram(false).v }
      finally { ctx.scopes.pop(); if (fn.generator) ctx.yieldStack.pop() }
      for (const [k, capFrame] of captured) { if (fn.cells?.has(k) && child.has(k)) fn.cells.get(k).value = child.get(k)
        if (capFrame.withObj && child.has(k)) setRef({ obj: capFrame.withObj, key: k }, child.get(k)) }
      for (const k of child.keys()) { if (frame.names.has(k) || k === 'arguments') continue; const capFrame = captured.get(k)
        if (capFrame && (env !== defEnv || !ctx.scopes.includes(capFrame))) continue
        if (env.get(k) !== child.get(k)) trackAssign(k, child.get(k)); env.set(k, child.get(k))
        if (defEnv !== env && defEnv.has(k) && !callerOnly.includes(k)) defEnv.set(k, child.get(k)) }
      record(r); if (fn.generator) return { __kind: 'iterator', values: yieldFrame.values, index: 0, returnValue: r }; if (fn.isAsync) return isMark(r, 'promise') ? r : { __kind: 'promise', value: r }; return r } catch (e) { if (e.budget) throw e; return UNKNOWN } finally { ctx.calls-- } }
  const makeFunction = (paramsText, bodyText, exprBody, closure, noCapture = false, flags = {}) => { const captured = new Map(); const cells = new Map()
    if (!noCapture) for (const frame of ctx.scopes) if (frame.env === env) for (const k of frame.names) { captured.set(k, frame)
      frame.cells ??= new Map(); if (!frame.cells.has(k)) frame.cells.set(k, { value: env.get(k) }); cells.set(k, frame.cells.get(k)) }
    return { __kind: 'fn', paramsText, bodyText, exprBody, closure, captured, cells, defEnv: env, ...flags, ...(flags.arrow ? { thisValue: opts.thisValue } : {}) } }; const construct = (callee, args) => { if (isMulti(callee) || args.some(isMulti))
      return multiOf(expand(callee).flatMap(one => args.reduce((acc, a) => acc.flatMap(part => expand(a).map(x => [...part, x])), [[]]).slice(0, 16).map(part => construct(one, part))))
    if (args.includes(UNKNOWN) && !isMark(callee, 'fn') && !isMark(callee, 'class')) return UNKNOWN; if (isMark(callee, 'bound')) return construct(callee.fn, [...callee.preset, ...args]); if (isMark(callee, 'class')) { const instance = {}; const chain = []; for (let c = callee; isMark(c, 'class'); c = c.superClass) chain.unshift(c)
      for (const c of chain) for (const [k, m] of Object.entries(c.methods)) instance[k] = m; classMap().set(instance, callee); for (const c of chain) for (const [k, f] of Object.entries(c.fields)) instance[k] = f && typeof f === 'object' && '__fieldText' in f
        ? makeParser(f.__fieldText, new Map(c.defEnv ?? env), ctx, { inFunction: true, thisValue: instance, superValue: { __kind: 'super', cls: c.superClass, thisArg: instance } }).parseComma().v : f
      const ctorCls = [...chain].reverse().find(c => c.ctor); if (ctorCls) callUser(ctorCls.ctor, instance, args); record(instance); return instance }; if (isMark(callee, 'fn')) {
      const instance = {}; if (callee.protoObj) protoMap().set(instance, callee.protoObj); const r = callUser(callee, instance, args); return r !== null && typeof r === 'object' && !isMark(r, 'iterator') && !isMark(r, 'promise') ? r : instance }
    const identName = isMark(callee, 'ns') ? callee.identName : isMark(callee, 'builtin') ? callee.identName.replace(/^Global\./, '') : ''; if (!identName) return UNKNOWN
    if (identName === 'Proxy') return isPlain(args[1]) || args[1] === UNKNOWN ? { __kind: 'proxy', target: args[0], handler: args[1] } : UNKNOWN; if (identName === 'Function') return functionFromArgs(args)
    if (identName === 'Promise') { const prom = { __kind: 'promise', value: UNKNOWN }
      if (isMark(args[0], 'fn') || typeof args[0] === 'function') callValue(args[0], undefined,
        [v => { prom.value = isMark(v, 'promise') ? v.value : v }, v => { prom.value = v; prom.rejected = true }])
      return prom }
    if (['Map', 'Set', 'WeakMap', 'WeakSet'].includes(identName)) { const items = args[0] === undefined ? [] : iterate(args[0]); if (!items) return UNKNOWN ; try { return new globalThis[identName](items) } catch { return UNKNOWN } } if (identName === 'Symbol' || identName === 'BigInt') return UNKNOWN; const ctor = globalThis[identName]; if (typeof ctor !== 'function') return UNKNOWN; const converted = args.map(convertArg)
    if (converted.includes(UNKNOWN)) return UNKNOWN; try { return sanitize(new ctor(...converted)) } catch { return UNKNOWN } }; const functionFromArgs = args => { if (!args.length || args.some(a => typeof a !== 'string')) return UNKNOWN
    return makeFunction(args.slice(0, -1).join(','), args[args.length - 1], false, snapshot(), true) }; const callValue = (callee, thisArg, args) => { step(); ctx.callCount++; const result = callValueInner(callee, thisArg, args)
    if (result === UNKNOWN && !ctx.probe) ctx.throwRisk++; return result }
  const callValueInner = (callee, thisArg, args) => { if (isMulti(callee) || isMulti(thisArg) || args.some(isMulti))
      return multiOf(expand(callee).flatMap(one => expand(thisArg).flatMap(self => args.reduce((acc, a) => acc.flatMap(part => expand(a).map(x => [...part, x])), [[]]).slice(0, 16).map(part => callValue(one, self, part)))))
    if (isMark(callee, 'super')) { const cls = callee.cls; if (isMark(cls, 'class')) { const chain = []; for (let c = cls; isMark(c, 'class'); c = c.superClass) chain.unshift(c) ; const ctorCls = [...chain].reverse().find(c => c.ctor); if (ctorCls && !(ctx.superDone ??= new WeakSet()).has(callee.thisArg)) { ctx.superDone.add(callee.thisArg); callUser(ctorCls.ctor, callee.thisArg, args) } return callee.thisArg } return UNKNOWN }
    if (callee === UNKNOWN || callee === null || callee === undefined) { for (const a of args) expose(a); return UNKNOWN }; if (typeof callee === 'function') { try { return sanitize(callee(...args.map(convertArg))) } catch { return UNKNOWN } }
    if (isMark(callee, 'bound')) return callValue(callee.fn, callee.thisArg, [...callee.preset, ...args]); if (isMark(callee, 'fn')) return callUser(callee, thisArg, args)
    if (isMark(callee, 'native')) return thisArg === undefined ? UNKNOWN : applyNative(callee.recv[symKey(callee.identName)], thisArg, args); if (isMark(callee, 'method')) { const { recv, identName } = callee
      if (isMark(recv, 'promise')) { if (identName === 'then') { const cb = recv.rejected ? args[1] : args[0]
          if (!isMark(cb, 'fn') && typeof cb !== 'function') return recv; const out = callValue(cb, undefined, [recv.value])
          return isMark(out, 'promise') ? out : { __kind: 'promise', value: out } }
        if (identName === 'catch') { if (!recv.rejected) return recv; const out = callValue(args[0], undefined, [recv.value])
          return isMark(out, 'promise') ? out : { __kind: 'promise', value: out } }
        if (identName === 'finally') { if (isMark(args[0], 'fn')) callValue(args[0], undefined, []); return recv } return UNKNOWN }
      if (isMark(recv, 'iterator')) { if (identName === 'next') { if (recv.index < recv.values.length) return { value: recv.values[recv.index++], done: false }; const value = recv.returned ? undefined : recv.returnValue; recv.returned = true; return { value, done: true } }
        if (identName === 'return') { recv.index = recv.values.length; recv.returned = true; return { value: args[0], done: true } }; if (identName === 'Symbol.iterator') return recv; return UNKNOWN }
      if (recv instanceof Map || recv instanceof Set || recv instanceof WeakMap || recv instanceof WeakSet) { if (identName === 'get') return recv.get(args[0]); if (identName === 'set') { recv.set(args[0], args[1]); record(args[1]); return recv } if (identName === 'add') { recv.add(args[0]); record(args[0]); return recv }; if (identName === 'has') return recv.has(args[0])
        if (identName === 'delete') return recv.delete(args[0]); if (identName === 'clear') { recv.clear(); return undefined }; if (identName === 'forEach') { for (const [k, v] of recv instanceof Map ? recv : [...recv].map(x => [x, x])) callValue(args[0], args[1], [v, k, recv]); return undefined }
        if (['values', 'keys', 'entries'].includes(identName) && (recv instanceof Map || recv instanceof Set)) return { __kind: 'iterator', values: [...recv[identName]()], index: 0 } ; if (identName === 'Symbol.iterator' && (recv instanceof Map || recv instanceof Set)) return { __kind: 'iterator', values: [...recv], index: 0 }; return UNKNOWN }
      if (['call', 'apply', 'bind'].includes(identName) && (isMark(recv, 'fn') || isMark(recv, 'builtin') || isMark(recv, 'method') || isMark(recv, 'bound') || isMark(recv, 'native'))) {
        if (identName === 'bind') return { __kind: 'bound', fn: recv, thisArg: args[0], preset: args.slice(1) }; if (identName === 'call') return callValue(recv, args[0], args.slice(1)); const list = args[1]
        return callValue(recv, args[0], Array.isArray(list) || typeof list === 'string' ? [...list] : list === null || list === undefined ? [] : [UNKNOWN]) }
      const proto = typeof recv === 'string' ? String.prototype : Array.isArray(recv) ? Array.prototype : typeof recv === 'number' ? Number.prototype : typeof recv === 'boolean' ? Boolean.prototype : typeof recv === 'bigint' ? BigInt.prototype : Object.prototype
      return typeof proto[symKey(identName)] === 'function' && thisArg !== undefined ? applyNative(proto[symKey(identName)], thisArg, args) : UNKNOWN }; if (isMark(callee, 'builtin')) return callBuiltin(callee.identName, thisArg, args)
    if (isMark(callee, 'ns')) return callBuiltin(callee.identName, thisArg, args); return UNKNOWN }
  const callBuiltin = (rawName, thisArg, args) => { const identName = rawName.replace(/^Global\./, ''); if (identName.startsWith('proto:')) { const [, type, method] = identName.split(':')
      const proto = { String: String.prototype, Array: Array.prototype, Number: Number.prototype, Boolean: Boolean.prototype, Object: Object.prototype, RegExp: RegExp.prototype, Function: Function.prototype }[type]
      if (method === 'call' || method === 'apply' || method === 'bind') return UNKNOWN; return proto && typeof proto[method] === 'function' ? applyNative(proto[method], thisArg, args) : UNKNOWN }
    if (identName.endsWith('.prototype')) return UNKNOWN; const protoMatch = /^([A-Za-z]+)\.prototype\.([A-Za-z_$][\w$]*)$/.exec(identName); if (protoMatch) return callBuiltin('proto:' + protoMatch[1] + ':' + protoMatch[2], thisArg, args)
    if (BUILTINS.has(identName)) { if (identName === 'structuredClone') { const clone = (v, seen = new Map()) => { if (v === null || typeof v !== 'object') return v; if (seen.has(v)) return seen.get(v) ; if (isMark(v, 'fn') || isMark(v, 'class') || isMark(v, 'builtin')) return UNKNOWN; if (Array.isArray(v)) { const out = []; seen.set(v, out); for (const x of v) out.push(clone(x, seen)); return out }
          if (v instanceof Map) { const out = new Map(); seen.set(v, out); for (const [k, x] of v) out.set(clone(k, seen), clone(x, seen)); return out }
          if (v instanceof Set) { const out = new Set(); seen.set(v, out); for (const x of v) out.add(clone(x, seen)); return out }; if (isPlain(v)) { const out = {}; seen.set(v, out); for (const [k, x] of Object.entries(v)) out[k] = clone(x, seen); return out }
          try { return structuredClone(v) } catch { return UNKNOWN } }; const out = clone(a); record(out); return out }; if (identName === 'eval') { if (typeof args[0] !== 'string') return UNKNOWN
        try { return makeParser(args[0], env, ctx, { inFunction: opts.inFunction, thisValue: opts.thisValue }).parseProgram(false).v } catch (e) { if (e.budget) throw e; return UNKNOWN } }; if (args.includes(UNKNOWN)) return UNKNOWN
      const converted = args.map(a => toPrimitive(a)); if (converted.includes(UNKNOWN)) return UNKNOWN; try { return sanitize(globalThis[identName](...converted)) } catch { return UNKNOWN } }
    if (args.includes(UNKNOWN) && identName !== 'Object.assign' && identName !== 'Reflect.apply') return UNKNOWN; const [a, b, c] = args; try { switch (identName) {
        case 'String': return a === undefined ? '' : String(toPrimitive(a) === UNKNOWN ? err() : toPrimitive(a)); case 'Number': return a === undefined ? 0 : Number(toPrimitive(a))
        case 'Boolean': return Boolean(a === UNKNOWN ? err() : toPrimitive(a)); case 'BigInt': return BigInt(toPrimitive(a)); case 'Array': return args.length === 1 && typeof a === 'number' ? Array(a).fill(undefined) : [...args]
        case 'Object': return a === null || a === undefined ? {} : a; case 'RegExp': return new RegExp(toPrimitive(a), b === undefined ? undefined : toPrimitive(b)); case 'Function': return functionFromArgs(args)
        case 'Symbol': return UNKNOWN; case 'Symbol.for': return { __kind: 'symbol', identName: 'Symbol.for(' + String(toPrimitive(a)) + ')' }; case 'Date': return UNKNOWN; case 'Promise.resolve': return isMark(a, 'promise') ? a : { __kind: 'promise', value: a }
        case 'Promise.reject': return { __kind: 'promise', value: a, rejected: true }; case 'Promise.all': { const items = iterate(a); return { __kind: 'promise', value: items ? items.map(x => isMark(x, 'promise') ? x.value : x) : UNKNOWN } }
        case 'Promise.race': case 'Promise.any': return Array.isArray(a) && a.length ? (isMark(a[0], 'promise') ? a[0] : { __kind: 'promise', value: a[0] }) : { __kind: 'promise', value: UNKNOWN }
        case 'Promise.allSettled': { const items = iterate(a); return { __kind: 'promise', value: items ? items.map(x => ({ status: 'fulfilled', value: isMark(x, 'promise') ? x.value : x })) : UNKNOWN } }; case 'String.fromCharCode': case 'String.fromCodePoint': return String[identName.split('.')[1]](...args.map(x => Number(toPrimitive(x)))); case 'String.raw': {
          const raw = isPlain(a) ? a.raw : Array.isArray(a) ? a : UNKNOWN; if (!Array.isArray(raw)) return UNKNOWN; return raw.map((part, idx) => String(part) + (idx < args.length - 1 ? String(toPrimitive(args[idx + 1])) : '')).join('') }
        case 'Array.from': { const items = iterate(a) ?? (isPlain(a) && typeof a.length === 'number' ? Array.from({ length: a.length }, (_, idx) => getProp(a, String(idx))) : UNKNOWN)
          if (items === UNKNOWN) return UNKNOWN; return b === undefined ? items : items.map((x, idx) => callValue(b, c, [x, idx])) }; case 'Array.of': return [...args]; case 'Array.isArray': return Array.isArray(a)
        case 'Object.keys': { const m = materialize(a); return isPlain(m) || Array.isArray(m) ? Object.keys(m) : UNKNOWN }
        case 'Object.values': { const m = materialize(a); return isPlain(m) || Array.isArray(m) ? Object.values(m).map(x => isMark(x, 'getter') ? callValue(x.fn, m, []) : x) : UNKNOWN }
        case 'Object.entries': { const m = materialize(a); return isPlain(m) || Array.isArray(m) ? Object.entries(m) : UNKNOWN }; case 'Object.fromEntries': return Array.isArray(a) ? Object.fromEntries(a.filter(x => Array.isArray(x))) : UNKNOWN; case 'Object.assign': { const dest = isMark(a, 'ns') && a.identName === 'Global' ? {} : a
          if (!isPlain(dest) && !Array.isArray(dest)) return UNKNOWN; for (const src of args.slice(1)) assignInto(dest, src)
          if (!Object.is(dest, a)) for (const [k, x] of Object.entries(dest)) { env.set(k, x); trackAssign(k, x) }
          ctx.recorded.delete(dest); record(dest); return a }; case 'Object.create': { const proto = materialize(a); const created = {}; if (isPlain(proto) || Array.isArray(proto)) protoMap().set(created, proto)
          if (isPlain(b)) for (const [k, d] of Object.entries(b)) created[k] = isPlain(d) ? ('value' in d ? d.value : isMark(d.get, 'fn') || isMark(d.set, 'fn') ? { __kind: 'getter', fn: d.get, setter: d.set } : UNKNOWN) : UNKNOWN; record(created); return created }
        case 'Object.getPrototypeOf': case 'Reflect.getPrototypeOf': { if (isMark(a, 'class')) return isMark(a.superClass, 'class') ? a.superClass : {}; if (isPlain(a) || Array.isArray(a)) return protoMap().get(a) ?? {}; return UNKNOWN }
        case 'Object.setPrototypeOf': case 'Reflect.setPrototypeOf': { if (isPlain(a) || Array.isArray(a)) { if (isPlain(b) || Array.isArray(b) || isMark(b, 'ns') || isMark(b, 'class')) protoMap().set(a, b); else if (b === null) protoMap().delete(a) }; return a }
        case 'Object.freeze': case 'Object.seal': case 'Object.preventExtensions': return a
        case 'Object.defineProperty': case 'Reflect.defineProperty': { const dest = isMark(a, 'ns') && a.identName === 'Global' ? null : a
            if (isPlain(c)) { const stored = 'value' in c ? c.value : isMark(c.get, 'fn') || isMark(c.set, 'fn') ? { __kind: 'getter', fn: c.get, setter: c.set } : UNKNOWN
              if (dest === null) { env.set(String(b), stored); trackAssign(String(b), stored) }
              else if (isPlain(dest) || Array.isArray(dest)) { dest[String(b)] = stored; ctx.recorded.delete(dest); record(dest) } }
            return a }
        case 'Object.defineProperties': { if (isPlain(b)) for (const [k, d] of Object.entries(b)) callBuiltin('Object.defineProperty', thisArg, [a, k, d]); return a }
        case 'Reflect.deleteProperty': { if (isMark(a, 'ns') && a.identName === 'Global') env.delete(String(b))
          else if (isPlain(a) || Array.isArray(a)) delete a[String(b)]; return true }
        case 'Object.getOwnPropertyDescriptor': { const m = materialize(a); if (!isPlain(m) && !Array.isArray(m)) return UNKNOWN
          const found = getProp(m, String(b)); return found === undefined && !(String(b) in m) ? undefined : { value: found, get: isMark(m[String(b)], 'getter') ? m[String(b)].fn : undefined } }
        case 'Object.getOwnPropertyDescriptors': { const m = materialize(a); return isPlain(m) || Array.isArray(m)
          ? Object.fromEntries(Object.keys(m).map(k => [k, { value: getProp(m, k) }])) : UNKNOWN } case 'Object.hasOwn': return isPlain(a) || Array.isArray(a) ? String(b) in a : UNKNOWN
        case 'JSON.parse': return sanitize(JSON.parse(toPrimitive(a), isMark(b, 'fn') ? wrapCallback(b) : undefined))
        case 'JSON.stringify': return isMark(a, 'fn') || isMark(a, 'builtin') ? undefined : JSON.stringify(a, isMark(b, 'fn') ? wrapCallback(b) : undefined, c); case 'Reflect.get': return getProp(a, b)
        case 'Reflect.set': setRef({ obj: a, key: b }, c); return true; case 'Reflect.has': return isPlain(a) || Array.isArray(a) ? String(b) in a : UNKNOWN
        case 'Reflect.ownKeys': { const m = materialize(a); return isPlain(m) || Array.isArray(m) ? Object.keys(m) : UNKNOWN }; case 'Reflect.apply': return callValue(a, b, Array.isArray(c) ? c : [UNKNOWN])
        case 'Reflect.construct': return construct(a, Array.isArray(b) ? b : [UNKNOWN]); case 'Buffer.from': case 'Buffer.alloc': case 'Buffer.allocUnsafe': case 'Buffer.concat': case 'Buffer.isBuffer': case 'Buffer.byteLength': {
          const converted = args.map(convertArg); return converted.includes(UNKNOWN) ? UNKNOWN : sanitize(Buffer[identName.split('.')[1]](...converted)) }; default: break; }; if (identName.startsWith('Math.')) { const method = identName.slice(5)
        if (method === 'random' || typeof Math[method] !== 'function') return UNKNOWN; return applyNative(Math[method], Math, args) }
      if (/^(Uint8Array|Uint16Array|Uint32Array|Int8Array|Int16Array|Int32Array|Float32Array|Float64Array)\.(from|of)$/.test(identName)) { const [ctorName, method] = identName.split('.'); const converted = args.map(convertArg)
        return converted.includes(UNKNOWN) ? UNKNOWN : sanitize(globalThis[ctorName][method](...converted)) }; if (identName === 'URL.createObjectURL' || identName === 'URL.revokeObjectURL') return UNKNOWN; const [ns, method] = identName.split('.')
      const host = globalThis[ns]; if (host && typeof host[method] === 'function' && NAMESPACES.has(ns)) return applyNative(host[method], host, args) } catch (e) { if (e && e.budget) throw e; return UNKNOWN }; return UNKNOWN }
  if (!ctx.primHookSet) { ctx.primHookSet = true; primHook = v => { if (ctx.primDepth > 5) return undefined; ctx.primDepth++
      try { for (const key of ['Symbol.toPrimitive', 'valueOf', 'toString']) { const m = getProp(v, key)
          if (isMark(m, 'fn') || isMark(m, 'builtin') || isMark(m, 'method') || isMark(m, 'bound')) {
            const r = callValue(m, v, key === 'Symbol.toPrimitive' ? ['default'] : [])
            if (typeof r === 'string' || typeof r === 'number' || typeof r === 'boolean' || typeof r === 'bigint') return r } }
        return undefined } finally { ctx.primDepth-- } } }
  const captureDefault = pat => { const snap = snapshot(); const start = i; ctx.probe++
    try { parseAssign() } finally { ctx.probe-- }
    pat.defaultText = text.slice(start, i); restore(snap) }
  const evalDefault = pat => 'defaultText' in pat ? makeParser(pat.defaultText, env, ctx, opts).parseComma().v : pat.defaultValue
  const parsePattern = () => { ws(); if (eat('[')) { const elems = []; let rest = null; while (!eat(']')) { if (eat(',')) { elems.push(null); continue }; if (eat('...')) { rest = parsePattern(); expect(']'); break }
        const p = parsePattern(); if (eat('=')) captureDefault(p); elems.push(p); if (!eat(',')) { expect(']'); break } }; return { elems, rest } }; if (eat('{')) { const props = []; let rest = null; while (!eat('}')) {
        if (eat('...')) { rest = parsePattern() } else { let key; if (eat('[')) { key = parseComma().v; if (isMark(key, 'builtin') || isMark(key, 'ns')) key = key.identName; expect(']') } else if (peek() === "'" || peek() === '"') key = parseString(); else if (/[0-9]/.test(peek())) key = String(parseNumber())
          else key = ident(); if (!key && key !== '') err(); const pattern = eat(':') ? parsePattern() : { identName: key }; if (eat('=')) captureDefault(pattern); props.push({ key, pattern }) }
        if (!eat(',')) { expect('}'); break } }; return { props, rest } }; const identName = ident(); if (!identName) err(); return { identName } }; const bindParams = args => { const names = []; let idx = 0; ws(); while (i < n) { if (eat('...')) {
        const p = parsePattern(); names.push(...patternNames(p)); bindPattern(p, args.slice(idx)); idx = args.length } else { const p = parsePattern(); names.push(...patternNames(p)); let value = idx < args.length ? args[idx] : undefined
        if (eat('=')) { const holder = {}; captureDefault(holder); if (value === undefined) value = evalDefault(holder) }; bindPattern(p, value); idx++; }; if (!eat(',')) break; ws(); if (i >= n) break; }; return names }; const probeFunction = fn => { ctx.probe++; try {
      const child = new Map(); makeParser(fn.paramsText, child, ctx).bindParams([]); const body = makeParser(fn.bodyText, child, ctx, { inFunction: true }); if (fn.exprBody) body.parseComma(); else body.parseProgram(false)
    } catch (e) { if (e.budget) throw e } finally { ctx.probe-- } }; const finishFunction = (paramsText, closure, flags = {}) => { ws(); ctx.probe++; try { if (eat('{')) { const start = i; const close = scanMatching(start - 1); const child = new Map()
        const frame = { env: child, names: new Set(), fn: true }; ctx.scopes.push(frame); let probePos = 0
        try { for (const n of makeParser(paramsText, child, ctx).bindParams([])) frame.names.add(n)
          const bodyParser = makeParser(close > 0 ? text.slice(start, close) : text.slice(start), child, ctx, { inFunction: true })
          bodyParser.parseProgram(close > 0 ? false : true); probePos = bodyParser.pos() }
        finally { ctx.scopes.pop() }
        if (close > 0 && probePos <= close - start) { i = close + 1; return makeFunction(paramsText, text.slice(start, close), false, closure, false, flags) }
        i = start + probePos; return makeFunction(paramsText, text.slice(start, i - 1), false, closure, false, flags) }
      const start = i; const child = new Map(); makeParser(paramsText, child, ctx).bindParams([])
      const exprParser = makeParser(text.slice(start), child, ctx, { inFunction: true }); exprParser.parseAssign(); i = start + exprParser.pos()
      return makeFunction(paramsText, text.slice(start, i), true, closure, false, flags) } finally { ctx.probe-- } }; const parseFunctionValue = (isAsync = false) => { eat('async'); expect('function'); const generator = eat('*')
    const identName = peekIdent() && peek() !== '(' ? ident() : ''; ws(); if (peek() !== '(') err(); const close = scanMatching(i); if (close < 0) err(); const paramsText = text.slice(i + 1, close); i = close + 1; const closure = snapshot()
    const fn = finishFunction(paramsText, closure, { isAsync, generator }); fn.identName = identName; if (identName) fn.closure.set(identName, fn); return fn }; const parseArrow = (paramsText, isAsync = false) => { expect('=>'); return finishFunction(paramsText, snapshot(), { arrow: true, isAsync }) }
  const parseString = () => { ws(); const quote = text[i]; if (quote !== "'" && quote !== '"') err(); let j = i + 1; while (j < n && text[j] !== quote && text[j] !== '\n' && text[j] !== '\r') j += text[j] === '\\' ? 2 : 1
    if (text[j] !== quote) err(); const raw = text.slice(i + 1, j); i = j + 1; return unescapeJs(raw) }; const parseNumber = () => { ws()
    const m = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*)?\.\d[\d_]*(?:[eE][+-]?\d+)?|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)n?/.exec(text.slice(i, i + 80)); if (!m) err(); i += m[0].length
    const raw = m[0].replace(/_/g, ''); if (raw.endsWith('n')) return BigInt(raw.slice(0, -1)); if (/^0[0-7]+$/.test(raw)) return parseInt(raw, 8); return Number(raw) }; const parseTemplate = () => { expect('`')
    const parts = [], rawParts = [], values = []; let cooked = '', raw = ''; while (i < n) { const c = text[i]; if (c === '`') { i++; parts.push(cooked); rawParts.push(raw); break }; if (c === '$' && text[i + 1] === '{') {
        parts.push(cooked); rawParts.push(raw); cooked = ''; raw = ''; i += 2; values.push(parseComma().v); expect('}'); continue; }
      if (c === '\\') { raw += text.slice(i, i + 2); cooked += unescapeJs(text.slice(i, i + 2)); i += 2; continue }; cooked += c; raw += c; i++; }
    const combos = values.reduce((acc, v) => acc.flatMap(part => expand(v).map(x => [...part, x])), [[]]).slice(0, 16)
    const built = combos.map(part => part.every(v => toPrimitive(v) !== UNKNOWN)
      ? parts.map((piece, idx) => piece + (idx < part.length ? String(toPrimitive(part[idx])) : '')).join('') : UNKNOWN)
    return { value: multiOf(built), parts, rawParts, values } }; const parseRegex = () => {
    let j = i + 1, inClass = false; while (j < n && text[j] !== '\n') { const c = text[j]; if (c === '\\') { j += 2; continue }; if (c === '[') inClass = true; else if (c === ']') inClass = false; else if (c === '/' && !inClass) break; j++
    }; if (text[j] !== '/') err(); const pattern = text.slice(i + 1, j); j++; let flags = ''; while (j < n && /[a-z]/.test(text[j])) flags += text[j++]; i = j; try { return new RegExp(pattern, flags) } catch { return UNKNOWN } }
  const parseArrayLiteral = () => { expect('['); const elems = [], values = []; let partial = false; while (!eat(']')) { if (eat(',')) { elems.push(null); values.push(undefined); continue }; const spread = eat('...')
      const item = parseAssign(); elems.push({ ...item, spread }); if (spread) { const lists = expand(item.v).map(one => iterate(one)); if (lists.every(Boolean)) { const width = Math.max(0, ...lists.map(list => list.length))
          for (let idx = 0; idx < width; idx++) values.push(multiOf(lists.map(list => idx < list.length ? list[idx] : undefined))) }
        else { partial = true; values.push(UNKNOWN) } } else values.push(item.v); if (!eat(',')) { expect(']'); break } }; if (partial || values.includes(UNKNOWN)) ctx.partial.add(values); return node(values, { elems }) }
  const parseObjectLiteral = () => { expect('{'); const obj = {}, props = []; let partial = false; while (!eat('}')) { if (eat('...')) { const src = parseAssign().v
        if (expand(src).some(one => isPlain(materialize(one)) || Array.isArray(one))) assignInto(obj, src); else partial = true } else { let modifier = ''; const save = i; const word = peekIdent(); if (['get', 'set', 'async'].includes(word)) {
          ident(); if (peek() !== ':' && peek() !== ',' && peek() !== '}' && peek() !== '(' && peek() !== '=') modifier = word; else i = save }; const genMark = eat('*'); let key; if (eat('[')) { key = parseComma().v; if (isMark(key, 'builtin') || isMark(key, 'ns') || isMark(key, 'symbol')) key = key.identName; expect(']') }
        else if (peek() === "'" || peek() === '"') key = parseString(); else if (/[0-9]/.test(peek())) key = String(parseNumber()); else key = ident(); if (key === '' || key === undefined) err(); ws(); if (peek() === '(') {
          const close = scanMatching(i); if (close < 0) err(); const paramsText = text.slice(i + 1, close); i = close + 1; const fn = finishFunction(paramsText, snapshot(), { isAsync: modifier === 'async', generator: genMark })
          const value = modifier === 'get' ? { __kind: 'getter', fn } : modifier === 'set' ? { __kind: 'setter', fn } : fn; if (typeof key === 'string' || typeof key === 'number') obj[String(key)] = value; else partial = true
          props.push({ key, valueNode: node(value) }) } else if (eat(':')) { const valueNode = parseAssign(); if (key === '__proto__' && (isPlain(valueNode.v) || Array.isArray(valueNode.v))) protoMap().set(obj, valueNode.v); else if (typeof key === 'string' || typeof key === 'number') obj[String(key)] = valueNode.v; else if (isMulti(key)) for (const k of key.values) if (typeof k === 'string' || typeof k === 'number') obj[String(k)] = valueNode.v; else partial = true
          props.push({ key, valueNode }) } else { let valueNode = node(env.has(key) ? env.get(key) : UNKNOWN, { ref: { identName: key } }); if (eat('=')) valueNode = { ...node(parseAssign().v), ref: { identName: key }, assignDefault: true }
          obj[String(key)] = valueNode.v; props.push({ key, valueNode }) } }; if (!eat(',')) { expect('}'); break } }; if (partial) ctx.partial.add(obj); return node(obj, { props }) }; const parseClass = () => { expect('class')
    let identName = ''; if (peekIdent() && peekIdent() !== 'extends') identName = ident(); let superClass; if (eat('extends')) superClass = parseAssign().v; expect('{'); const statics = {}, methods = {}, fields = {}, staticBlocks = []; let ctor = null; while (!eat('}')) { if (eat(';')) continue
      let isStatic = false, modifier = ''; for (let k = 0; k < 3; k++) { const word = peekIdent()
        if (word === 'static' && !isStatic) { ident(); isStatic = true; if (peek() === '{') { const brace = i; i++; const close = scanMatching(brace)
            staticBlocks.push(text.slice(i, close > 0 ? close : n)); i = close > 0 ? close + 1 : n; break } continue }
        if (['get', 'set', 'async'].includes(word)) { const save = i; ident(); if (peek() !== '(' && peek() !== '=' && peek() !== ';') { modifier = word; continue } i = save }; break; }; if (peek() === '}') continue; const genMark = eat('*'); let key
      if (eat('[')) { key = parseComma().v; if (isMark(key, 'builtin') || isMark(key, 'ns')) key = key.identName; expect(']') } else if (peek() === "'" || peek() === '"') key = parseString(); else if (peek() === '#') { i++; key = '#' + ident() } else key = ident(); if (!key) err(); ws(); if (peek() === '(') {
        const close = scanMatching(i); if (close < 0) err(); const paramsText = text.slice(i + 1, close); i = close + 1; const fn = finishFunction(paramsText, snapshot(), { isAsync: modifier === 'async', generator: genMark })
        const value = modifier === 'get' ? { __kind: 'getter', fn } : modifier === 'set' ? { __kind: 'setter', fn } : fn; if (key === 'constructor') ctor = fn; else if (isStatic) statics[String(key)] = value
        else methods[String(key)] = value } else if (eat('=')) { if (isStatic) statics[String(key)] = parseAssign().v
          else { const start = i, snap = snapshot(); ctx.probe++; try { parseAssign() } finally { ctx.probe-- } restore(snap); fields[String(key)] = { __fieldText: text.slice(start, i) } } eat(';') }
        else { if (isStatic) statics[String(key)] = undefined; else fields[String(key)] = { __fieldText: 'undefined' }; eat(';') } }; const cls = { __kind: 'class', identName, statics, methods, fields, ctor, superClass, defEnv: env }
    for (const [bag, isStatic] of [[statics, true], [methods, false]]) for (const m of Object.values(bag)) { const fn = isMark(m, 'getter') || isMark(m, 'setter') ? m.fn : m; if (isMark(fn, 'fn')) { fn.superClass = superClass; fn.isStatic = isStatic } }
    if (isMark(ctor, 'fn')) { ctor.superClass = superClass; ctor.isStatic = false }; if (identName) for (const m of [...Object.values(statics), ...Object.values(methods), ctor]) { const fn = isMark(m, 'getter') || isMark(m, 'setter') ? m.fn : m; if (isMark(fn, 'fn')) fn.closure.set(identName, cls) }
    for (const blockText of staticBlocks) { const blockEnv = new Map(env); if (identName) blockEnv.set(identName, cls); const frame = { env: blockEnv, names: new Set(), snapshot: new Map(blockEnv) }; ctx.scopes.push(frame)
      try { makeParser(blockText, blockEnv, ctx, { inFunction: true, thisValue: cls, superValue: { __kind: 'super', cls: superClass, thisArg: cls, isStatic: true } }).parseProgram(false) } catch (e) { if (e.budget) throw e } finally { ctx.scopes.pop() }
      for (const [k, v] of blockEnv) if (k !== identName && !frame.names.has(k) && env.get(k) !== v) { env.set(k, v); trackAssign(k, v) } }; record(statics); return cls }; const parseArgs = () => { expect('('); const args = []; while (!eat(')')) {
      if (eat('...')) { const v = parseAssign().v; const lists = expand(v).map(one => iterate(one)); if (lists.every(Boolean)) { const width = Math.max(0, ...lists.map(list => list.length))
          for (let idx = 0; idx < width; idx++) args.push(multiOf(lists.map(list => idx < list.length ? list[idx] : undefined))) } else args.push(UNKNOWN) } else args.push(parseAssign().v)
      if (!eat(',')) { expect(')'); break } }; return args }; const memberNode = (objNode, key) => node(getProp(objNode.v, key), { ref: { obj: objNode.v, key }, thisArg: objNode.v }); const parseCallChain = (start, allowCall = true) => {
    let current = start; for (;;) { step(); ws(); if (text.startsWith('?.', i) && !/[0-9]/.test(text[i + 2] ?? '')) { i += 2; const nullish = current.v === null || current.v === undefined; const csnap = collectSnap(); if (peek() === '(') { if (!allowCall) break; const args = parseArgs(); if (nullish) collectRollback(csnap)
          current = node(nullish ? undefined : callValue(current.v, current.thisArg, args)) } else if (eat('[')) { const key = parseComma().v; expect(']'); if (nullish) collectRollback(csnap)
          current = current.v === null || current.v === undefined ? node(undefined) : memberNode(current, key) } else { const identName = ident(); if (!identName) err()
          current = nullish ? { ...node(undefined), nullishChain: true } : memberNode(current, identName) }; continue; }; if (current.nullishChain && peek() === '(') { const csnap = collectSnap(); parseArgs(); collectRollback(csnap); current = { ...node(undefined), nullishChain: true }; continue; }
      if (current.nullishChain && peek() === '[') { const csnap = collectSnap(); i++; parseComma(); expect(']'); collectRollback(csnap); current = { ...node(undefined), nullishChain: true }; continue; }
      if (text[i] === '.' && text[i + 1] !== '.' && /[\p{L}_$]/u.test(text[i + 1] ?? '')) { i++
        current = memberNode(current, ident()); continue; }
      if (text[i] === '.' && text[i + 1] === '#') { i += 2; current = memberNode(current, '#' + ident()); continue; }
      if (peek() === '[') { i++; const key = parseComma().v; expect(']'); current = memberNode(current, key); continue; }; if (allowCall && peek() === '(') { const args = parseArgs()
        current = node(callValue(current.v, current.thisArg, args)); continue; }; if (allowCall && peek() === '`') { const tpl = parseTemplate(); const parts = [...tpl.parts]; parts.raw = tpl.rawParts
        current = node(callValue(current.v, current.thisArg, [parts, ...tpl.values])); continue; }; break; }; return current }; const parsePrimary = () => { step(); if (++ctx.depth > 2000) { ctx.depth--; err() }; try { ws()
      const c = text[i] ?? ''; if (c === "'" || c === '"') return node(parseString()); if (c === '`') return node(parseTemplate().value); if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(text[i + 1] ?? ''))) return node(parseNumber())
      if (c === '/') return node(parseRegex()); if (c === '(') { i++; const inner = parseComma(); expect(')'); return inner }; if (c === '[') return parseArrayLiteral(); if (c === '{') return parseObjectLiteral(); const identName = ident()
      if (!identName) err(); if (identName === 'true') return node(true); if (identName === 'false') return node(false); if (identName === 'null') return node(null); if (identName === 'this') return node(opts.thisValue ?? UNKNOWN); if (identName === 'super') return node(opts.superValue ?? UNKNOWN)
      if (identName === 'function') { i -= identName.length; return node(parseFunctionValue()) }; if (identName === 'class') { i -= identName.length; return node(parseClass()) }
      if (identName === 'async' && peekIdent() === 'function') return node(parseFunctionValue(true)); if (identName === 'import') return node({ __kind: 'builtin', identName: 'import' }); if (env.has(identName)) { const x = env.get(identName); return node(isMark(x, 'getter') ? callValue(x.fn, { __kind: 'ns', identName: 'Global' }, []) : x, { ref: { identName } }) }
      if (identName === 'undefined') return node(undefined); if (identName === 'NaN') return node(NaN); if (identName === 'Infinity') return node(Infinity)
      if (['globalThis', 'window', 'self', 'global'].includes(identName)) return node({ __kind: 'ns', identName: 'Global' }); if (NAMESPACES.has(identName)) return node({ __kind: 'ns', identName })
      if (BUILTINS.has(identName)) return node({ __kind: 'builtin', identName }); return node(UNKNOWN, { ref: { identName } }) } finally { ctx.depth-- } }; const applyBinary = (op, a, b) => { if (isMulti(a) || isMulti(b)) return multiOf(expand(a).flatMap(one => expand(b).map(two => applyBinary(op, one, two))))
    if (op === '&&') return truthy(a) === UNKNOWN ? multiOf([a, b]) : truthy(a) ? b : a; if (op === '||') return truthy(a) === UNKNOWN ? multiOf([a, b]) : truthy(a) ? a : b
    if (op === '??') return a === UNKNOWN ? multiOf([a, b]) : a === null || a === undefined ? b : a; if (a === UNKNOWN || b === UNKNOWN) return UNKNOWN; if (op === 'instanceof') { if (isMark(b, 'class')) { for (let c = classMap().get(a); isMark(c, 'class'); c = c.superClass) if (c === b) return true; return classMap().has(a) ? false : UNKNOWN }
      if (isMark(b, 'fn')) { for (let o = a; o && typeof o === 'object'; o = protoMap().get(o)) if (b.protoObj && o === b.protoObj) return true; return UNKNOWN }; if (!isMark(b, 'ns')) return UNKNOWN
      const types = { String: 'string', Number: 'number', Boolean: 'boolean', BigInt: 'bigint', Array: null, Object: null, Function: null }; if (b.identName === 'Array') return Array.isArray(a)
      if (b.identName === 'Object') return a !== null && (typeof a === 'object' || isMark(a, 'fn')); if (b.identName === 'Function') return isMark(a, 'fn') || isMark(a, 'builtin'); return types[b.identName] ? typeof a === types[b.identName] : UNKNOWN }
    if (op === 'in') { const m = materialize(b); return (isPlain(m) || Array.isArray(m)) && typeof toPrimitive(a) === 'string' ? String(toPrimitive(a)) in m : UNKNOWN } const pa = toPrimitive(a), pb = toPrimitive(b); if (pa === UNKNOWN || pb === UNKNOWN) return UNKNOWN
    try { switch (op) { case '+': return pa + pb; case '-': return pa - pb; case '*': return pa * pb; case '/': return pa / pb; case '%': return pa % pb; case '**': return pa ** pb; case '<<': return pa << pb; case '>>': return pa >> pb
        case '>>>': return pa >>> pb; case '&': return pa & pb; case '|': return pa | pb; case '^': return pa ^ pb; case '==': return a !== null && typeof a === 'object' && b !== null && typeof b === 'object' ? a === b : pa == pb
        case '!=': return a !== null && typeof a === 'object' && b !== null && typeof b === 'object' ? a !== b : pa != pb; case '===': return a === b; case '!==': return a !== b; case '<': return pa < pb; case '<=': return pa <= pb
        case '>': return pa > pb; case '>=': return pa >= pb; default: return UNKNOWN } } catch { return UNKNOWN } }; const parseUnary = () => { ws(); if (eat('++') || eat('--')) { const op = text.slice(i - 2, i)
      const target = parseUnary(); const value = multiOf(expand(target.v).map(one => one === UNKNOWN ? UNKNOWN : Number(toPrimitive(one)) + (op === '++' ? 1 : -1))); if (target.ref) setRef(target.ref, value); return node(value) }; const word = peekIdent()
    if (['typeof', 'void', 'delete', 'await', 'yield'].includes(word)) { ident(); const delegate = word === 'yield' && eat('*'); const operand = word === 'yield' ? parseAssign() : parseUnary()
      if (word === 'yield') { const frame = ctx.yieldStack[ctx.yieldStack.length - 1]; if (frame) { const items = delegate ? iterate(operand.v) : null; if (items) frame.values.push(...items); else frame.values.push(operand.v) }; return node(UNKNOWN) }
      if (word === 'await') return node(isMark(operand.v, 'promise') ? operand.v.value : operand.v)
      if (word === 'typeof') { if (operand.ref?.identName && !env.has(operand.ref.identName) && !NAMESPACES.has(operand.ref.identName) && !BUILTINS.has(operand.ref.identName) && !['globalThis', 'window', 'self', 'global', 'undefined', 'NaN', 'Infinity'].includes(operand.ref.identName)) return node('undefined'); return node(multiOf(expand(operand.v).map(one => one === UNKNOWN ? UNKNOWN : isMark(one, 'fn') || isMark(one, 'builtin') || isMark(one, 'method') ? 'function' : one === null ? 'object' : typeof one))) }
      if (word === 'void') return node(undefined); if (word === 'delete') { if (operand.ref && !operand.ref.identName) {
        if (isMark(operand.ref.obj, 'ns') && operand.ref.obj.identName === 'Global') env.delete(String(operand.ref.key))
        else if (isPlain(operand.ref.obj) || Array.isArray(operand.ref.obj)) delete operand.ref.obj[operand.ref.key] }
      return node(true) }
      return operand }; if (word === 'new') { ident(); if (eat('.')) { ident(); return node(UNKNOWN) }; const callee = parseCallChain(parsePrimary(), false); const args = peek() === '(' ? parseArgs() : []
      return parseCallChain(node(construct(callee.v, args))) }; const c = peek(); if (['-', '+', '~', '!'].includes(c) && eat(c)) { const operand = parseUnary()
      return node(multiOf(expand(operand.v).map(one => { if (one === UNKNOWN) return UNKNOWN; const p = toPrimitive(one); if (p === UNKNOWN) return UNKNOWN
        try { return c === '-' ? -p : c === '+' ? +p : c === '~' ? ~p : !p } catch { return UNKNOWN } }))) }; let current = parseCallChain(parsePrimary()); const beforeWs = i; ws()
    if (!/[\n\r\u2028\u2029]/.test(text.slice(beforeWs, i)) && (text.startsWith('++', i) || text.startsWith('--', i))) { const op = text.slice(i, i + 2); i += 2; if (current.ref && current.v !== UNKNOWN) setRef(current.ref, multiOf(expand(current.v).map(one => one === UNKNOWN ? UNKNOWN : Number(toPrimitive(one)) + (op === '++' ? 1 : -1))))
      return node(current.v) }; return current }
  const BINARY = { '??': 3, '||': 4, '&&': 5, '|': 6, '^': 7, '&': 8, '==': 9, '!=': 9, '===': 9, '!==': 9, '<': 10, '<=': 10, '>': 10, '>=': 10, in: 10, instanceof: 10, '<<': 11, '>>': 11, '>>>': 11, '+': 12, '-': 12, '*': 13, '/': 13, '%': 13, '**': 14 }
  const peekBinary = () => { ws(); if (/^(?:&&|\|\||\?\?|\*\*|<<|>>)=/.test(text.slice(i, i + 3))) return ''
    for (const op of ['>>>=', '>>>', '===', '!==', '**', '<<', '>>', '<=', '>=', '==', '!=', '&&', '||', '??']) if (text.startsWith(op, i)) return op === '>>>=' ? '' : op; const word = peekIdent()
    if (word === 'in' || word === 'instanceof') return word; const c = text[i] ?? ''; if ('+-*/%<>&|^'.includes(c) && text[i + 1] !== '=') return c; return '' }; const parseBinary = minPrec => { let left = parseUnary(); for (;;) {
      const op = peekBinary(); if (!op || BINARY[op] < minPrec) break; i += op.length; const logical = ['&&', '||', '??'].includes(op); const snap = logical ? snapshot() : null; const csnap = logical ? collectSnap() : null; const right = parseBinary(BINARY[op] + (op === '**' ? 0 : 1))
      if (logical) { const short = op === '&&' ? truthy(left.v) === false : op === '||' ? truthy(left.v) === true : left.v !== UNKNOWN && left.v !== null && left.v !== undefined; if (short) { restore(snap); collectRollback(csnap) }
        else if (left.v === UNKNOWN || truthy(left.v) === UNKNOWN) { const after = snapshot(); restore(snap); mergeEnvs(snap, after) } }; left = node(applyBinary(op, left.v, right.v)) }; return left }; const parseConditional = () => { const cond = parseBinary(0); ws()
    if (text[i] !== '?' || text[i + 1] === '.' || text[i + 1] === '?') return cond; i++; const snap = snapshot(); const t = truthy(cond.v); const csnap = collectSnap(); const thenNode = parseAssign(); const thenEnv = snapshot(); if (t === false) collectRollback(csnap); restore(snap); expect(':'); const csnap2 = collectSnap(); const elseNode = parseAssign()
    const elseEnv = snapshot(); if (t === true) collectRollback(csnap2); if (t === true) restore(thenEnv); else if (t === false) restore(elseEnv); else { restore(snap); mergeEnvs(thenEnv, elseEnv) }
    return node(t === true ? thenNode.v : t === false ? elseNode.v : multiOf([thenNode.v, elseNode.v])) }; const nodeToPattern = item => { if (!item) return null
    if (item.spread) return { rest: nodeToPattern({ ...item, spread: false }), elems: [], props: null }; if (item.assignDefault && item.ref?.identName) return { identName: item.ref.identName, defaultValue: item.v }; if (item.elems) { const elems = []
      let rest = null; for (const el of item.elems) { if (el?.spread) rest = nodeToPattern({ ...el, spread: false }); else elems.push(el ? nodeToPattern(el) : null) }; return { elems, rest } }; if (item.props) { const props = []
      for (const { key, valueNode } of item.props) props.push({ key, pattern: nodeToPattern(valueNode) }); return { props, rest: null } }; if (item.ref?.identName) return { identName: item.ref.identName }; if (item.ref) return { ref: item.ref }
    return null }; const parseAssignBody = () => { ws(); const save = i; const word = peekIdent(); if (word === 'async') { ident(); if (peek() === '(') { const close = scanMatching(i)
        if (close > 0 && text.slice(close + 1).trimStart().startsWith('=>')) { const paramsText = text.slice(i + 1, close); i = close + 1; return node(parseArrow(paramsText, true)) } }; const identName = peekIdent(); if (identName) { ident()
        if (text.startsWith('=>', i)) return node(parseArrow(identName, true)) }; i = save } else if (word && word !== 'function' && word !== 'class') { ident(); ws(); if (text.startsWith('=>', i)) return node(parseArrow(word)); i = save
    } else if (peek() === '(') { const close = scanMatching(i); if (close > 0 && text.slice(close + 1).trimStart().startsWith('=>')) { const paramsText = text.slice(i + 1, close); i = close + 1; return node(parseArrow(paramsText)) } }
    const left = parseConditional(); ws()
    const op = ['>>>=', '**=', '<<=', '>>=', '&&=', '||=', '??=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '='].find(candidate => text.startsWith(candidate, i) && !(candidate === '=' && (text[i + 1] === '=' || text[i + 1] === '>')))
    if (!op) return left; i += op.length; const csnap = collectSnap(); const right = parseAssign()
    if (['&&=', '||=', '??='].includes(op)) { const short = op === '&&=' ? truthy(left.v) === false : op === '||=' ? truthy(left.v) === true : left.v !== UNKNOWN && left.v !== null && left.v !== undefined; if (short) { collectRollback(csnap); return node(left.v) } }
    if (op === '=') { if (left.ref) setRef(left.ref, right.v); else if (left.elems || left.props) bindPattern(nodeToPattern(left), right.v); return node(right.v) }; const baseOp = op.slice(0, -1)
    if (['&&', '||', '??'].includes(baseOp) && left.ref && !left.ref.identName && (isMulti(left.ref.key) || isMulti(left.ref.obj))) {
      const results = []
      for (const one of expand(left.ref.obj)) for (const k of expand(left.ref.key)) {
        const old = getProp(one, k); const next = applyBinary(baseOp, old, right.v); results.push(next)
        if (isPlain(one) || Array.isArray(one)) { one[k] = multiOf([old, next]); ctx.recorded.delete(one); record(one) }
        else setRef({ obj: one, key: k }, next) }
      return node(multiOf(results)) }
    const value = applyBinary(baseOp, left.v, right.v); if (left.ref) setRef(left.ref, value); return node(value) }; const parseAssign = () => { if (++ctx.depth > 4000) { ctx.depth--; err() }; try { return parseAssignBody() } finally { ctx.depth-- } }; const parseComma = () => { let current = parseAssign()
    while (eat(',')) current = parseAssign(); return current }; const parseDeclarators = (kind = 'const', register = true) => { const names = []; for (;;) { const pattern = parsePattern(); names.push(...patternNames(pattern))
      let value = UNKNOWN; const hasInit = eat('='); if (hasInit) value = parseAssign().v; if (hasInit || kind !== 'var' || !pattern.identName || !env.has(pattern.identName)) bindPattern(pattern, value); if (!eat(',')) break; }; if (kind !== 'var' && register) registerDeclared(names); return names }
  const parseBlock = () => { const brace = i; expect('{'); const close = scanMatching(brace); const snap = snapshot()
    const frame = { env, names: new Set(), snapshot: snap }; ctx.scopes.push(frame)
    try { return parseProgram(true) } finally { ctx.scopes.pop(); syncCells(frame); restoreNames(snap, frame.names); if (close > 0 && i < close + 1) i = close + 1 } }; const captureStatement = () => { const start = i; const saved = ctx.tracks; ctx.tracks = []; const csnap = collectSnap()
    try { const result = parseStatement(); collectRollback(csnap); return { text: text.slice(start, i), result } } finally { ctx.tracks = saved } }
  const evalText = (snippet, inFunction = opts.inFunction) => makeParser(snippet, env, ctx, { inFunction, thisValue: opts.thisValue }).parseProgram(false); const parseFor = () => { expect('for'); eat('await'); expect('('); const preLoop = snapshot()
    let pattern = null, declaredKind = null, declaredNames = []; const word = peekIdent()
    if (['const', 'let', 'var'].includes(word)) { ident(); declaredKind = word; const save = i; try { pattern = parsePattern() } catch { i = save; pattern = null }
      if (!pattern || !(peekIdent() === 'of' || peekIdent() === 'in')) { i = save; declaredNames = parseDeclarators(word, false); pattern = null } }
    else if (peek() !== ';') { const save = i; try { pattern = parsePattern() } catch { i = save; pattern = null }
      if (!pattern || !(peekIdent() === 'of' || peekIdent() === 'in')) { i = save; parseComma(); pattern = null } }
    if (pattern && (peekIdent() === 'of' || peekIdent() === 'in')) { const kind = ident(); const iterable = parseAssign().v; expect(')')
      const preBody = snapshot(); const body = captureStatement(); restore(preBody)
      const lists = expand(iterable).map(one => kind === 'in' ? isPlain(materialize(one)) || Array.isArray(one) ? Object.keys(materialize(one)) : null : iterate(one)); const frame = { env, names: new Set(patternNames(pattern)), snapshot: preLoop }; ctx.scopes.push(frame); let result = node(undefined)
      try { if (lists.length === 1 && lists[0]) { for (const item of lists[0].slice(0, 200)) { bindPattern(pattern, item); const r = evalText(body.text)
            if (r.returned || r.threw) { result = r; break } if (r.broke) break } }
        else { bindPattern(pattern, lists.every(Boolean) ? multiOf(lists.flat()) : UNKNOWN)
          const tracked = withTrack(() => evalText(body.text)); const after = snapshot(); restore(preBody); mergeEnvs(preBody, after, tracked.log)
          if (tracked.result.returned) result = node(undefined) } }
      finally { ctx.scopes.pop(); if (declaredKind && declaredKind !== 'var') restoreNames(preLoop, patternNames(pattern)) }
      return result }
    expect(';'); const condStart = i; let condText = ''; const preCond = snapshot()
    if (peek() !== ';') { parseComma(); condText = text.slice(condStart, i) }; restore(preCond); expect(';'); const updateStart = i; let updateText = ''
    if (peek() !== ')') { const csnap = collectSnap(); parseComma(); collectRollback(csnap); updateText = text.slice(updateStart, i) }; restore(preCond); expect(')'); const preBody = snapshot(); const body = captureStatement(); restore(preBody)
    const frame = { env, names: new Set(declaredNames), snapshot: preLoop }; ctx.scopes.push(frame); let result = node(undefined)
    try { for (let round = 0; round < 50; round++) { const cond = condText ? truthy(evalText(condText).v) : round === 0 ? true : false
        if (cond === false) break
        if (cond === UNKNOWN) { const preRound = snapshot(); const tracked = withTrack(() => { const r = evalText(body.text); if (updateText) evalText(updateText); return r })
          const after = snapshot(); restore(preRound); mergeEnvs(preRound, after, tracked.log); break }
        const r = evalText(body.text); if (r.returned || r.threw) { result = r; break } if (r.broke) break
        if (updateText) evalText(updateText); if (!condText) break } }
    finally { ctx.scopes.pop(); if (declaredKind && declaredKind !== 'var') restoreNames(preLoop, declaredNames) }
    return result }; const parseStatementBody = () => { step(); ws(); const word = peekIdent()
    if (['const', 'let', 'var'].includes(word)) { ident(); parseDeclarators(word); eat(';'); return node(undefined) }
    if (word === 'function' || (word === 'async' && text.slice(i).trimStart().startsWith('async function'))) {
      const fn = parseFunctionValue(word === 'async'); if (fn.identName) { env.set(fn.identName, fn); registerDeclared([fn.identName]); trackAssign(fn.identName, fn) }; return node(fn) }
    if (word === 'class') { const cls = parseClass(); if (cls.identName) { env.set(cls.identName, cls); registerDeclared([cls.identName]); trackAssign(cls.identName, cls) }; return node(cls) } if (word === 'return') { ident(); const afterReturn = i; const c = peek(); const asi = /[\n\r\u2028\u2029]/.test(text.slice(afterReturn, i))
      const value = asi || c === ';' || c === '}' || c === '' ? undefined : parseComma().v; if (!asi) eat(';'); return { ...node(value), returned: Boolean(opts.inFunction) } }; if (word === 'throw') { ident(); const thrown = parseComma().v; eat(';')
      const frame = ctx.throwStack[ctx.throwStack.length - 1]; if (frame) { frame.values.push(thrown); frame.envAtThrow ??= snapshot() }
      return { ...node(undefined), threw: true } }; if (word === 'break' || word === 'continue') { ident(); if (peekIdent()) ident(); eat(';')
      return { ...node(undefined), broke: word === 'break', continued: word === 'continue' } }; if (word === 'if') { ident(); expect('('); const cond = parseComma().v; expect(')'); const snap = snapshot()
      const t = truthy(cond); const csnap = collectSnap(); const thenResult = parseStatement(); const thenEnv = snapshot(); if (t === false) collectRollback(csnap); restore(snap); let elseResult = node(undefined); const csnap2 = collectSnap(); if (eat('else')) elseResult = parseStatement(); if (t === true) collectRollback(csnap2); const elseEnv = snapshot()
      if (t === true) { restore(thenEnv); return thenResult }; if (t === false) { restore(elseEnv); return elseResult }; restore(snap); mergeEnvs(thenEnv, elseEnv); return node(undefined) }; if (word === 'while') { ident(); expect('('); const condStart = i; const preCond = snapshot(); parseComma(); const condText = text.slice(condStart, i); restore(preCond); expect(')')
      const preBody = snapshot(); const body = captureStatement(); restore(preBody)
      for (let round = 0; round < 50; round++) { const cond = truthy(evalText(condText).v); if (cond === false) break
        if (cond === UNKNOWN) { const preRound = snapshot(); const tracked = withTrack(() => evalText(body.text)); const after = snapshot(); restore(preRound); mergeEnvs(preRound, after, tracked.log); break }
        const r = evalText(body.text); if (r.returned || r.threw) return r; if (r.broke) break }
      return node(undefined) }
    if (word === 'do') { ident(); const preBody = snapshot(); const body = captureStatement(); restore(preBody); expect('while'); expect('('); const condStart = i; parseComma()
      const condText = text.slice(condStart, i); restore(preBody); expect(')'); eat(';')
      for (let round = 0; round < 50; round++) { const r = evalText(body.text); if (r.returned || r.threw) return r; if (r.broke) break; const cond = truthy(evalText(condText).v)
        if (cond === false) break
        if (cond === UNKNOWN) { const preRound = snapshot(); const tracked = withTrack(() => evalText(body.text)); const after = snapshot(); restore(preRound); mergeEnvs(preRound, after, tracked.log); break } }
      return node(undefined) }; if (word === 'for') return parseFor()
    if (word === 'switch') { ident(); expect('('); const disc = parseComma().v; expect(')'); expect('{'); const pre = snapshot()
      const frame = { env, names: new Set(), snapshot: pre }; ctx.scopes.push(frame); const segments = []
      while (!eat('}')) { let isDefault = false, caseValue = UNKNOWN
        if (eat('case')) { caseValue = parseComma().v; expect(':') } else if (eat('default')) { expect(':'); isDefault = true } else break
        const segStart = i; const csnap = collectSnap(); while (peek() !== '}' && peekIdent() !== 'case' && peekIdent() !== 'default') { const before = i; parseStatement(); if (i === before) i++ } collectRollback(csnap); restore(pre); segments.push({ text: text.slice(segStart, i), isDefault, caseValue }) }
      restore(pre); const finals = []; let anyReturn = false, allReturn = segments.length > 0
      const discValues = expand(disc); const discKnown = discValues.every(v => v !== UNKNOWN)
      let entries = segments.map((_, idx) => idx)
      if (discKnown) { const matched = segments.findIndex(seg => !seg.isDefault && discValues.some(v => v === seg.caseValue))
        const fallback = segments.findIndex(seg => seg.isDefault)
        entries = matched >= 0 ? [matched] : fallback >= 0 ? [fallback] : [] }
      if (!segments.some(seg => seg.isDefault) && (!discKnown || entries.length === 0)) { finals.push(pre); allReturn = false }
      for (const entry of entries) { restore(pre); let returned = false
        for (let k = entry; k < segments.length; k++) { const r = evalText(segments[k].text); if (r.returned) { returned = true; break } if (r.broke) break }
        if (returned) anyReturn = true; else { allReturn = false; finals.push(snapshot()) } }
      restore(pre); for (const fin of finals) mergeEnvs(snapshot(), fin); restoreNames(pre, frame.names); ctx.scopes.pop()
      return allReturn && anyReturn ? { ...node(undefined), returned: Boolean(opts.inFunction) } : node(undefined) }
    if (word === 'try') { ident(); const pre = snapshot(); const throwFrame = { values: [], envAtThrow: null }; const riskBefore = ctx.throwRisk
      ctx.throwStack.push(throwFrame); const trackedTry = withTrack(() => parseBlock()); ctx.throwStack.pop()
      const tryEnv = snapshot(); const mayThrow = throwFrame.values.length > 0 || ctx.throwRisk > riskBefore
      const parseCatch = startEnv => { restore(startEnv); let catchNames = []
        const frame = { env, names: new Set(), snapshot: startEnv }; ctx.scopes.push(frame)
        if (eat('(')) { const pattern = parsePattern(); catchNames = patternNames(pattern); for (const n of catchNames) frame.names.add(n)
          bindPattern(pattern, throwFrame.values.length ? multiOf(throwFrame.values) : UNKNOWN); expect(')') }
        const tracked = withTrack(() => parseBlock()); ctx.scopes.pop(); restoreNames(startEnv, catchNames); const catchEnv = snapshot()
        return { catchEnv, log: tracked.log } }
      if (!eat('catch')) { restore(tryEnv); if (eat('finally')) parseBlock(); return trackedTry.result }; if (!mayThrow) { const csnap = collectSnap(); parseCatch(pre); collectRollback(csnap); restore(tryEnv); if (eat('finally')) parseBlock(); return trackedTry.result }
      if (trackedTry.result.threw) { const { catchEnv } = parseCatch(throwFrame.envAtThrow ?? tryEnv); restore(catchEnv)
        if (eat('finally')) parseBlock(); return node(undefined) }
      restore(pre); mergeEnvs(pre, tryEnv, trackedTry.log); const mergedStart = snapshot()
      const { catchEnv, log } = parseCatch(mergedStart); restore(pre); mergeEnvs(tryEnv, catchEnv, log)
      if (eat('finally')) parseBlock(); return trackedTry.result.returned ? node(undefined) : trackedTry.result }
    if (word === 'with') { ident(); expect('('); const obj = materialize(parseComma().v); expect(')'); const snap = snapshot()
      const frame = { env, names: new Set(), snapshot: snap, withObj: obj }; ctx.scopes.push(frame)
      if (isPlain(obj) || Array.isArray(obj)) for (const k of Object.keys(obj)) { frame.names.add(k); env.set(k, getProp(obj, k)) }
      try { return parseStatement() } finally { ctx.scopes.pop(); syncCells(frame)
        if (isPlain(obj) || Array.isArray(obj)) for (const k of frame.names) if (env.has(k)) setRef({ obj, key: k }, env.get(k))
        restoreNames(snap, frame.names) } }; if (word === 'import' && peek() !== '(' && !text.slice(i + 6).trimStart().startsWith('(')) { ident(); const start = i; let depth = 0
      while (i < n) { const c = text[i]; if (c === "'" || c === '"') { parseString(); break }; if (c === '{') depth++; else if (c === '}') depth--; else if (c === ';' && depth === 0) break
        else if (c === '\n' && depth === 0 && text.slice(start, i).includes(' from ')) break; i++; }; for (const identName of text.slice(start, i).match(/[A-Za-z_$][\w$]*/g) ?? []) if (!['from', 'as'].includes(identName)) env.set(identName, UNKNOWN)
      eat(';'); return node(undefined) }; if (word === 'export') { ident(); if (eat('default')) { expose(parseAssign().v); eat(';'); return node(undefined) }; if (peek() === '{' || peek() === '*') {
        while (i < n && text[i] !== ';' && text[i] !== '\n') i++; eat(';'); return node(undefined) }; return parseStatement() }; if (peek() === '{') return parseBlock(); if (word) { const save = i; const label = ident()
      if (eat(':') && !text.startsWith(':', i)) { const r = parseStatement(); return r.broke ? node(undefined) : r }; i = save }; const value = parseComma(); eat(';'); return value }; const parseStatement = () => { if (++ctx.depth > 4000) { ctx.depth--; err() }
    try { return parseStatementBody() } finally { ctx.depth-- } }; const hoistScan = stopBrace => { if (opts.noHoist || !text.includes('function', i)) return; let j = i, depth = 0, prev = '' ; while (j < n) { const c = text[j] ; if (c === "'" || c === '"' || c === '`') { j++; while (j < n && text[j] !== c) { if (text[j] === '\\') j++; j++ } j++; prev = c; continue }
        if (c === '/' && text[j + 1] === '/') { while (j < n && text[j] !== '\n') j++; continue }; if (c === '/' && text[j + 1] === '*') { const e = text.indexOf('*/', j + 2); j = e < 0 ? n : e + 2; continue }; if (c === '{' || c === '(' || c === '[') { depth++; prev = c; j++; continue }
        if (c === '}' || c === ')' || c === ']') { depth--; if (stopBrace && depth < 0) return; prev = c; j++; continue }; if (depth === 0 && /[A-Za-z_$]/.test(c)) { const m = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/.exec(text.slice(j, j + 200))
          if (m && (prev === '' || prev === ';' || prev === '{' || prev === '}')) { const paren = j + m[0].length - 1; const closeParen = scanMatching(paren); if (closeParen > 0) { let k = closeParen + 1; while (k < n && /\s/.test(text[k])) k++
              if (text[k] === '{') { const closeBody = scanMatching(k); if (closeBody > 0) { try { makeParser(text.slice(j, closeBody + 1), env, ctx, { ...opts, noHoist: true }).parseProgram(false) } catch (e) { if (e.budget) throw e } } } }
            j += m[0].length; prev = '('; depth++; continue }; const word = /^[A-Za-z_$][\w$]*/.exec(text.slice(j, j + 64))[0]; j += word.length; prev = word; continue }; if (!/\s/.test(c)) prev = c; j++ } }
  const parseProgram = stopBrace => { hoistScan(stopBrace); let value = UNKNOWN; for (;;) { ws(); if (i >= n) break; if (stopBrace && text[i] === '}') { i++; break }
      if (text[i] === ';') { i++; continue }; const start = i; try { const result = parseStatement(); value = result.v; if (result.returned || result.broke || result.continued || result.threw) return { ...result, v: value }; if (i === start) i++
      } catch (e) { if (e.budget) throw e; i = start + 1 }; step() }; return { v: value } }; return { parseProgram, parseComma, parseAssign, bindParams, pos: () => i } }; export const foldRefs = text => { const out = new Set()
  for (const octal of /\\[0-7]/.test(text) ? [false, true] : [false]) { const ctx = { collect: new Set(), steps: 0, calls: 0, depth: 0, probe: 0, scopes: [], tracks: [], throwStack: [], callCount: 0, throwRisk: 0, yieldStack: [], primDepth: 0, primHookSet: false, partial: new WeakSet(), recorded: new WeakSet() }; const seen = new Set()
    const stack = [decodeRefs(text, octal)]; while (stack.length && seen.size < 500) { const current = stack.pop(); if (seen.has(current)) continue; seen.add(current); for (const token of current.split(/[\s'"`+$()\[\]{}<>,;]+/)) if (token) out.add(token); const before = new Set(ctx.collect)
      try { makeParser(current, new Map(), ctx).parseProgram(false) } catch (e) { if (!e.budget) throw e }; const decoded = [], coded = []; for (const candidate of ctx.collect) { out.add(candidate); if (before.has(candidate)) continue
        const next = decodeRefs(candidate, octal); if (next !== candidate && !seen.has(next)) decoded.push(next); else if (candidate.length < 4000 && /[=()]/.test(candidate) && !seen.has(candidate)) coded.push(candidate) }
      stack.push(...coded, ...decoded) }; for (const candidate of ctx.collect) out.add(candidate) }; return [...out] }
