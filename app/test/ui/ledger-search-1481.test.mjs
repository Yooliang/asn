import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LEDGER_SEARCH_LIMITS, ledgerMatch, ledgerTop } from '../../ui/lib/link/ledger-search.mjs'

const vectors = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/ledger-search.json', import.meta.url), 'utf8'))
const rules = { match: ledgerMatch, top: ledgerTop }

test('搜尋訊息的上限和共用測試資料相同，Rust 也對同一份（#1481）', () => {
  assert.deepEqual({ ...LEDGER_SEARCH_LIMITS }, vectors.limits)
  assert.ok(vectors.cases.length >= 30)
})

for (const c of vectors.cases) test(`搜尋訊息（#1481）：${c.name}`, () => assert.deepEqual(rules[c.fn](c.in), c.out))
