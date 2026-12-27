import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { callers, functionNamed, innermost, lookup, pieces, scan, statementEnd, trim } from './ts-scan.mjs'

const ROOT = fileURLToPath(new URL('../functions/', import.meta.url))
const NAME = /^[A-Za-z_$][\w$]*$/
const NOT_RPC = /^(console\.\w+|failWith|settle|written)$/
const SAME_KEYS = ['storableArgs']

export const functionSources = (root = ROOT) => fs.readdirSync(root, { recursive: true })
  .map(f => String(f).replaceAll('\\', '/'))
  .filter(f => f.endsWith('.ts') && !f.endsWith('_test.ts') && !f.endsWith('_testkit.ts'))
  .sort()
  .map(f => [f, fs.readFileSync(path.join(root, f), 'utf8')])

const unique = all => [...new Set(all.map(s => [...new Set(s)].sort().join()))].map(s => (s ? s.split(',') : []))
const union = all => (all.length && all.every(Boolean) ? unique(all.flat()) : null)

function ternary(f, a, b) {
  const marks = []
  for (let i = a; i < b; i++) {
    if (f.pair[i] > i) { i = f.pair[i]; continue }
    if (f.code[i] === '?' && !'.?'.includes(f.code[i + 1]) && f.code[i - 1] !== '?') marks.push(i)
    if (f.code[i] === ':' && marks.length === 1) return { test: trim(f, a, marks[0]), yes: trim(f, marks[0] + 1, i), no: trim(f, i + 1, b) }
    if (f.code[i] === ':') marks.pop()
  }
  return null
}

