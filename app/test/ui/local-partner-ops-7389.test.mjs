import { test } from 'node:test'
import assert from 'node:assert/strict'
import { REASON, menuItems } from '../../ui/lib/partner/partner-ops.mjs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'

const friend = (node, extra = {}) => ({ id: `${node}/p1`, node, partnerId: 'p_1234567890abcdef', agent: '小文', nick: '小文', status: 'online', engine: 'claude', kind: 'claude', device: '這台', ...extra })
const closedCtx = { machines: { H: { online: true, launcher: null, launch_closed_reason: '到那台的 設定 → 安全性，勾「允許我的其他設備替你的電腦開新夥伴」' }, C: { online: true, launcher: null } }, loaded: true, signedIn: true }
const item = (f, ctx, key) => menuItems(f, ctx).find(i => i.key === key)

test('_7389_開關關著_這台自己的夥伴改名關閉換班能按_別台照舊反灰', () => {
  const ctx = { ...closedCtx, selfNode: 'H', localOps: true }
  for (const key of ['rename', 'close', 'handover']) assert.deepEqual([item(friend('H'), ctx, key).ok, item(friend('H'), ctx, key).reason], [true, ''], key)
  for (const key of ['rename', 'close', 'handover']) assert.equal(item(friend('C'), ctx, key).ok, false, key)
  assert.match(item(friend('C'), ctx, 'rename').reason, /允許我的其他設備/)
})

test('_7389_開關關著_這台離線夥伴能喚醒_手機照舊反灰', () => {
  const off = friend('H', { status: 'offline' })
  assert.equal(item(off, { ...closedCtx, selfNode: 'H', localOps: true }, 'resume').ok, true)
  const phone = item(off, { ...closedCtx, selfNode: 'PHONE', localOps: false }, 'resume')
  assert.equal(phone.ok, false)
  assert.match(phone.reason, /允許我的其他設備/)
})

test('_7389_斷網查不到設定_這台改名關閉照樣能按_沒有本機出口就不放行', () => {
  const ctx = { machines: {}, loaded: false, signedIn: null, checking: false, loadError: '連不上', selfNode: 'H', localOps: true }
  for (const key of ['rename', 'close', 'handover']) assert.equal(item(friend('H'), ctx, key).ok, true, key)
  assert.equal(item(friend('H', { status: 'offline' }), ctx, 'resume').ok, true)
  const noLocal = { ...ctx, localOps: false }
  assert.equal(item(friend('H'), noLocal, 'rename').ok, false)
  assert.equal(item(friend('H'), { ...closedCtx, selfNode: 'H' }, 'rename').ok, false, '沒宣告本機出口不放行')
})

test('_7389_本機只放四項_切換模型與詳情照舊看登入與開關', () => {
  const ctx = { ...closedCtx, selfNode: 'H', localOps: true, signedIn: false }
  assert.equal(item(friend('H'), ctx, 'model').reason, REASON.needLogin)
  assert.equal(item(friend('H'), ctx, 'info').reason, REASON.needLogin)
  assert.equal(item(friend('H'), ctx, 'rename').ok, true)
})

test('_7389_送出走本機_不打後台_進度階段照樣顯示', async () => {
  const sent = []
  const rows = [
    { id: 'local-1-0', op: 'handover', status: 'taken', detail: 'stage:handoff' },
    { id: 'local-1-0', op: 'handover', status: 'ok', detail: '', result: { handoff_path: '交接/檔.md', handoff_done: true } },
  ]
  const api = {
    partnerOpLocal: async body => { sent.push(body); return { id: 'local-1-0' } },
    partnerOpLocalStatus: async () => rows.shift(),
    partnerOp: async () => { throw new Error('不該打後台') },
    partnerOps: async () => { throw new Error('不該查後台') },
  }
  const views = []
  const v = await runPartnerOp(api, friend('H'), 'handover', { note: '接著做' }, { selfNode: 'H', sleep: async () => {}, onUpdate: x => views.push(x) })
  assert.deepEqual(sent, [{ node: 'H', op: 'handover', partner_id: 'p_1234567890abcdef', note: '接著做', name: '小文' }])
  assert.ok(views.some(x => /請前任寫交接/.test(x.text)), views.map(x => x.text).join('／'))
  assert.equal(v.phase, 'done')
  assert.match(v.text, /已換班/)
})

test('_7389_別台送出照舊打後台', async () => {
  const sent = []
  const api = {
    partnerOpLocal: async () => { throw new Error('不該走本機') },
    partnerOpLocalStatus: async () => { throw new Error('不該查本機') },
    partnerOp: async body => { sent.push(body); return { id: 'op-1' } },
    partnerOps: async () => ({ ops: [{ id: 'op-1', status: 'ok', detail: '', result: {} }] }),
  }
  const v = await runPartnerOp(api, friend('C'), 'close', {}, { selfNode: 'H', sleep: async () => {} })
  assert.equal(sent.length, 1)
  assert.equal(v.phase, 'done')
})
