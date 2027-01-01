import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rustProd } from '../helpers/rust-source-scan.mjs'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const read = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n')
const PCT_FORMULA = /\*\s*100(\s+as\s+u\d+)?\s*[+/)]|\b100(\.0)?\s*\*|\*\s*100\.0\b|saturating_mul\(\s*100\s*\)|checked_mul\(\s*100\s*\)/

const rustFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? rustFiles(p) : e.name.endsWith('.rs') ? [p] : []
})

test('#2760 Codex、pi、ACP 的內容用量百分比都叫 roster 的 usage_pct', () => {
  assert.match(read('bridge/roster.rs'), /pub fn usage_pct\(used: u64, limit: u64\) -> Option<u8>/)
  for (const [f, args] of [['bridge/engines/acp.rs', 'used, size'], ['bridge/engines/pi.rs', 'used, limit'], ['vendors/codex/codex_state.rs', 'used, limit']]) {
    assert.match(read(f), new RegExp(`\\busage_pct\\(${args}\\)`), f)
  }
})

test('#2760 引擎資料夾裡不另寫一份整數百分比算式', () => {
  const hits = rustFiles(path.join(SRC, 'bridge/engines'))
    .filter(f => !/(_tests?|_it)\.rs$|[\\/]tests?([_\\/]|\.rs$)/.test(f))
    .flatMap(f => rustProd(fs.readFileSync(f, 'utf8')).split(/\r?\n/).map((l, i) => [path.relative(SRC, f), i + 1, l]))
    .filter(([, , l]) => PCT_FORMULA.test(l))
    .map(([f, n, l]) => `${f}:${n} ${l.trim()}`)
  assert.deepEqual(hits, [])
  assert.ok(PCT_FORMULA.test('Some(((used.saturating_mul(100) / size).min(100)) as u8)'))
  for (const l of ['((used as u128 * 100 + limit as u128 / 2) / limit as u128)', '(used * 100) / size', '100 * used / size', 'used.checked_mul(100)', '(used as f64 * 100.0 / size as f64).round() as u8', 'used as f64 / size as f64 * 100.0']) {
    assert.ok(PCT_FORMULA.test(l), l)
  }
  assert.ok(!PCT_FORMULA.test('Some(secs.saturating_mul(1000))'))
})