export function rpcCalls(sources = functionSources()) {
  const files = scan(sources), busy = new Set(), direct = []

  const assigned = (f, name, d) => [...f.code.slice(...d.scope).matchAll(new RegExp(`(?<![\\w$.])${name.replaceAll('$', '\\$')}\\s*=(?![=>])`, 'g'))]
    .map(m => m.index + m[0].length + d.scope[0]).filter(i => d.fn || i > d.at)

  function branches(f, t, env) {
    const name = f.code.slice(...t.test), d = NAME.test(name) && lookup(f, name, t.test[0])
    const steady = d && (d.fixed || !assigned(f, name, d).length)
    const knew = steady && env.when?.find(w => w.f === f && w.at === d.at && w.name === name)
    const now = is => (steady ? { ...env, when: [...env.when ?? [], { f, at: d.at, name, is }] } : env)
    return knew ? [[knew.is ? t.yes : t.no, env]] : [[t.yes, now(true)], [t.no, now(false)]]
  }

  function table(f, a, b, env) {
    const m = f.code.slice(a, b).match(/^([\w$]+)\[([\w$]+)\]$/)
    const d = m && lookup(f, m[1], a), key = m && lookup(f, m[2], a)
    if (!d?.fixed || !d.init || f.code[d.init[0]] !== '{' || f.pair[d.init[0]] !== d.init[1] - 1 || !key) return null
    const rows = pieces(f, d.init[0] + 1, d.init[1] - 1, [',']).filter(([x, y]) => y > x).map(([x, y]) => f.code.slice(x, y).match(/^["']?([\w$]+)["']?\s*:\s*["']([\w$]+)["']$/))
    if (!rows.every(Boolean)) return null
    const is = env.key && env.key.f === f && env.key.at === key.at && env.key.name === m[2] ? env.key.is : null
    return rows.filter(r => is === null || r[1] === is).map(r => ({ value: r[2], env: { ...env, key: { f, at: key.at, name: m[2], is: r[1], fn: key.fn } } }))
  }

  function values(f, a, b, env) {
    const e = f.code.slice(a, b), text = e.match(/^["']([\w$]+)["']$/)
    if (text) return [{ value: text[1], env }]
    if (NAME.test(e)) {
      const d = lookup(f, e, a)
      if (d) return d.fixed && d.clear && d.init && !d.rest ? values(f, ...d.init, env) : null
      for (const l of f.links) {
        const is = l.kind === 'import' && l.names.find(n => n[1] === e)?.[0], g = is && files.get(l.from)
        const there = g && lookup(g, is, g.code.length - 1)
        if (there) return there.fixed && there.init ? values(g, ...there.init, env) : null
      }
      return null
    }
    const t = ternary(f, a, b)
    if (!t) return table(f, a, b, env)
    const each = branches(f, t, env).map(([range, now]) => values(f, ...range, now))
    return each.every(Boolean) ? each.flat() : null
  }

  function narrowed(f, name, at, d, all) {
    for (let p = f.parent[at]; p > d.at; p = f.parent[p]) {
      const close = f.code[p] === '{' ? f.code.slice(0, p).trimEnd().length - 1 : -1
      if (f.code[close] !== ')' || !/\bif\s*$/.test(f.code.slice(0, f.pair[close]))) continue
      for (const [a, b] of pieces(f, f.pair[close] + 1, close, ['&&'])) {
        const m = f.code.slice(a, b).match(/^(?:["']([\w$]+)["'] in ([\w$]+)|([\w$]+)\.([\w$]+) === true)$/)
        if (m && (m[2] ?? m[3]) === name) all = all.filter(s => s.includes(m[1] ?? m[4]))
      }
    }
    return all.length ? all : null
  }

  function returned(f, fn, env) {
    const key = `${f.name}:${fn.open}`
    if (busy.has(key)) return null
    busy.add(key)
    const spots = !fn.block ? [fn.body] : [...f.code.slice(...fn.body).matchAll(/(?<![\w$.])return(?![\w$])/g)].map(m => m.index + fn.body[0])
      .filter(i => innermost(f, i) === fn).map(i => trim(f, i + 6, statementEnd(f, i + 6)))
    const all = union(spots.map(([a, b]) => (a === b ? [[]] : forms(f, a, b, env))))
    busy.delete(key)
    return all
  }

  function given(f, d, env) {
    const { fn, i } = d, k = env.key
    if (k?.f === f && k.fn === fn && k.name !== fn.params[i].name) return union(direct.filter(c => c.fn === k.is).map(c => c.args))
    const from = callers(files, f, fn), key = `${f.name}:${fn.open}:${i}`
    if (!from || busy.has(key)) return null
    busy.add(key)
    const all = union(from.map(c => {
      const args = pieces(c.f, c.open + 1, c.f.pair[c.open], [',']).filter(([a, b]) => b > a)
      if (args.slice(0, i + 1).some(([a]) => c.f.code.startsWith('...', a))) return null
      if (args[i]) return forms(c.f, ...args[i], {})
      return fn.params[i].fallback ? forms(f, ...fn.params[i].fallback, {}) : null
    }))
    busy.delete(key)
    return all
  }

  function valueOf(f, name, at, env) {
    const d = lookup(f, name, at)
    if (!d?.clear) return null
    const code = f.code.slice(...d.scope), plain = name.replaceAll('$', '\\$'), word = `(?<![\\w$.])${plain}`
    if (new RegExp(`${word}\\s*\\[|\\bdelete\\s+${plain}\\s*\\[`).test(code)) return null
    const sets = assigned(f, name, d).map(i => forms(f, ...trim(f, i, statementEnd(f, i, ';,')), env))
    const first = d.fn ? [given(f, d, env)] : d.init ? [forms(f, ...d.init, env)] : []
    let all = union([...first, ...sets])
    if (all && d.rest) all = unique(all.map(s => s.filter(k => !d.rest.includes(k))))
    for (const m of code.matchAll(new RegExp(`${word}\\.([\\w$]+)\\s*(?:\\?\\?|\\|\\||&&)?=(?![=>])`, 'g'))) all = all && unique(all.flatMap(s => [s, [...s, m[1]]]))
    for (const m of code.matchAll(new RegExp(`\\bObject\\.assign\\((?=\\s*${plain}\\s*,)`, 'g'))) {
      const open = d.scope[0] + m.index + m[0].length - 1
      for (const range of pieces(f, open + 1, f.pair[open], [',']).slice(1)) {
        const more = forms(f, ...range, env)
        all = all && more && unique(all.flatMap(s => [s, ...more.map(x => [...s, ...x])]))
      }
    }
    for (const m of code.matchAll(new RegExp(`\\bdelete\\s+${plain}\\.([\\w$]+)`, 'g'))) all = all && unique(all.flatMap(s => [s, s.filter(k => k !== m[1])]))
    return all && narrowed(f, name, at, d, all)
  }

  function keysOf(f, a, b, env) {
    let all = [[]]
    for (const [x, y] of pieces(f, a, b, [',']).filter(([p, q]) => q > p)) {
      const e = f.code.slice(x, y), key = e.match(/^["']?([A-Za-z_$][\w$]*)["']?\s*(?:[:(]|$)/)
      const computed = f.code[x] === '[' && /^\s*:/.test(f.code.slice(f.pair[x] + 1)) ? table(f, ...trim(f, x + 1, f.pair[x]), env) : null
      const more = e.startsWith('...') ? forms(f, ...trim(f, x + 3, y), env) : key ? [[key[1]]] : computed?.length === 1 ? [[computed[0].value]] : null
      if (!more) return null
      all = all.flatMap(s => more.map(m => [...s, ...m]))
    }
    return unique(all)
  }

  function forms(f, a, b, env) {
    while (f.code[a] === '(' && f.pair[a] === b - 1) [a, b] = trim(f, a + 1, b - 1)
    const e = f.code.slice(a, b)
    if (e.startsWith('await ')) return forms(f, ...trim(f, a + 6, b), env)
    const lambda = f.functions.find(fn => fn.open === a && fn.body[1] + (fn.block ? 1 : 0) === b)
    if (lambda) return returned(f, lambda, env)
    if (/^(null|undefined|false)$/.test(e)) return [[]]
    const t = ternary(f, a, b)
    if (t) return union(branches(f, t, env).map(([range, now]) => forms(f, ...range, now)))
    const or = pieces(f, a, b, ['||', '??'])
    if (or.length > 1) return union(or.map(r => forms(f, ...r, env)))
    const and = pieces(f, a, b, ['&&'])
    if (and.length > 1) return union([[[]], forms(f, ...and.at(-1), env)])
    const cast = pieces(f, a, b, [' as ', ' satisfies '])
    if (cast.length > 1) return forms(f, ...cast[0], env)
    if (f.code[a] === '{' && f.pair[a] === b - 1) return keysOf(f, a + 1, b - 1, env)
    if (NAME.test(e)) return valueOf(f, e, a, env)
    const call = e.match(/^([\w$]+)\s*\(/)
    if (!call || f.pair[a + call[0].length - 1] !== b - 1) return null
    const to = functionNamed(files, f, call[1], a)
    return to && returned(to.f, to.fn, {})
  }

  const found = [], later = [], passing = []
  for (const f of files.values()) {
    for (const { index: open } of f.code.matchAll(/\(/g)) {
      const callee = f.code.slice(Math.max(0, open - 200), open).match(/([\w$.]+|\))\s*$/)?.[1]
      if (!callee || NOT_RPC.test(callee) || f.functions.some(fn => fn.open === open)) continue
      const args = pieces(f, open + 1, f.pair[open], [',']).filter(([a, b]) => b > a)
      const lead = args.findIndex(([a, b]) => !/^[\w$.]+$/.test(f.code.slice(a, b)))
      const at = `${f.name}:${f.src.slice(0, open).split('\n').length}`
      let hit = null
      for (let i = 0; i < args.length && (lead < 0 || i <= lead) && !hit; i++) {
        const names = values(f, ...args[i], {})?.filter(n => n.value.startsWith('asn_'))
        if (names?.length) hit = { f, at, names, args: args[i + 1] }
      }
      if (hit) found.push({ ...hit, callee })
      else passing.push({ f, at, callee, args })
    }
  }
  const read = (h, n) => ({ fn: n.value, at: h.at, args: h.args ? forms(h.f, ...h.args, n.env) : [[]] })
  for (const h of found) for (const n of h.names) if (n.env.key?.fn) later.push([h, n]); else direct.push(read(h, n))
  const out = [...direct, ...later.map(([h, n]) => read(h, n))]

  const wrappers = new Set(found.map(h => h.callee).filter(c => NAME.test(c))), isRpc = callee => /(^|\.)rpc(\.call)?$/.test(callee)
  for (const { f, at, callee, args } of passing.filter(p => isRpc(p.callee) || wrappers.has(p.callee))) {
    const texts = args.map(([a, b]) => f.code.slice(a, b))
    const owners = args.map(([a], i) => (NAME.test(texts[i]) && lookup(f, texts[i], a)?.fn) || null)
    const which = owners.findIndex((fn, i) => fn && /^[\w$]+(\s*:\s*string)?$/.test(fn.params.find(p => p.name === texts[i]).text))
    const next = texts[which + 1]?.match(/^([\w$]+)(?:\(([\w$]*)\))?$/), fn = owners[which]
    const kept = next && fn?.params.some(p => p.name === (SAME_KEYS.includes(next[1]) ? next[2] : next[1]))
    if (fn ? !kept : isRpc(callee)) out.push({ fn: '（讀不出是哪一支）', at, args: null })
  }
  return out
}
