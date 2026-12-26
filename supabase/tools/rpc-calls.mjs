import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../functions/', import.meta.url))
const NAME = /^[A-Za-z_$][\w$]*$/

export const functionSources = (root = ROOT) => fs.readdirSync(root, { recursive: true })
  .map(f => String(f).replaceAll('\\', '/'))
  .filter(f => f.endsWith('.ts') && !f.endsWith('_test.ts') && !f.endsWith('_testkit.ts'))
  .sort()
  .map(f => [f, fs.readFileSync(path.join(root, f), 'utf8')])

function jump(src, i) {
  if (src.startsWith('//', i)) { const e = src.indexOf('\n', i); return e < 0 ? src.length : e }
  if (src.startsWith('/*', i)) return src.indexOf('*/', i) + 2
  if (!'"\'`'.includes(src[i])) return i
  let j = i + 1
  while (j < src.length && src[j] !== src[i]) j += src[j] === '\\' ? 2 : 1
  return j + 1
}

function split(src, from, at, stop) {
  const parts = []
  let depth = 0, text = '', i = from
  for (; i < src.length; i++) {
    const next = jump(src, i)
    if (next !== i) { if (src[i] !== '/') text += src.slice(i, next); i = next - 1; continue }
    const c = src[i]
    if (depth === 0 && stop.includes(c)) break
    if ('([{'.includes(c)) depth++
    if (')]}'.includes(c)) depth--
    const mark = depth === 0 && at.find(a => src.startsWith(a, i))
    if (mark) { parts.push(text.trim()); text = ''; i += mark.length - 1 } else text += c
  }
  return { parts: [...parts, text.trim()], end: i }
}

const one = (src, from, stop) => split(src, from, [], stop).parts[0]

function stillOpen(before, from) {
  let depth = 0
  for (let i = from; i < before.length; i++) {
    const next = jump(before, i)
    if (next !== i) { i = next - 1; continue }
    if (before[i] === '{') depth++
    if (before[i] === '}' && --depth < 0) return false
  }
  return true
}

function forms(expr, before) {
  let e = expr.trim()
  while (e.startsWith('(') && split(e, 1, [], ')').end === e.length - 1) e = e.slice(1, -1).trim()
  if (NAME.test(e)) {
    const found = [...before.matchAll(new RegExp(`\\bconst ${e.replaceAll('$', '\\$')}(?:: [^=]+)? = `, 'g'))].filter(m => stillOpen(before, m.index)).at(-1)
    return found ? forms(one(before, found.index + found[0].length, ';\n'), before.slice(0, found.index)) : null
  }
  const [test, ...rest] = split(e, 0, [' ? '], '').parts
  if (rest.length) {
    const [yes, no] = split(e.slice(e.indexOf(rest[0], test.length)), 0, [' : '], '').parts.reduce(([a, b], p, i) => (i ? [a, b ? `${b} : ${p}` : p] : [p, b]), ['', ''])
    const a = forms(yes, before), b = forms(no, before)
    return a && b && [...a, ...b]
  }
  const and = split(e, 0, [' && '], '').parts
  if (and.length > 1) { const a = forms(and.at(-1), before); return a && [[], ...a] }
  if (!e.startsWith('{')) return null
  return keysOf(split(e, 1, [','], '}').parts.filter(Boolean), before)
}

function keysOf(entries, before) {
  let all = [[]]
  for (const x of entries) {
    const more = x.startsWith('...') ? forms(x.slice(3), before) : [x.match(/^["']?([A-Za-z_$][\w$]*)["']?\s*(?::|$)/)?.slice(1)]
    if (!more || more.includes(undefined)) return null
    all = all.flatMap(s => more.map(m => [...s, ...m]))
  }
  return [...new Set(all.map(s => [...new Set(s)].sort().join()))].map(s => (s ? s.split(',') : []))
}

export function rpcCalls(sources = functionSources()) {
  const out = []
  for (const [file, src] of sources) {
    for (const m of src.matchAll(/([\w.]+|\))\(\s*((?:[\w.]+,\s*)*)["'](asn_[a-z0-9_]+)["']\s*([,)])/g)) {
      if (/^(console\.\w+|failWith)$/.test(m[1]) || src.slice(src.lastIndexOf('\n', m.index) + 1, m.index).includes('//')) continue
      const before = src.slice(0, m.index)
      const args = m[4] === ')' ? [[]] : forms(one(src, m.index + m[0].length, ',)').replace(/^\(?\w+\)? => /, ''), before)
      out.push({ fn: m[3], at: `${file}:${before.split('\n').length}`, args })
    }
  }
  return out
}
