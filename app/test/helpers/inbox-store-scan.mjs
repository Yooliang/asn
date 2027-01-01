import fs from 'node:fs'
import path from 'node:path'
import { isRustTestFile, rustNoComments, rustProd } from './rust-source-scan.mjs'

export const RUST_SCOPE = ['agent_setup', 'bridge', 'cli', 'device', 'inbox_mode', 'mailroom', 'partner', 'relay', 'vendors', 'inbox_mode.rs', 'headless.rs'].map(p => `app/src-tauri/src/${p}`)
export const PLUGIN_SCOPE = 'plugins'
const SCRIPT = /\.(mjs|cjs|js|mts|ts|py|sh|ps1|go)$/
const TEST_DIRS = new Set(['test', 'tests', '__tests__', 'node_modules'])
const NAME = /(["'`])((?:(?!\1)[^\n])*\.jsonl?)\1/g
const NOT_A_FILE = /[\s\p{Script=Han}]|^https?:|(^|\/)_?shared\/|(^|\/)package\.json$/u
const VARIES = /[${}()]|^\./
const HOLE = /\$?\{[^{}]*\}/g
const RETIRING_USES = {
  'inbox.jsonl': /\bcfg\.inbox\b|\bINBOX_FILE\b/,
  'done.jsonl': /\bcfg\.done\b|\bDONE_FILE\b/,
  'rooms.json': /\bcfg\.rooms\b/,
  'rooms-cursor.json': /\bCursors::load\b/,
  'processing/': /\bjoin\([^)\n]*(["'`])processing\1/,
}
const OTHER_CONST = /const (?:INBOX_FILE|DONE_FILE)\b[^;\n]*"(?!inbox\.jsonl"|done\.jsonl")/
const TEST_ONLY_MOD = /#\[cfg\(test\)\]((?:\s*#\[[^\]]*\])*)\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/g

function walk(root, rel) {
  const abs = path.join(root, rel)
  if (!fs.existsSync(abs)) return []
  if (fs.statSync(abs).isFile()) return [rel]
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (TEST_DIRS.has(e.name) ? [] : walk(root, `${rel}/${e.name}`)) : [`${rel}/${e.name}`])).sort()
}

function testOnly(files) {
  const out = []
  for (const { rel, text } of files) {
    const dir = path.posix.dirname(rel), stem = path.posix.basename(rel, '.rs')
    const home = stem === 'mod' ? dir : `${dir}/${stem}`
    for (const [, attrs, name] of rustNoComments(text).matchAll(TEST_ONLY_MOD)) {
      const to = attrs.match(/path\s*=\s*"([^"]+)"/)?.[1]
      out.push(to ? path.posix.join(dir, to) : `${home}/${name}.rs`, `${home}/${name}/`)
    }
  }
  return rel => out.some(o => (o.endsWith('/') ? rel.startsWith(o) : rel === o))
}

const lastPart = name => {
  const holes = []
  const flat = name.replace(HOLE, h => `\u0000${holes.push(h) - 1}\u0000`)
  return flat.split(/[\\/]+/).at(-1).replace(/\u0000(\d+)\u0000/g, (_, i) => holes[i])
}

export const namesIn = text => [...new Set([...text.matchAll(NAME)].map(m => m[2]).filter(n => !NOT_A_FILE.test(n.replace(HOLE, '{}'))).map(lastPart))]
const oldUses = text => Object.keys(RETIRING_USES).filter(n => RETIRING_USES[n].test(text) && !OTHER_CONST.test(text))

export function scanStores(root) {
  const read = rel => ({ rel, text: fs.readFileSync(path.join(root, rel), 'utf8') })
  const seen = (rel, text) => ({ rel, names: [...new Set([...namesIn(text), ...oldUses(text)])] })
  const rust = RUST_SCOPE.flatMap(p => walk(root, p)).filter(f => f.endsWith('.rs')).map(read)
  const skip = testOnly(rust)
  const files = rust.filter(f => !skip(f.rel) && !isRustTestFile(path.posix.basename(f.rel))).map(f => seen(f.rel, rustProd(f.text)))
  files.push(...walk(root, PLUGIN_SCOPE).filter(f => SCRIPT.test(f) && !/\.test\./.test(f)).map(read).map(f => seen(f.rel, f.text)))
  const fixed = new Map(), varies = new Map()
  for (const { rel, names } of files) for (const n of names) {
    const [into, key, value] = VARIES.test(n) ? [varies, rel, n] : [fixed, n, rel]
    into.set(key, [...(into.get(key) ?? []), value].sort())
  }
  return { fixed, varies }
}
