import path from 'node:path'
import { stripSlashComments } from '../../app/test/helpers/name-key-strip.mjs'

const NOT_FN = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'await', 'typeof', 'of', 'in'])
const OPEN = '([{', CLOSE = ')]}'

const mask = src => stripSlashComments(src, { maskLiterals: true })
  .replace(/(["'])(_+)\1/g, (all, q, body, i) => (/^[\w$]+$/.test(src.slice(i + 1, i + 1 + body.length)) ? src.slice(i, i + all.length) : all))

function brackets(file, code) {
  const pair = new Int32Array(code.length).fill(-1), parent = new Int32Array(code.length), open = []
  for (let i = 0; i < code.length; i++) {
    parent[i] = open.at(-1) ?? -1
    if (OPEN.includes(code[i])) open.push(i)
    const kind = CLOSE.indexOf(code[i])
    if (kind < 0) continue
    const from = open.pop()
    if (from === undefined || code[from] !== OPEN[kind]) throw new Error(`${file}:${code.slice(0, i).split('\n').length} 括號對不起來，讀不下去`)
    pair[from] = i
    pair[i] = from
    parent[i] = open.at(-1) ?? -1
  }
  if (open.length) throw new Error(`${file} 括號沒有收完，讀不下去`)
  return { pair, parent }
}

export function trim({ code }, a, b) {
  while (a < b && /\s/.test(code[a])) a++
  while (b > a && /\s/.test(code[b - 1])) b--
  return [a, b]
}

export function pieces(f, a, b, marks, types = false) {
  const out = []
  let from = a, angle = 0
  for (let i = a; i < b; i++) {
    if (OPEN.includes(f.code[i])) { i = f.pair[i]; continue }
    if (types && f.code[i] === '<') angle++
    if (types && f.code[i] === '>' && f.code[i - 1] !== '=') angle--
    const mark = !angle && marks.find(m => f.code.startsWith(m, i))
    if (mark) { out.push(trim(f, from, i)); from = i + mark.length; i = from - 1 }
  }
  return [...out, trim(f, from, b)]
}

export function statementEnd({ code, pair }, a, stop = ';') {
  let i = a
  for (; i < code.length; i++) {
    if (OPEN.includes(code[i])) { i = pair[i]; continue }
    if (CLOSE.includes(code[i]) || stop.includes(code[i])) break
    if (code[i] === '\n' && !/[=?:&|+,(<>]$/.test(code.slice(a, i).trimEnd()) && !/^\s*[?:&|.+]/.test(code.slice(i, i + 200)) && code.slice(a, i).trim()) break
  }
  return i
}

function typeEnd({ code, pair }, a) {
  let angle = 0, last = ''
  for (let i = a; i < code.length; i++) {
    const c = code[i]
    if (/\s/.test(c)) continue
    if (!angle && (code.startsWith('=>', i) || (c === '{' && /[\w>}\]]/.test(last)))) return i
    if (OPEN.includes(c)) { i = pair[i]; last = code[i]; continue }
    if (!angle && ';,=)]}'.includes(c)) return -1
    if (c === '<') angle++
    if (c === '>' && code[i - 1] !== '=') angle--
    last = c
  }
  return -1
}

function functionsOf(f) {
  const { code, pair } = f, out = []
  const skip = i => i + code.slice(i).match(/^\s*/)[0].length
  const add = (open, params, id, at) => {
    const arrow = code.startsWith('=>', at), from = skip(arrow ? at + 2 : at), block = code[from] === '{'
    if (!arrow && !block) return
    out.push({ open, id: id?.[1], idAt: id ? id.at : -1, params, block, body: block ? [from + 1, pair[from]] : trim(f, from, statementEnd(f, from, ';,')) })
  }
  for (const { index: i } of code.matchAll(/\(/g)) {
    let at = skip(pair[i] + 1)
    if (code[at] === ':') at = typeEnd(f, at + 1)
    if (at < 0) continue
    const arrow = code.startsWith('=>', at), head = code.slice(Math.max(0, i - 200), i)
    if (!arrow && (code[at] !== '{' || NOT_FN.has(head.match(/([\w$]*)\s*$/)[1]) || !/[\w$>]\s*$/.test(head))) continue
    const id = head.match(arrow ? /\bconst\s+([\w$]+)\s*(?::[^=]*)?=\s*(?:async\s*)?(?:<[^()]*>)?\s*$/ : /\bfunction\s*\*?\s*([\w$]+)\s*(?:<[^()]*>)?\s*$/)
    if (id) id.at = i - head.length + id.index + id[0].indexOf(id[1], id[0].match(/^\w+/)[0].length)
    const params = pieces(f, i + 1, pair[i], [','], true).filter(([a, b]) => b > a).map(([a, b]) => {
      const text = code.slice(a, b), given = text.search(/=(?!>)/)
      return { text, id: text.match(/^[\w$]+/)?.[0], fallback: given < 0 ? null : trim(f, a + given + 1, b) }
    })
    add(i, params, id, at)
  }
  for (const m of code.matchAll(/([\w$]+)\s*=>/g)) {
    const at = m.index + m[0].length - 2
    if (!out.some(fn => fn.body[0] > at && fn.open < at && pair[fn.open] < at && fn.body[0] === skip(at + 2) + (fn.block ? 1 : 0))) add(m.index, [{ text: m[1], id: m[1], fallback: null }], undefined, at)
  }
  return out
}

function declarationsOf(f) {
  return [...f.code.matchAll(/\b(const|let|var)\s+/g)].map(m => {
    let scope = f.parent[m.index]
    const loop = f.code[scope] === '('
    while (scope >= 0 && f.code[scope] !== '{') scope = f.parent[scope]
    return { at: m.index, from: m.index + m[0].length, fixed: m[1] === 'const', loop, scope: scope < 0 ? [0, f.code.length] : [scope, f.pair[scope]] }
  })
}

export function scan(sources) {
  const files = new Map()
  for (const [file, src] of sources) {
    const code = mask(src), f = { file, src, code, ...brackets(file, code) }
    f.functions = functionsOf(f)
    f.declarations = declarationsOf(f)
    f.links = [...code.matchAll(/\b(import|export)\s+(type\s+)?([^;"'()=]*?)\s*from\s*(["'][^"']*["'])/g)].map(m => {
      const end = m.index + m[0].length
      return {
        kind: m[1], span: [m.index, end], from: path.posix.join(path.posix.dirname(file), src.slice(end - m[4].length + 1, end - 1)),
        names: (m[3].match(/\{([^}]*)\}/)?.[1] ?? '').split(',').map(x => x.trim().replace(/^type\s+/, '').split(/\s+as\s+/)).map(([is, as]) => [is, as ?? is]),
        whole: m[3].includes('*'),
      }
    })
    files.set(file, f)
  }
  return files
}

const within = (at, [a, b]) => at >= a && at < b
const enclosing = (f, at) => f.functions.filter(fn => within(at, fn.body))
export const innermost = (f, at) => enclosing(f, at).sort((a, b) => b.open - a.open)[0]

function declared(f, d, id) {
  const { code, pair } = f, word = new RegExp(`(?<![\\w$])${id.replaceAll('$', '\\$')}(?![\\w$])`)
  const found = { at: d.at, fixed: d.fixed, scope: d.scope, init: null, rest: null, clear: !d.loop }
  if ('{['.includes(code[d.from])) {
    const end = pair[d.from]
    if (!word.test(code.slice(d.from, end))) return null
    const parts = pieces(f, d.from + 1, end, [',']).map(([a, b]) => code.slice(a, b))
    const names = parts.map(p => p.match(/^(?:\.\.\.)?([\w$]+)(?:\s*:\s*([\w$]+))?/)).map(m => m && (m[2] ?? m[1]))
    if (names.every(n => n && n !== id)) return null
    const eq = code.slice(end + 1).match(/^\s*=/)
    if (!eq || parts.at(-1) !== `...${id}` || code[d.from] !== '{') return { ...found, clear: false }
    const from = end + 1 + eq[0].length
    return { ...found, init: trim(f, from, statementEnd(f, from, ';,')), rest: names.slice(0, -1).map((_, i) => parts[i].match(/^[\w$]+/)?.[0]) }
  }
  const all = pieces(f, d.from, statementEnd(f, d.from), [','], true)
  const mine = all.findIndex(([a, b]) => code.slice(a, b).match(/^[\w$]+/)?.[0] === id)
  if (mine < 0) return null
  if (mine > 0) return { ...found, clear: false }
  const [a, b] = all[0], eq = pieces(f, a, b, ['=>', '==', '='], true)
  if (eq.length === 1) return found
  const from = eq[1][0]
  return code[from - 1] === '>' ? { ...found, clear: false } : { ...found, init: trim(f, from, statementEnd(f, from, ';,')) }
}

export function lookup(f, id, at) {
  const found = f.declarations.filter(d => d.at < at && within(at, d.scope)).map(d => declared(f, d, id)).filter(Boolean)
  for (const fn of enclosing(f, at)) {
    const i = fn.params.findIndex(p => p.id === id)
    if (i >= 0) found.push({ at: fn.open, fixed: false, scope: fn.body, fn, i, clear: true })
    else if (fn.params.some(p => !p.id && new RegExp(`(?<![\\w$])${id.replaceAll('$', '\\$')}(?![\\w$])`).test(p.text))) found.push({ at: fn.open, scope: fn.body, clear: false })
  }
  return found.sort((a, b) => b.at - a.at)[0] ?? null
}

export function functionOf(files, f, id, at) {
  const here = f.functions.filter(fn => fn.id === id)
  const hidden = lookup(f, id, at)
  if (here.length || hidden) return here.length === 1 && (!hidden || f.declarations.some(d => d.at === hidden.at && d.from === here[0].idAt)) ? { f, fn: here[0] } : null
  for (const l of f.links) {
    const is = l.kind === 'import' && l.names.find(n => n[1] === id)?.[0]
    const there = is && files.get(l.from)?.functions.filter(fn => fn.id === is)
    if (there) return there.length === 1 ? { f: files.get(l.from), fn: there[0] } : null
  }
  return null
}

export function callers(files, f, fn) {
  if (!fn.id) return null
  const out = []
  const see = (g, id) => {
    for (const { index: i } of g.code.matchAll(new RegExp(`(?<![\\w$.])${id.replaceAll('$', '\\$')}(?![\\w$])`, 'g'))) {
      if ((g === f && i === fn.idAt) || g.links.some(l => l.kind === 'import' && within(i, l.span))) continue
      const open = i + id.length + g.code.slice(i + id.length).match(/^\s*/)[0].length
      if (g.code[open] !== '(' || g.functions.some(x => x.open === open)) return false
      out.push({ f: g, open })
    }
    return true
  }
  if (!see(f, fn.id)) return null
  for (const g of files.values()) {
    for (const l of g.links.filter(x => x.from === f.file)) {
      if (l.whole) return null
      for (const [is, as] of l.names) if (is === fn.id && (l.kind === 'export' || !see(g, as))) return null
    }
  }
  return out
}
