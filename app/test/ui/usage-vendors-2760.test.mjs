import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { usageOf } from '../../ui/lib/roster/roster.mjs'
import { usageView } from '../../ui/lib/usage/usage-model.mjs'

const doc = readFileSync(new URL('../../../docs/design/USAGE-VENDORS.md', import.meta.url), 'utf8')

test('#2760 盤點文件逐廠牌寫明有無與來源', () => {
  for (const v of ['Claude', 'Codex', 'Gemini', 'Grok', 'pi', 'MiniMax']) assert.ok(doc.includes(`| ${v}`), `盤點表要有 ${v}`)
  assert.match(doc, /usage_targets/)
  assert.match(doc, /帳號額度.*視窗用量|視窗用量.*帳號額度/)
})

test('#2760 共用格式欄位與 usageOf 正規化結果一致', () => {
  const u = usageOf({ here: 10, before: 5, cache_read: 3, sub: 2, compact: 1, compact_limit: 4, age_s: 30, device: '桌機', first_at: '2026-12-01T00:00:00Z', since_at: null, since_total: 7, custom_config: false })
  assert.equal(u.tokens.total, 15)
  assert.equal(u.tokens.cacheRead, 3)
  assert.equal(u.compact, 1)
  assert.equal(u.compactLimit, 4)
  for (const f of ['here', 'before', 'total', 'cache_read', 'sub', 'compact', 'compact_limit', 'age_s', 'device', 'first_at', 'since_at', 'since_total', 'custom_config', 'context_pct', 'context_used', 'context_limit']) {
    assert.ok(doc.includes(`\`${f}\``), `文件要定版欄位 ${f}`)
  }
})

test('#2760 沒帶壓縮欄位的廠牌不顯示壓縮區，帶了但值不明照舊顯示「—」', () => {
  const friend = { engine: 'codex', contextPct: 40, usage: usageOf({ total: 1200 }) }
  assert.equal('compact' in friend.usage, false)
  assert.equal('compactLimit' in friend.usage, false)
  const v = usageView(friend, {})
  assert.notEqual(v.mode, 'none')
  assert.equal(v.ctx.pct, 40)
  assert.equal(v.compact, null)
  assert.equal(v.compactDetail, null)
  assert.notEqual(v.tokens, null)
  const onlyTotal = usageView({ engine: 'codex', usage: usageOf({ total: 1200 }) }, {})
  assert.equal(onlyTotal.ctxDetail.line, '目前讀不到這個視窗的內容用量')
  assert.equal(onlyTotal.compactDetail, null)
  const unknown = usageView({ engine: 'claude', usage: usageOf({ total: 1200, compact: null }) }, {})
  assert.equal(unknown.compact.n, null)
  assert.equal(unknown.compact.text, '—')
  assert.equal(unknown.compactDetail.line, '壓縮次數目前不明')
  const limitOnly = usageView({ engine: 'claude', usage: usageOf({ total: 1200, compact_limit: 4 }) }, {})
  assert.equal(limitOnly.compact.limit, 4)
  assert.equal(limitOnly.compact.text, '—')
  assert.match(doc, /沒帶 `compact`／`compact_limit`.*壓縮區不出現/)
  const empty = usageView({ engine: 'grok', usage: null }, {})
  assert.equal(empty.mode, 'none')
  assert.equal(usageOf({ here: -1, compact: 'x' }), null)
})
