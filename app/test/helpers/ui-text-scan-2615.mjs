import fs from 'node:fs'
import path from 'node:path'
import { stripSlashComments, stripHtmlComments } from './name-key-strip.mjs'

const CJK = /[㐀-鿿]/g
export const normalizeText = s => s.replace(/\s+/g, '').replace(/\.\.\./g, '…')
export const isUserText = s => (normalizeText(s).match(CJK) ?? []).length >= 5

export function stringLiterals(src) {
  const out = []
  const re = /'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"|`((?:\\.|[^`\\])*)`/g
  for (const m of src.matchAll(re)) out.push((m[1] ?? m[2] ?? m[3]).replace(/\$\{[^}]*\}/g, ' '))
  return out
}

export function htmlTexts(src) {
  const body = src.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
  const out = []
  for (const m of body.matchAll(/>([^<]+)</g)) out.push(m[1])
  for (const m of body.matchAll(/\b(?:title|placeholder|aria-label|alt|value)="([^"]*)"/g)) out.push(m[1])
  return out
}

export function textsOf(name, src) {
  if (name.endsWith('.html')) {
    const clean = stripHtmlComments(src)
    return [...htmlTexts(clean), ...stringLiterals(clean)]
  }
  return stringLiterals(stripSlashComments(src))
}

export function duplicateGroups(files) {
  const groups = new Map()
  for (const [file, src] of Object.entries(files)) {
    const seen = new Set()
    for (const t of textsOf(file, src)) {
      const n = normalizeText(t)
      if (!isUserText(t) || seen.has(n)) continue
      seen.add(n)
      if (!groups.has(n)) groups.set(n, new Set())
      groups.get(n).add(file)
    }
  }
  const out = {}
  for (const [t, f] of [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (f.size >= 2) out[t] = [...f].sort()
  }
  return out
}

const CATALOG = 'lib/i18n/catalog.mjs'

export function scanUi(uiDir) {
  const files = {}
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) { if (!['vendor', 'node_modules'].includes(e.name)) walk(full); continue }
      if (!/\.(m?js|html)$/.test(e.name)) continue
      const rel = path.relative(uiDir, full).split(path.sep).join('/')
      if (rel === CATALOG) continue
      files[rel] = fs.readFileSync(full, 'utf8')
    }
  }
  walk(uiDir)
  return files
}

export const cjkLines = src => src.split('\n').filter(l => /[㐀-鿿]/.test(l)).length
