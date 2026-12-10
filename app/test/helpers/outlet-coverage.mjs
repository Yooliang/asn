import fs from 'node:fs'
import path from 'node:path'
import { exportedDecls, walk } from './dup-exports-scan.mjs'
import { isNameLike, isPathLike, parseMap, ticked } from './outlet-map.mjs'

export const SHARED_AT = 3
const DECL_DIRS = ['app/ui/lib', 'shared']
const IMPORTER_DIRS = ['app/ui', 'shared']

const NAMED = /^[ \t]*(import|export)\s+(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"](\.[^'"]+)['"]/gm
const STAR = /^[ \t]*(import|export)\s*\*(?:\s*as\s+([\w$]+))?\s*from\s*['"](\.[^'"]+)['"]/gm

export function readSources(root) {
  const files = IMPORTER_DIRS.flatMap(d => walk(path.join(root, d), []))
  return Object.fromEntries(files.map(f => [path.relative(root, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')]))
}

const clauseParts = clause => clause.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').split(',')
  .map(s => s.trim()).filter(Boolean).map(s => s.split(/\s+as\s+/))

function linksOf(file, text) {
  const target = spec => path.posix.join(path.posix.dirname(file), spec)
  const uses = []
  const bindings = new Map()
  const passes = new Map()
  const stars = []
  for (const [, kind, clause, spec] of text.matchAll(NAMED)) {
    for (const [name, alias = name] of clauseParts(clause)) {
      if (kind === 'export') { passes.set(alias, [target(spec), name]); continue }
      uses.push([target(spec), name])
      bindings.set(alias, [target(spec), name])
    }
  }
  for (const [, kind, ns, spec] of text.matchAll(STAR)) {
    if (kind === 'export') {
      if (!ns) stars.push(target(spec))
    } else if (ns) {
      for (const [, name] of text.matchAll(new RegExp(`(?<![\\w$.])${ns}\\.([A-Za-z_$][\\w$]*)`, 'g'))) uses.push([target(spec), name])
    }
  }
  return { uses, bindings, passes, stars }
}

function graphOf(sources) {
  const links = {}
  const declared = {}
  for (const [file, text] of Object.entries(sources)) {
    const link = linksOf(file, text)
    const own = new Set()
    for (const d of exportedDecls(text)) {
      const via = d.kind === 'list' && link.bindings.get(d.local)
      if (via) link.passes.set(d.name, via)
      else own.add(d.name)
    }
    links[file] = link
    declared[file] = own
  }
  return { links, declared }
}

export function declaredKeys(sources) {
  const { declared } = graphOf(sources)
  return new Set(Object.entries(declared).flatMap(([file, names]) => [...names].map(n => `${file}#${n}`)))
}

export function sharedExports(sources, at = SHARED_AT) {
  const { links, declared } = graphOf(sources)
  const origin = (file, name, seen = new Set()) => {
    const key = `${file}#${name}`
    if (!declared[file] || seen.has(key)) return null
    seen.add(key)
    if (declared[file].has(name)) return key
    const next = links[file].passes.get(name)
    if (next) return origin(next[0], next[1], seen)
    return links[file].stars.reduce((found, s) => found ?? origin(s, name, seen), null)
  }
  const users = new Map()
  for (const [file, { uses }] of Object.entries(links)) {
    for (const [to, name] of uses) {
      const key = origin(to, name)
      if (key) users.set(key, (users.get(key) ?? new Set()).add(file))
    }
  }
  return [...users].filter(([key, by]) => by.size >= at && DECL_DIRS.some(d => key.startsWith(`${d}/`))).map(([key]) => key).sort()
}

export function registeredTokens(md) {
  const tokens = parseMap(md).rows.flatMap(r => r.cells.flatMap(ticked))
  return {
    paths: new Set(tokens.filter(isPathLike)),
    names: new Set(tokens.filter(t => !isPathLike(t) && isNameLike(t)).map(t => t.replace(/(\(\)|!)$/, ''))),
  }
}

export function notListed(keys, md) {
  const { paths, names } = registeredTokens(md)
  return keys.filter(key => {
    const [file, name] = key.split('#')
    return !paths.has(file) && !names.has(name)
  })
}

export const unregistered = (sources, md, at = SHARED_AT) => notListed(sharedExports(sources, at), md)

export const flatten = byFile => Object.entries(byFile).flatMap(([file, names]) => names.map(n => `${file}#${n}`)).sort()
export const group = keys => [...keys].sort().reduce((out, key) => {
  const [file, name] = key.split('#')
  return { ...out, [file]: [...(out[file] ?? []), name] }
}, {})

export function drift(now, golden) {
  const listed = flatten(golden.unregistered)
  const excused = Object.keys(golden.notShared)
  const found = new Set(now)
  const known = new Set([...listed, ...excused])
  return {
    fresh: now.filter(k => !known.has(k)),
    stale: listed.filter(k => !found.has(k)),
    deadExcuse: excused.filter(k => !found.has(k)),
    noReason: excused.filter(k => !String(golden.notShared[k] ?? '').trim()),
    twice: excused.filter(k => listed.includes(k)),
  }
}

const nameOf = key => key.split('#')[1]

export function carried(added, before, declared) {
  const freed = before.filter(k => !declared.has(k))
  return added.reduce((state, key) => {
    const from = freed.find(k => nameOf(k) === nameOf(key) && !state.used.has(k))
    if (!from) return state
    return { keys: [...state.keys, key], used: new Set([...state.used, from]) }
  }, { keys: [], used: new Set() }).keys
}

export function addedSinceBase(golden, base, declared) {
  const before = flatten(base.unregistered)
  const added = flatten(golden.unregistered).filter(k => !before.includes(k))
  const moved = carried(added, before, declared)
  return added.filter(k => !moved.includes(k))
}

export function synced(now, golden, declared) {
  const listed = flatten(golden.unregistered)
  const { fresh, deadExcuse } = drift(now, golden)
  const kept = listed.filter(k => now.includes(k))
  return {
    ...golden,
    unregistered: group([...kept, ...carried(fresh, listed, declared)]),
    notShared: Object.fromEntries(Object.entries(golden.notShared).filter(([k]) => !deadExcuse.includes(k))),
  }
}
