import { test } from 'node:test'
import assert from 'node:assert/strict'
import { usageView } from '../../ui/lib/usage/usage-model.mjs'
import { UsageBar, UsageSheet } from '../../ui/lib/usage/usage-bar.mjs'
import { infoRows } from '../../ui/lib/partner/partner-ops.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { readFileSync } from 'node:fs'

const gemini = (o = {}) => ({ engine: 'gemini', contextPct: null, contextUsed: 11886, contextLimit: null, usage: null, ...o })
const account = { vendor: 'gemini', email: 'g@example.test' }
const contextRow = (result, friend) => infoRows(result, friend).find(r => r.label === '上下文用量')?.value

test('#6492 只有已用：條上與抽屜都寫「已用 N」，沒有百分比', () => {
  const v = usageView(gemini(), { account })
  assert.equal(v.mode, 'data')
  assert.equal(v.ctx.text, '已用 1.2 萬')
  assert.equal(v.ctx.pct, null)
  assert.equal(v.ctx.title, '已用 1.2 萬，這個模型沒有提供上限')
  assert.equal(v.ctxDetail.line, '已用 1.2 萬')
  assert.equal(v.compact, null)
  assert.equal(v.tokens, null)
})

test('#6492 只有已用：不畫空的長條，也不出現百分比與 0', () => {
  const view = usageView(gemini(), { account })
  for (const phone of [false, true]) {
    const bar = mountComponent(UsageBar, { view, phone })
    try {
      assertNoEl(bar, '.usage-meter', '條上不畫長條')
      assert.match(bar.find('.usage-ctx').textContent, /已用 1\.2 萬/)
      assert.doesNotMatch(bar.find('.usage-ctx').textContent, /%|—/)
      assert.ok(bar.find('.usage-ctx').classList.contains('is-used'), '字比百分比長，要套不限寬的樣式')
    } finally { bar.unmount() }
  }
  const sheet = mountComponent(UsageSheet, { view })
  try {
    assertNoEl(sheet, '.usage-gauge', '抽屜不畫長條')
    assert.match(sheet.find('.usage-sec').textContent, /已用 1\.2 萬/)
    assert.doesNotMatch(sheet.find('.usage-sec').textContent, /%|—|讀不到/)
  } finally { sheet.unmount() }
})

test('#6492 有百分比的照舊畫長條；沒有已用或已用是 0 的照舊說沒有資料', () => {
  const full = usageView(gemini({ contextPct: 42, contextUsed: 437000, contextLimit: 1040000 }), { account })
  assert.equal(full.ctx.text, '42%')
  const limited = usageView(gemini({ contextUsed: 437000, contextLimit: 1040000 }), { account })
  assert.notEqual(limited.ctx?.text, '已用 43.7 萬', '有上限就不寫成沒有上限的樣子')
  const bar = mountComponent(UsageBar, { view: full })
  try { assert.ok(bar.find('.usage-meter'), '有百分比要有長條'); assert.equal(bar.find('.usage-ctx').classList.contains('is-used'), false) } finally { bar.unmount() }
  const sheet = mountComponent(UsageSheet, { view: full })
  try { assert.ok(sheet.find('.usage-gauge'), '有百分比要有長條') } finally { sheet.unmount() }
  for (const contextUsed of [null, undefined, 0, -1, '11886']) assert.equal(usageView(gemini({ contextUsed }), { account }).mode, 'none', String(contextUsed))
})

test('#6492 夥伴詳情：沒有上限時寫「已用 N」；有上限、離線、沒有數字的跟以前一樣', () => {
  assert.equal(contextRow({ engine: 'gemini' }, gemini()), '已用 1.2 萬')
  assert.equal(contextRow({ engine: 'gemini' }, gemini({ contextUsed: null })), undefined)
  assert.equal(contextRow({ engine: 'grok' }, gemini({ contextPct: 42, contextUsed: 437000, contextLimit: 1040000 })), undefined)
  assert.equal(contextRow({ engine: 'claude', context: { used: 112000, limit: 400000, percent: 28 } }, gemini()), '已用 28%（11.2 萬 / 40 萬）')
  assert.equal(contextRow({ engine: 'claude' }, { contextPct: null, contextUsed: null, contextLimit: null }), '這台沒有回報')
  assert.equal(contextRow({ engine: 'gemini' }), undefined)
  for (const bad of [Infinity, NaN, -1, 0]) {
    assert.equal(contextRow({ engine: 'gemini' }, gemini({ contextUsed: bad })), undefined, String(bad))
    assert.equal(contextRow({ engine: 'claude', context: { used: bad } }, { contextPct: null }), '這台沒有回報', String(bad))
  }
})

test('#6492 「已用 N」不套百分比的固定寬度，才不會往左壓到圖示', () => {
  const css = f => readFileSync(new URL(`../../ui/themes/base/${f}`, import.meta.url), 'utf8')
  assert.match(css('style.css'), /\n\.usage-item\.usage-ctx\.is-used b\{width:auto\}\n/)
  const weight = sel => (sel.match(/\./g) ?? []).length
  const fixed = [...(css('style.css') + css('mobile.css')).matchAll(/([^\n{}]*\.usage-ctx b)\{[^}]*width:var\(--usage-w-pct\)/g)].map(m => m[1])
  assert.equal(fixed.length, 2, '固定寬度的規則：寬版、窄版各一條')
  for (const sel of fixed) assert.ok(weight('.usage-item.usage-ctx.is-used b') > weight(sel), sel)
})
