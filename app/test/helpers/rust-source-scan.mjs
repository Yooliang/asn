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
const TEST_ATTR = /#\[cfg\((?:test|all\(test\b[^\]]*)\)\]/g
const LOG_CALL = /\b(?:elog|olog)!\s*\(|\.line\(|\b(?:\w*_)?log(?:_line)?\(/g
const ITEM = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|unsafe\s+|const\s+|extern\s+\S+\s+)*(?:fn|impl|mod|struct|enum|union|trait|const|static|use|type|extern|macro_rules!|let)\b/
const OPEN = '([{', CLOSE = ')]}'
const closeOf = (shape, at) => {
  let depth = 0
  for (let i = at; i < shape.length; i++) {
    if (OPEN.includes(shape[i])) depth++
    else if (CLOSE.includes(shape[i]) && --depth === 0) return i + 1
  }
  return shape.length
}
function itemEnd(shape, from) {
  let i = from
  const skip = () => { while (/\s/.test(shape[i] ?? '')) i++ }
  for (skip(); shape[i] === '#'; skip()) i = closeOf(shape, shape.indexOf('[', i))
  const isItem = ITEM.test(shape.slice(i, i + 120)), isLet = /^let\b/.test(shape.slice(i, i + 4))
  for (; i < shape.length; i++) {
    const c = shape[i]
    if (c === ';' || (c === ',' && !isItem)) return i + 1
    if (CLOSE.includes(c)) return i
    if (OPEN.includes(c)) {
      i = closeOf(shape, i) - 1
      if (c === '{' && !isLet && !/^\s*(?:else\b|\.|\?)/.test(shape.slice(i + 1, i + 40))) return i + 1
    }
  }
  return shape.length
}
function blankSpans(text, shape, re, endOf) {
  let out = '', pos = 0
  for (const m of shape.matchAll(re)) {
    if (m.index < pos) continue
    const end = endOf(m.index, m.index + m[0].length)
    out += text.slice(pos, m.index) + blank(text.slice(m.index, end))
    pos = end
  }
  return out + text.slice(pos)
}
export function rustShown(text) {
  const shape = maskRust(text, true)
  const prod = blankSpans(maskRust(text, false), shape, TEST_ATTR, (_, after) => itemEnd(shape, after))
  return blankSpans(prod, maskRust(prod, true), LOG_CALL, (_, after) => closeOf(shape, after - 1))
}
export function rustTestMods(text) {
  const shape = maskRust(text, true), clean = maskRust(text, false)
  return [...shape.matchAll(TEST_ATTR)].flatMap(m => {
    const item = clean.slice(m.index + m[0].length, itemEnd(shape, m.index + m[0].length))
    const mod = /\bmod\s+(\w+)\s*;\s*$/.exec(item)
    return mod ? [{ name: mod[1], path: /#\[path\s*=\s*"([^"]+)"\]/.exec(item)?.[1] ?? null }] : []
  })
}
export function extractBase(repoDir, ref) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'base-'))
  const paths = ['app/ui', 'app/src-tauri/src', 'app/src-tauri/gen/android/app/src']
  const tar = execFileSync('git', ['archive', '--format=tar', ref, '--', ...paths], { cwd: repoDir, maxBuffer: 1 << 29, stdio: ['ignore', 'pipe', 'ignore'] })
  execFileSync('tar', ['-xf', '-'], { cwd: tmp, input: tar, stdio: ['pipe', 'ignore', 'ignore'] })
  return { root: path.join(tmp, 'app'), cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) }
}
