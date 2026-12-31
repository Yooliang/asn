import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { STATE_SOURCES } from '../../app/ui/lib/partner/partner-state.mjs'
import { migrationFiles, readMigration } from '../tools/schema-lib.mjs'

const mig = readMigration(migrationFiles().filter(f => f.endsWith('_roster_state_source.sql')).pop())
const CONTRACT = Object.keys(STATE_SOURCES).sort()

test('#6339 後台名單收下的狀態來源，和前端契約 STATE_SOURCES 的鍵一模一樣（任何一邊多了或少了都紅）', () => {
  const m = mig.match(/case when a\.v->>''state_source'' in \(([^)]*)\) then a\.v->>''state_source'' end/)
  assert.ok(m, '資料庫檔裡找不到收狀態來源的那一段')
  const backend = [...m[1].matchAll(/''([^']*)''/g)].map(x => x[1])
  assert.equal(new Set(backend).size, backend.length, '後台的鍵有重複')
  assert.deepEqual([...backend].sort(), CONTRACT)
})

test('#6339 Edge 轉送 state_source 的格式檢查放得過契約的每一個鍵', () => {
  const ts = fs.readFileSync(new URL('../functions/_shared/roster.ts', import.meta.url), 'utf8')
  const re = ts.match(/export const ENGINE_RE = \/(.*)\/;/)
  assert.ok(re, '找不到 ENGINE_RE')
  assert.match(ts, /typeof a\?\.state_source === "string" && ENGINE_RE\.test\(a\.state_source\) \? \{ state_source: a\.state_source \} : \{\}/)
  for (const k of CONTRACT) assert.ok(new RegExp(re[1]).test(k), k)
})
