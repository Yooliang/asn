import path from 'node:path'

const REGEX_NEXT = /(^|[(,=:[!&|?{};+*%<>~]|\b(return|typeof|case|in|of))$/
const NOT_FN = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'await', 'typeof', 'of', 'in'])
const OPEN = '([{', CLOSE = ')]}'

function tokenEnd(src, i, done) {
  if (src.startsWith('//', i)) { const e = src.indexOf('\n', i); return e < 0 ? src.length : e }
  if (src.startsWith('/*', i)) return src.indexOf('*/', i) + 2
  const c = src[i]
  if (c === '/' && REGEX_NEXT.test(done.slice(-40).trimEnd())) {
    let j = i + 1
    for (let inSet = false; src[j] !== '/' || inSet; j++) {
      if (j >= src.length || src[j] === '\n') return i
      if (src[j] === '\\') j++
      else if (src[j] === '[') inSet = true
      else if (src[j] === ']') inSet = false
    }
    return j + 1
  }
  if (c !== '"' && c !== "'" && c !== '`') return i
  let j = i + 1
  while (j < src.length && src[j] !== c) {
    if (c === '`' && src.startsWith('${', j)) {
      let inner = '{'
      for (j += 2; inner !== '' && j < src.length;) {
        const e = tokenEnd(src, j, inner)
        if (e !== j) { inner += '_'; j = e; continue }
        if (src[j] === '{') inner += '{'
        else if (src[j] === '}') inner = inner.slice(0, inner.lastIndexOf('{'))
        else inner += src[j]
        j++
      }
    } else j += src[j] === '\\' ? 2 : 1
  }
  return j + 1
}

