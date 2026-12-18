import test from 'node:test'
import assert from 'node:assert/strict'
import { usageOf } from '../../ui/lib/roster/roster.mjs'
import { mergeLocalUsage, usageView } from '../../ui/lib/usage/usage-model.mjs'

test('#5083 Codex 用量資料到畫面：壓縮區不出現、明細沒有自動交接那句', () => {
  const friend = { engine: 'codex', contextPct: 40, usage: usageOf({ total: 1200, here: 1200, before: 0, cache_read: 300, sub: 0, age_s: 30 }) }
  const v = usageView(friend, { compactLimit: 3 })
  assert.equal(v.compact, null)
  assert.equal(v.compactDetail, null)
  assert.notEqual(v.tokens, null)
})

test('#5083 舊後台還帶 compact 與 compact_limit 時，Codex 也不套自動交接說明', () => {
  const friend = { engine: 'codex', contextPct: 40, usage: usageOf({ total: 1200, compact: null, compact_limit: 3, age_s: 30 }) }
  const v = usageView(friend, { compactLimit: 3 })
  assert.equal(v.compact, null)
  assert.equal(v.compactDetail, null)
})

test('#5083 Claude 還沒數過照舊顯示「—」，本機自動交接次數照舊套用', () => {
  const friend = { engine: 'claude', contextPct: 40, usage: usageOf({ total: 1200, compact: null, age_s: 30 }) }
  const v = usageView(friend, { compactLimit: 3 })
  assert.equal(v.compact.text, '—')
  assert.equal(v.compact.limit, 3)
  assert.match(v.compactDetail.tip.join(' '), /交接給新的視窗/)
})

test('#5083 本機只有 token 沒有後台用量時，不自己生出壓縮區', () => {
  const merged = mergeLocalUsage(null, { total: 900, here: 900, before: 0, sub: 0, cache_read: 100, age_s: 5, kept_old: false })
  assert.equal('compact' in merged, false)
  assert.equal('compactLimit' in merged, false)
  const v = usageView({ engine: 'codex', contextPct: null, usage: merged }, { compactLimit: 3 })
  assert.equal(v.compact, null)
  assert.equal(v.compactDetail, null)
})
