import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'
import { handoverDue } from '../../ui/lib/account/context-usage.mjs'
import { HANDOVER_CARD_TEXT } from '../../ui/parts/handover-card.mjs'
import { OP_LABEL } from '../../ui/lib/partner/partner-ops.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const settle = async m => { for (let i = 0; i < 6; i++) await m.nextTick() }
const friend = (extra = {}) => ({ id: 'M1/p1', node: 'M1', agent: 'a1', nick: '夥伴一', engine: 'claude', status: 'idle', partnerId: 'p_' + '1'.repeat(20), contextPct: 92, usage: { compact: null, compactLimit: null }, ...extra })
const ASK = { title: '夥伴一 等你選擇', tone: 'warn', headLine: '', open: '', see: '' }

async function pane(props = {}) {
  const calls = []
  let P = null
  const m = mountComponent(ChatPane, V => (P = V.reactive({ friend: friend(), log: [], noBar: true, phone: true, active: true, handover: (f, e) => calls.push([f.id, e?.type]), ...props })))
  await settle(m)
  const card = () => m.find('.asn-handover')
  const set = async patch => { Object.assign(P, patch); await settle(m) }
  return { m, card, set, calls, P }
}

test('#5501 第二片：達標、在線、沒有詢問框，對話最下面有換班接手卡片，按鈕字是選單那個「換班接手」', async () => {
  const p = await pane()
  try {
    assert.ok(p.card(), '要有卡片')
    assert.equal(p.m.find('.asn-handover button').textContent.trim(), OP_LABEL.handover)
    assert.equal(p.m.find('.asn-handover h3').textContent.trim(), HANDOVER_CARD_TEXT.title)
  } finally { p.m.unmount() }
})

test('#5501 第二片：降回門檻、離線（沒有用量）、有詢問框、沒有換班出口，都沒有卡片；用量再升上去又出現', async () => {
  const p = await pane({ friend: friend({ contextPct: 79 }) })
  try {
    assert.equal(p.card(), null, '降回門檻')
    await p.set({ friend: friend({ contextPct: null, status: 'offline' }) })
    assert.equal(p.card(), null, '離線')
    await p.set({ friend: friend(), askBox: ASK })
    assert.equal(p.card(), null, '有詢問框先答問題')
    await p.set({ askBox: null, handover: null })
    assert.equal(p.card(), null, '沒有換班出口（分開的對話視窗）不畫死按鈕')
    await p.set({ handover: () => {} })
    assert.ok(p.card(), '條件回來又出現')
  } finally { p.m.unmount() }
})

test('#5501 第二片：有設壓縮上限時照 context-usage 的規則（再壓一次到上限且達 80% 才算）', async () => {
  assert.equal(handoverDue(friend({ usage: { compact: 1, compactLimit: 5 } })), false)
  assert.equal(handoverDue(friend({ usage: { compact: 4, compactLimit: 5 } })), true)
  assert.equal(handoverDue(friend({ usage: { compact: 4, compactLimit: 5 }, contextPct: 79 })), false)
  assert.equal(handoverDue(friend({ room: true })), false)
  const p = await pane({ friend: friend({ usage: { compact: 1, compactLimit: 5 } }) })
  try { assert.equal(p.card(), null) } finally { p.m.unmount() }
})

test('#5501 第二片：按下按鈕走換班接手出口（帶那位夥伴）；進行中按鈕變灰、顯示進行中；完成後恢復', async () => {
  const p = await pane()
  try {
    await p.m.trigger(p.m.find('.asn-handover button'), 'click')
    assert.deepEqual(p.calls, [['M1/p1', 'click']])
    await p.set({ opNote: { phase: 'working', done: false, text: '夥伴一：正在處理…' } })
    const btn = p.m.find('.asn-handover button')
    assert.equal(btn.disabled, true)
    assert.equal(btn.textContent.trim(), HANDOVER_CARD_TEXT.busy)
    await p.m.trigger(btn, 'click')
    assert.equal(p.calls.length, 1, '進行中不能再按')
    await p.set({ opNote: { phase: 'failed', done: true, text: '夥伴一：沒有成功' } })
    assert.equal(p.m.find('.asn-handover button').disabled, false)
  } finally { p.m.unmount() }
})

test('#5501 第二片：換班完成（用量歸零）卡片自己消失', async () => {
  const p = await pane()
  try {
    assert.ok(p.card())
    await p.set({ friend: friend({ contextPct: 3 }) })
    assert.equal(p.card(), null)
  } finally { p.m.unmount() }
})
