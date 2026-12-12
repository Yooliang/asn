import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const read = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
const mig = read('../migrations/20261215020000_roster_context_counts.sql')
const down = read('../rollback/20261215020000_roster_context_counts_down.sql')
test('遷移只加兩欄、函式帶出兩欄、回復刪欄', () => {
  assert.match(mig, /add column if not exists context_used bigint/)
  assert.match(mig, /add column if not exists context_limit bigint/)
  assert.equal((mig.match(/'context_used', r\.context_used/g) ?? []).length, 3)
  assert.equal((mig.match(/'context_used', null/g) ?? []).length, 2)
  assert.match(down, /drop column if exists context_used/)
  assert.match(down, /drop column if exists context_limit/)
  assert.doesNotMatch(down, /'context_used', r\.context_used/)
})
