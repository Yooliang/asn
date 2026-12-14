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

test('#2760 其他廠牌只供部分資料也能畫，有 usage 時內容與壓縮區都在、缺值不放 0', () => {
  const friend = { engine: 'codex', contextPct: 40, usage: usageOf({ total: 1200 }) }
  const v = usageView(friend, {})
  assert.notEqual(v.mode, 'none')
  assert.equal(v.ctx.pct, 40)
  assert.equal(v.compact.n, null)
  assert.equal(v.compact.text, '—')
  const onlyTotal = usageView({ engine: 'codex', usage: usageOf({ total: 1200 }) }, {})
  assert.equal(onlyTotal.ctxDetail.line, '目前讀不到這個視窗的內容用量')
  assert.equal(onlyTotal.compactDetail.line, '壓縮次數目前不明')
  assert.match(doc, /只要有 `usage`，內容用量區與壓縮區就一定在/)
  assert.match(doc, /不送不等於畫面少一區/)
  const empty = usageView({ engine: 'grok', usage: null }, {})
  assert.equal(empty.mode, 'none')
  assert.equal(usageOf({ here: -1, compact: 'x' }), null)
})
