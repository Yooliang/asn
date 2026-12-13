import { test } from 'node:test'
import assert from 'node:assert/strict'
import { usageView } from '../../ui/lib/usage/usage-model.mjs'
import { UsageSheet } from '../../ui/lib/usage/usage-bar.mjs'
import { mountComponent } from '../helpers/render.mjs'

test('其他廠牌只供內容用量：只畫那一區，壓縮與累積整區不出現、不放 0（#2760）', () => {
  const v = usageView({ engine: 'gemini', contextPct: 42, contextUsed: 437000, contextLimit: 1040000, usage: null }, { account: { vendor: 'gemini', email: 'g@example.test' } })
  assert.equal(v.mode, 'data')
  assert.equal(v.ctx.pct, 42)
  assert.match(v.ctxDetail.line, /104 萬|1,040,000|104/)
  assert.equal(v.compact, null)
  assert.equal(v.compactDetail, null)
  assert.equal(v.tokens, null)
  assert.equal(v.recalc, null)
  assert.equal(v.since, null)
})

test('其他廠牌只供累積 token（含快取讀取）：不出現內容用量與壓縮區（#2760）', () => {
  const v = usageView({ engine: 'codex', contextPct: null, usage: { has: true, tokens: { total: 120000, here: 120000, before: null, sub: null, cacheRead: 30000 }, device: '工作機', calc: 'idle', calcError: '', ageSec: 60 } })
  assert.equal(v.mode, 'data')
  assert.equal(v.ctx, null)
  assert.equal(v.ctxDetail, null)
  assert.equal(v.compact, null)
  assert.ok(v.tokens)
  assert.equal(v.tokens.cache, '快取讀取 3 萬')
  assert.ok(v.recalc)
  assert.ok(v.since)
})

test('任何廠牌都沒供資料：維持「無用量資料」，不因廠牌不同而異（#2760）', () => {
  for (const engine of ['claude', 'codex', 'gemini', 'grok']) {
    const v = usageView({ engine, contextPct: null, usage: null })
    assert.equal(v.mode, 'none', engine)
    assert.equal(v.account.vendor, engine)
  }
})

test('抽屜無累積資料但計算中或失敗：整區畫得出來，狀態字不消失', () => {
  const base = { engine: 'gemini', contextPct: 42, contextUsed: 437000, contextLimit: 1040000, usage: null }
  const running = mountComponent(UsageSheet, { view: usageView(base, { local: { running: true } }) })
  try {
    assert.match(running.find('.usage-sheet').textContent, /內容用量/)
    assert.match(running.find('.usage-sheet').textContent, /計算中/)
    assert.equal(running.findAll('.usage-sheet-since-btn').length, 0)
  } finally { running.unmount() }
  const failed = mountComponent(UsageSheet, { view: usageView(base, { local: { error: '校準沒算完，請再試一次' } }) })
  try {
    assert.match(failed.find('.usage-sheet').textContent, /內容用量/)
    assert.match(failed.find('.usage-sheet').textContent, /校準沒算完，請再試一次/)
  } finally { failed.unmount() }
})
