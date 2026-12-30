import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRustTestFile, rustProd } from '../helpers/rust-source-scan.mjs'

const SRC = fileURLToPath(new URL('../../src-tauri/src/', import.meta.url))
const prod = rel => rustProd(fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n'))
const tick = prod('bridge/core/usage_tick.rs')

const TABLE = /const USAGE_VENDORS: &\[UsageVendor\] = &\[\n([\s\S]*?)\n\];\n/
const LOOKUP = /fn patrolled_vendor\([\s\S]*?\n\}\n/
const listed = src => [...src.match(TABLE)[1].matchAll(/UsageVendor \{ engine: "([^"]+)"/g)].map(m => m[1])

const rustFiles = dir => fs.readdirSync(path.join(SRC, dir), { withFileTypes: true }).flatMap(e => {
  const rel = `${dir}/${e.name}`
  if (e.isDirectory()) return e.name === 'tests' ? [] : rustFiles(rel)
  return e.name.endsWith('.rs') && !isRustTestFile(e.name) ? [rel] : []
})

const enginesIn = src => [...src.matchAll(/(?:(?<!\w)engine: |\.engine = )(?:"([^"]+)"|([A-Z_]+))\.into\(\)/g)]
  .map(m => m[1] ?? src.match(new RegExp(`const ${m[2]}: &str = "([^"]+)"`))?.[1] ?? `讀不懂的常數 ${m[2]}`)
const windowEngines = () => ['bridge/roster.rs', ...rustFiles('bridge/engines')].flatMap(f => enginesIn(prod(f)))

const vendorChecks = src => {
  assert.match(src, TABLE)
  assert.match(src, LOOKUP)
  const names = listed(src).map(n => `"${n}"`)
  return src.replace(TABLE, '').replace(LOOKUP, '').split('\n').filter(l => /\.engine|\.label\(\)|ENGINE_ID/.test(l) || names.some(n => l.includes(n)))
}

test('#6363 橋會產生的每一種視窗在廠牌表上都正好一列', () => {
  const rows = listed(tick)
  assert.deepEqual([...rows].sort(), [...new Set(windowEngines())].sort(), '接新的一家要在 usage_tick.rs 的 USAGE_VENDORS 加一列，寫明巡不巡、有沒有自動交接')
  for (const engine of ['claude', 'codex', 'pi', 'acp', 'aegis']) assert.ok(rows.includes(engine), engine)
  assert.match(tick, /UsageVendor \{ engine: "acp", patrol: Patrol::WhenTold, /, 'acp 要明列一列「有回報累積的才巡」')
})

test('#6363 usage_tick.rs 除了廠牌表，不再出現寫死廠牌名的比對', () => {
  assert.deepEqual(vendorChecks(tick), [], '巡不巡、有沒有自動交接一律查 USAGE_VENDORS')
})

test('#6363 還原驗證：在 usage_targets 或 no_handoff_sids 加回寫死的比對、表上少一列，都抓得到', () => {
  const swap = (from, to) => {
    const bad = tick.replace(from, to)
    assert.notEqual(bad, tick, `找不到 ${from}`)
    return bad
  }
  assert.equal(vendorChecks(swap('patrolled_vendor(w).is_some_and(|v| v.patrol == Patrol::Yes || w.session_id.as_deref().is_some_and(&told)))', 'matches!(w.engine.as_str(), "claude" | "codex" | "pi"))')).length, 1)
  assert.equal(vendorChecks(swap('patrolled_vendor(w).is_some_and(|v| !v.handoff)', 'w.label() == "codex"')).length, 1)
  const missing = swap(/ {4}UsageVendor \{ engine: "pi".*\n/, '')
  assert.equal(listed(missing).includes('pi'), false)
  assert.ok(windowEngines().includes('pi'))
  assert.deepEqual(enginesIn('Window { engine: "新家".into(), roster_engine: "x".into() }'), ['新家'])
})