function mask(src) {
  let out = ''
  for (let i = 0; i < src.length;) {
    const e = tokenEnd(src, i, out)
    if (e === i) { out += src[i++]; continue }
    const text = src.slice(i, e)
    if (/^\/[/*]/.test(text)) out += text.replace(/[^\n]/g, ' ')
    else if (text[0] === '/') out += '_'.repeat(text.length)
    else out += text[0] + text.slice(1, -1).replace(/\W/g, '_') + text[0]
    i = e
  }
  return out
}

function brackets(name, code) {
  const pair = new Int32Array(code.length).fill(-1), parent = new Int32Array(code.length), open = []
  for (let i = 0; i < code.length; i++) {
    parent[i] = open.at(-1) ?? -1
    if (OPEN.includes(code[i])) open.push(i)
    const kind = CLOSE.indexOf(code[i])
    if (kind < 0) continue
    const from = open.pop()
    if (from === undefined || code[from] !== OPEN[kind]) throw new Error(`${name}:${code.slice(0, i).split('\n').length} 括號對不起來，讀不下去`)
    pair[from] = i
    pair[i] = from
    parent[i] = open.at(-1) ?? -1
  }
  if (open.length) throw new Error(`${name} 括號沒有收完，讀不下去`)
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
  const add = (open, params, name, at) => {
    const arrow = code.startsWith('=>', at), from = skip(arrow ? at + 2 : at), block = code[from] === '{'
    if (!arrow && !block) return
    out.push({ open, name: name?.[1], nameAt: name ? name.at : -1, params, block, body: block ? [from + 1, pair[from]] : trim(f, from, statementEnd(f, from, ';,')) })
  }
  for (const { index: i } of code.matchAll(/\(/g)) {
    let at = skip(pair[i] + 1)
    if (code[at] === ':') at = typeEnd(f, at + 1)
    if (at < 0) continue
    const arrow = code.startsWith('=>', at), head = code.slice(Math.max(0, i - 200), i)
    if (!arrow && (code[at] !== '{' || NOT_FN.has(head.match(/([\w$]*)\s*$/)[1]) || !/[\w$>]\s*$/.test(head))) continue
    const name = head.match(arrow ? /\bconst\s+([\w$]+)\s*(?::[^=]*)?=\s*(?:async\s*)?(?:<[^()]*>)?\s*$/ : /\bfunction\s*\*?\s*([\w$]+)\s*(?:<[^()]*>)?\s*$/)
    if (name) name.at = i - head.length + name.index + name[0].indexOf(name[1], name[0].match(/^\w+/)[0].length)
    const params = pieces(f, i + 1, pair[i], [','], true).filter(([a, b]) => b > a).map(([a, b]) => {
      const text = code.slice(a, b), given = text.search(/=(?!>)/)
      return { text, name: text.match(/^[\w$]+/)?.[0], fallback: given < 0 ? null : trim(f, a + given + 1, b) }
    })
    add(i, params, name, at)
  }
  for (const m of code.matchAll(/([\w$]+)\s*=>/g)) {
    const at = m.index + m[0].length - 2
    if (!out.some(fn => fn.body[0] > at && fn.open < at && pair[fn.open] < at && fn.body[0] === skip(at + 2) + (fn.block ? 1 : 0))) add(m.index, [{ text: m[1], name: m[1], fallback: null }], undefined, at)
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
  for (const [name, src] of sources) {
    const code = mask(src), f = { name, src, code, ...brackets(name, code) }
    f.functions = functionsOf(f)
    f.declarations = declarationsOf(f)
    f.links = [...code.matchAll(/\b(import|export)\s+(type\s+)?([^;"'()=]*?)\s*from\s*(["'][^"']*["'])/g)].map(m => {
      const end = m.index + m[0].length
      return {
        kind: m[1], span: [m.index, end], from: path.posix.join(path.posix.dirname(name), src.slice(end - m[4].length + 1, end - 1)),
        names: (m[3].match(/\{([^}]*)\}/)?.[1] ?? '').split(',').map(x => x.trim().replace(/^type\s+/, '').split(/\s+as\s+/)).map(([is, as]) => [is, as ?? is]),
        whole: m[3].includes('*'),
      }
    })
    files.set(name, f)
  }
  return files
}

const within = (at, [a, b]) => at >= a && at < b
const enclosing = (f, at) => f.functions.filter(fn => within(at, fn.body))
export const innermost = (f, at) => enclosing(f, at).sort((a, b) => b.open - a.open)[0]

function declared(f, d, name) {
  const { code, pair } = f, word = new RegExp(`(?<![\\w$])${name.replaceAll('$', '\\$')}(?![\\w$])`)
  const found = { at: d.at, fixed: d.fixed, scope: d.scope, init: null, rest: null, clear: !d.loop }
  if ('{['.includes(code[d.from])) {
    const end = pair[d.from]
    if (!word.test(code.slice(d.from, end))) return null
    const parts = pieces(f, d.from + 1, end, [',']).map(([a, b]) => code.slice(a, b))
    const names = parts.map(p => p.match(/^(?:\.\.\.)?([\w$]+)(?:\s*:\s*([\w$]+))?/)).map(m => m && (m[2] ?? m[1]))
    if (names.every(n => n && n !== name)) return null
    const eq = code.slice(end + 1).match(/^\s*=/)
    if (!eq || parts.at(-1) !== `...${name}` || code[d.from] !== '{') return { ...found, clear: false }
    const from = end + 1 + eq[0].length
    return { ...found, init: trim(f, from, statementEnd(f, from, ';,')), rest: names.slice(0, -1).map((_, i) => parts[i].match(/^[\w$]+/)?.[0]) }
  }
  const all = pieces(f, d.from, statementEnd(f, d.from), [','], true)
  const mine = all.findIndex(([a, b]) => code.slice(a, b).match(/^[\w$]+/)?.[0] === name)
  if (mine < 0) return null
  if (mine > 0) return { ...found, clear: false }
  const [a, b] = all[0], eq = pieces(f, a, b, ['=>', '==', '='], true)
  if (eq.length === 1) return found
  const from = eq[1][0]
  return code[from - 1] === '>' ? { ...found, clear: false } : { ...found, init: trim(f, from, statementEnd(f, from, ';,')) }
}

export function lookup(f, name, at) {
  const found = f.declarations.filter(d => d.at < at && within(at, d.scope)).map(d => declared(f, d, name)).filter(Boolean)
  for (const fn of enclosing(f, at)) {
    const i = fn.params.findIndex(p => p.name === name)
    if (i >= 0) found.push({ at: fn.open, fixed: false, scope: fn.body, fn, i, clear: true })
    else if (fn.params.some(p => !p.name && new RegExp(`(?<![\\w$])${name.replaceAll('$', '\\$')}(?![\\w$])`).test(p.text))) found.push({ at: fn.open, scope: fn.body, clear: false })
  }
  return found.sort((a, b) => b.at - a.at)[0] ?? null
}

export function functionNamed(files, f, name, at) {
  const here = f.functions.filter(fn => fn.name === name)
  const hidden = lookup(f, name, at)
  if (here.length || hidden) return here.length === 1 && (!hidden || f.declarations.some(d => d.at === hidden.at && d.from === here[0].nameAt)) ? { f, fn: here[0] } : null
  for (const l of f.links) {
    const is = l.kind === 'import' && l.names.find(n => n[1] === name)?.[0]
    const there = is && files.get(l.from)?.functions.filter(fn => fn.name === is)
    if (there) return there.length === 1 ? { f: files.get(l.from), fn: there[0] } : null
  }
  return null
}

export function callers(files, f, fn) {
  if (!fn.name) return null
  const out = []
  const see = (g, name) => {
    for (const { index: i } of g.code.matchAll(new RegExp(`(?<![\\w$.])${name.replaceAll('$', '\\$')}(?![\\w$])`, 'g'))) {
      if ((g === f && i === fn.nameAt) || g.links.some(l => l.kind === 'import' && within(i, l.span))) continue
      const open = i + name.length + g.code.slice(i + name.length).match(/^\s*/)[0].length
      if (g.code[open] !== '(' || g.functions.some(x => x.open === open)) return false
      out.push({ f: g, open })
    }
    return true
  }
  if (!see(f, fn.name)) return null
  for (const g of files.values()) {
    for (const l of g.links.filter(x => x.from === f.name)) {
      if (l.whole) return null
      for (const [is, as] of l.names) if (is === fn.name && (l.kind === 'export' || !see(g, as))) return null
    }
  }
  return out
}
