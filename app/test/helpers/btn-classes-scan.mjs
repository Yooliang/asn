import fs from 'node:fs'
import path from 'node:path'
import { walk } from './hint-classes-scan.mjs'

export const BTN_CLASSES = Object.freeze(['aero-btn', 'm-btn', 'gs-btn'])
const TOKEN = new RegExp(`(?<![\\w-])(${BTN_CLASSES.join('|')})(?![\\w-])`, 'g')

export function countBtnLines(text) {
  const out = {}
  for (const line of text.split('\n')) {
    for (const c of new Set([...line.matchAll(TOKEN)].map(m => m[1]))) out[c] = (out[c] ?? 0) + 1
  }
  return out
}

export function scanBtnUi(asnRoot) {
  const files = walk(path.join(asnRoot, 'ui')).map(f => path.relative(asnRoot, f).split(path.sep).join('/')).sort()
  const byFile = {}
  for (const rel of files) {
    const counts = countBtnLines(fs.readFileSync(path.join(asnRoot, rel), 'utf8'))
    if (Object.keys(counts).length) byFile[rel] = counts
  }
  return { files, byFile }
}

export function compareBtnCounts(baseline, found) {
  const out = { grew: [], spread: [], lowered: [] }
  const keys = new Set([...Object.keys(baseline), ...Object.keys(found)])
  for (const f of keys) {
    const b = baseline[f] ?? {}
    const n = found[f] ?? {}
    for (const c of new Set([...Object.keys(b), ...Object.keys(n)])) {
      const was = b[c] ?? 0
      const now = n[c] ?? 0
      if (now > was && was === 0) out.spread.push(`${c}（${f}）${now} 行`)
      else if (now > was) out.grew.push(`${c}（${f}）${was} → ${now} 行`)
      else if (now < was) out.lowered.push(`${c}（${f}）${was} → ${now} 行`)
    }
  }
  for (const v of Object.values(out)) v.sort()
  return out
}

export function raisedAgainst(base, head) {
  const out = []
  for (const [f, counts] of Object.entries(head)) {
    for (const [c, n] of Object.entries(counts)) if (n > (base[f]?.[c] ?? 0)) out.push(`${c}（${f}）${base[f]?.[c] ?? 0} → ${n} 行`)
  }
  return out.sort()
}

export function lowerOnly(baseline, found) {
  const next = {}
  for (const [f, counts] of Object.entries(baseline)) {
    for (const [c, n] of Object.entries(counts)) {
      const now = Math.min(n, found[f]?.[c] ?? 0)
      if (now > 0) (next[f] ??= {})[c] = now
    }
  }
  return next
}

export function serializeBtnGolden(g) {
  const rows = Object.keys(g.files).sort().map(f => `  ${JSON.stringify(f)}: ${JSON.stringify(Object.fromEntries(Object.keys(g.files[f]).sort().map(c => [c, g.files[f][c]])))}`)
  return `{\n "note": ${JSON.stringify(g.note)},\n "files": {\n${rows.join(',\n')}\n }\n}\n`
}
