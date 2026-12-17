import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const read = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n')
const PCT_FORMULA = /\*\s*100(\s+as\s+u\d+)?\s*[+/]|saturating_mul\(\s*100\s*\)/

const rustFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? rustFiles(p) : e.name.endsWith('.rs') ? [p] : []
})

test('#2760 Codex、pi、ACP 的內容用量百分比都叫 roster 的 usage_pct', () => {
  assert.match(read('bridge/roster.rs'), /pub fn usage_pct\(used: u64, limit: u64\) -> Option<u8>/)
  assert.match(read('bridge/engines/acp.rs'), /Some\(\(used, size\)\) => \(usage_pct\(used, size\), Some\(used\), Some\(size\)\)/)
  assert.match(read('bridge/engines/pi.rs'), /\(Some\(used\), Some\(limit\)\) => \(usage_pct\(used, limit\), Some\(used\), Some\(limit\)\)/)
  assert.match(read('bridge/engines/codex_state.rs'), /Some\(\(crate::bridge::roster::usage_pct\(used, limit\)\?, used, limit\)\)/)
})

test('#2760 引擎資料夾裡不另寫一份整數百分比算式', () => {
  const hits = rustFiles(path.join(SRC, 'bridge/engines'))
    .filter(f => !/(_tests?|_it)\.rs$|[\\/]tests?[\\/]/.test(f))
    .flatMap(f => fs.readFileSync(f, 'utf8').split(/\r?\n/).map((l, i) => [path.relative(SRC, f), i + 1, l]))
    .filter(([, , l]) => PCT_FORMULA.test(l))
    .map(([f, n, l]) => `${f}:${n} ${l.trim()}`)
  assert.deepEqual(hits, [])
  assert.ok(PCT_FORMULA.test('Some(((used.saturating_mul(100) / size).min(100)) as u8)'))
  assert.ok(PCT_FORMULA.test('((used as u128 * 100 + limit as u128 / 2) / limit as u128)'))
})
