import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { COLLAB_POLL_MS, COLLAB_TEXT } from '../../ui/lib/rooms/collab.mjs'
import { AsnCollabPanel } from '../../ui/parts/collab-panel.mjs'
import { mountComponent } from '../helpers/render.mjs'

const row = (n, name) => ({ member: `x:00000000-0000-4000-8000-00000000000${n}`, name, ai_name: '財務', partner_id: 'p_00000000000000000001', ask: 2, exec: 0, empty: ['exec'], empty_at: '2026-12-22T11:50:00Z', room: 'g1' })
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
async function opened(t, back = { rows: [] }) {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const scr = { on: true, fn: null }
  const screen = { visible: () => scr.on, refresh: async () => {}, onVisibility: f => { scr.fn = f; return () => { scr.fn = null } } }
  const calls = []
  const api = { act: async a => {
    calls.push(a)
    if (back.fail) throw new Error('group_unavailable')
    if (back.gate) await back.gate
    return { defaults: back.defaults ?? { ask: 10, exec: 3 }, rows: back.rows }
  } }
  const m = mountComponent(AsnCollabPanel, { api, screen })
  await settle(m)
  const minute = async () => { t.mock.timers.tick(COLLAB_POLL_MS); await settle(m) }
  return { m, back, calls, scr, minute, names: () => m.findAll('.launch-cwd-path b').map(e => e.textContent) }
}
const has = (m, s) => m.find('.collab-set').textContent.includes(s)

test('#7564：開著時有人用完卡片，一分鐘內出現在清單上', async t => {
  const p = await opened(t)
  try {
    assert.ok(has(p.m, COLLAB_TEXT.noneEmpty))
    p.back.rows = [row(1, '王小姐')]
    await p.minute()
    assert.deepEqual(p.names(), ['王小姐 · 問「財務」'])
  } finally { p.m.unmount() }
})

test('#7564：看不到這一頁時不讀，回來立刻補；離開這一頁就不再讀', async t => {
  const p = await opened(t)
  p.scr.on = false
  await p.minute()
  await p.minute()
  assert.equal(p.calls.length, 1)
  p.scr.on = true
  p.scr.fn()
  await settle(p.m)
  assert.equal(p.calls.length, 2)
  p.m.unmount()
  t.mock.timers.tick(COLLAB_POLL_MS * 3)
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual([p.calls.length, p.scr.fn], [2, null])
})

test('#7564：打開時讀不到有「重試」；沒按，讀到了也自己恢復', async t => {
  const p = await opened(t, { rows: [row(1, '王小姐')], fail: true })
  try {
    assert.ok(has(p.m, COLLAB_TEXT.readFailed))
    const retry = p.m.findByText('重試')
    assert.ok(retry)
    await p.m.trigger(retry, 'click')
    await settle(p.m)
    assert.equal(p.calls.length, 2)
    assert.ok(has(p.m, COLLAB_TEXT.readFailed))
    p.back.fail = false
    await p.minute()
    assert.ok(!has(p.m, COLLAB_TEXT.readFailed))
    assert.deepEqual(p.names(), ['王小姐 · 問「財務」'])
  } finally { p.m.unmount() }
})

test('#7564：重讀失敗時保留原本的清單，不跳紅字', async t => {
  const p = await opened(t, { rows: [row(1, '王小姐')] })
  try {
    p.back.fail = true
    await p.minute()
    assert.deepEqual(p.names(), ['王小姐 · 問「財務」'])
    assert.ok(!has(p.m, COLLAB_TEXT.readFailed) && !has(p.m, COLLAB_TEXT.refreshFailed))
    assert.equal(p.m.findAll('.k-fail').length, 0)
  } finally { p.m.unmount() }
})

test('#7564：重讀不動到正在改的預設張數', async t => {
  const p = await opened(t)
  try {
    const ask = () => p.m.findAll('.collab-defaults input')[0]
    ask().value = '20'
    await p.m.trigger(ask(), 'change')
    p.back.defaults = { ask: 7, exec: 7 }
    await p.minute()
    assert.equal(ask().value, '20')
  } finally { p.m.unmount() }
})

test('#7564：正在幫人補卡時不換清單，剛送出去的那一次重讀也不套用', async t => {
  const p = await opened(t, { rows: [row(1, '王小姐')] })
  try {
    let open
    p.back.gate = new Promise(r => { open = r })
    t.mock.timers.tick(COLLAB_POLL_MS)
    await settle(p.m)
    assert.equal(p.calls.length, 2)
    await p.m.trigger(p.m.find('.launch-cwd-list .asn-btn'), 'click')
    p.back.rows = [row(2, '林經理')]
    open()
    await settle(p.m)
    assert.deepEqual(p.names(), ['王小姐 · 問「財務」'])
    p.back.gate = null
    await p.minute()
    assert.equal(p.calls.length, 2)
    assert.deepEqual(p.names(), ['王小姐 · 問「財務」'])
  } finally { p.m.unmount() }
})

test('#7564：設定頁把「這一頁看不看得到」交給協作頁', () => {
  const src = fs.readFileSync(new URL('../../ui/lib/settings/settings-panel.mjs', import.meta.url), 'utf8')
  assert.match(src, /<asn-collab-panel v-if="hostReady\(\)" :screen="screen"><\/asn-collab-panel>/)
})
