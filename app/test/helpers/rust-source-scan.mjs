import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
export const isRustTestFile = name => name === 'tests.rs' || name.endsWith('_tests.rs') || name.startsWith('tests_')
const TEST_MOD = /#\[cfg\(test\)\](?:\s*#\[[^\]]*\])*\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*\{/g
const blank = s => s.replace(/[^\n]/g, ' ')
export function maskRust(text, strings) {
  const raw = /b?r(#*)"/y
  let out = ''
  let i = 0
  while (i < text.length) {
    const c = text[i]
    const n = text[i + 1]
    if (c === '/' && n === '/') {
      const j = text.indexOf('\n', i)
      const end = j < 0 ? text.length : j
      out += blank(text.slice(i, end)); i = end
    } else if (c === '/' && n === '*') {
      let depth = 0
      let j = i
      do {
        if (text[j] === '/' && text[j + 1] === '*') { depth++; j += 2 }
        else if (text[j] === '*' && text[j + 1] === '/') { depth--; j += 2 }
        else j++
      } while (depth > 0 && j < text.length)
      out += blank(text.slice(i, j)); i = j
    } else if (c === '"' || ((c === 'r' || c === 'b') && !/\w/.test(text[i - 1] ?? ' ') && (raw.lastIndex = i, raw.test(text)) )) {
      let open, close, j
      if (c === '"') {
        open = '"'; close = null; j = i + 1
        while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
        j = Math.min(j + 1, text.length)
      } else {
        open = text.slice(i, raw.lastIndex); close = '"' + open.slice(open.indexOf('r') + 1, -1)
        const at = text.indexOf(close, raw.lastIndex)
        j = at < 0 ? text.length : at + close.length
      }
      const piece = text.slice(i, j)
      if (!strings) out += piece
      else {
        const head = open.length
        const tail = close ? (piece.endsWith(close) ? close.length : 0) : (piece.length > 1 && piece.endsWith('"') ? 1 : 0)
        out += piece.slice(0, head) + blank(piece.slice(head, piece.length - tail)) + piece.slice(piece.length - tail)
      }
      i = j
    } else if (c === "'") {
      let len = 0
      if (n === '\\') {
        const j = text.indexOf("'", i + 3)
        if (j > 0 && j - i <= 12) len = j - i + 1
      } else if (n !== undefined && n !== '\n' && text[i + 2] === "'") len = 3
      if (len > 0) { out += strings ? "'" + ' '.repeat(len - 2) + "'" : text.slice(i, i + len); i += len }
      else { out += c; i++ }
    } else { out += c; i++ }
  }
  return out
}
export const rustNoComments = text => maskRust(text, false)
export const rustShape = text => maskRust(text, true)
export const rustProd = text => {
  const clean = maskRust(text, false)
  const shape = maskRust(text, true)
  let out = ''
  let pos = 0
  TEST_MOD.lastIndex = 0
  for (let m = TEST_MOD.exec(shape); m; m = TEST_MOD.exec(shape)) {
    let depth = 0
    let end = shape.length
    for (let k = m.index + m[0].length - 1; k < shape.length; k++) {
      if (shape[k] === '{') depth++
      else if (shape[k] === '}' && --depth === 0) { end = k + 1; break }
    }
    out += clean.slice(pos, m.index) + blank(clean.slice(m.index, end))
    pos = end
    TEST_MOD.lastIndex = end
  }
  return out + clean.slice(pos)
}
export function extractBase(repoDir, ref) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'base-'))
  const paths = ['app/ui', 'app/src-tauri/src', 'app/src-tauri/gen/android/app/src']
  const tar = execFileSync('git', ['archive', '--format=tar', ref, '--', ...paths], { cwd: repoDir, maxBuffer: 1 << 29, stdio: ['ignore', 'pipe', 'ignore'] })
  execFileSync('tar', ['-xf', '-'], { cwd: tmp, input: tar, stdio: ['pipe', 'ignore', 'ignore'] })
  return { root: path.join(tmp, 'app'), cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) }
}

export function rustProductionLines(src) {
  const lines = src.split('\n'), out = []
  const braces = l => { const t = l.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'(?:\\.|[^'\\])'/g, "''").replace(/\/\/.*$/, ''); return (t.match(/\{/g) ?? []).length - (t.match(/\}/g) ?? []).length }
  for (let i = 0; i < lines.length; i++) {
    const inlineMod = /^\s*#\[cfg\(test\)\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*(\{|;)?/.exec(lines[i])
    let modLine = -1
    if (inlineMod) modLine = i
    else if (/^\s*#\[cfg\(test\)\]\s*$/.test(lines[i])) {
      let j = i + 1
      while (j < lines.length && /^\s*(#\[.*\]\s*)?$/.test(lines[j])) j++
      if (j < lines.length && /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*(\{|;)/.test(lines[j])) modLine = j
    }
    if (modLine < 0) { out.push(lines[i]); continue }
    for (let k = i; k < modLine; k++) { out.push(''); i = k }
    i = modLine
    out.push('')
    if (/;\s*(\/\/.*)?$/.test(lines[modLine]) && !/\{/.test(lines[modLine])) continue
    let depth = braces(lines[modLine])
    while (depth > 0 && i + 1 < lines.length) { i++; depth += braces(lines[i]); out.push('') }
  }
  return out
}
