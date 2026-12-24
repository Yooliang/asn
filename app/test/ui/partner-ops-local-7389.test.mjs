import { test } from 'node:test'
import assert from 'node:assert/strict'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { initialOpsCtx, menuItems, REASON } from '../../ui/lib/partner/partner-ops.mjs'
import { headCallView } from '../../ui/lib/call/head-call.mjs'
import { stopPlan } from '../../ui/lib/tasks/task-manager.mjs'

const HERE = 'n-here'
const OTHER = 'n-other'
const pid = n => `p_${String(n).repeat(20).slice(0, 20)}`
const partner = (node, extra = {}) => ({ id: `${node}/小文`, node, agent: '小文', nick: '小文', engine: 'claude', status: 'idle', partnerId: pid(1), ...extra })
const machines = machinesByNode({ machines: [{ node: HERE, launcher: null, online: true }, { node: OTHER, launcher: null, online: true }] })
const switchOff = { machines, loaded: true, signedIn: true, selfNode: HERE }
const item = (f, ctx, key) => menuItems(f, ctx).find(i => i.key === key)
const usable = (f, ctx) => menuItems(f, ctx).filter(i => i.ok).map(i => i.key)

test('_7389_開關關著_這台的夥伴改名關閉換班切換都能按_別台的照舊反灰', () => {
  assert.deepEqual(usable(partner(HERE), switchOff), ['info', 'rename', 'model', 'close', 'handover'])
  assert.deepEqual(usable(partner(OTHER), switchOff), ['info'])
  assert.equal(item(partner(OTHER), switchOff, 'close').reason, REASON.closed)
})

test('_7389_開關關著_這台關掉的夥伴能喚醒_標題列與選單一致_別台的照舊', () => {
  const closed = f => ({ ...f, status: 'offline' })
  for (const engine of ['claude', 'pi']) {
    const f = closed(partner(HERE, { engine }))
    assert.deepEqual(usable(f, switchOff), ['resume'], engine)
    assert.equal(headCallView(f, switchOff).kind, 'wake', engine)
  }
  assert.equal(item(closed(partner(OTHER)), switchOff, 'resume').reason, REASON.closed)
})

test('_7389_連不上網路_查不到電腦設定與登入_這台的夥伴照樣能管', () => {
  const down = { ...initialOpsCtx(), checking: false, authError: '連不上', loadError: '連不上', selfNode: HERE }
  assert.deepEqual(usable(partner(HERE), down), ['info', 'rename', 'model', 'close', 'handover'])
  assert.deepEqual(usable(partner(OTHER), down), [])
})

test('_7389_這台的夥伴本來就做不到的事照舊說原因', () => {
  assert.equal(item(partner(HERE), switchOff, 'resume').reason, REASON.alreadyOnline)
  assert.equal(item(partner(HERE, { cloudNode: true }), switchOff, 'close').reason, REASON.cloud)
  assert.ok(item(partner(HERE, { partnerId: '' }), switchOff, 'close').reason.includes('還沒和後台對上號'))
  assert.equal(item(partner(HERE, { engine: 'gemini', status: 'stopped' }), switchOff, 'close').ok, false)
})

test('_7389_還不知道自己是哪一台時_不把任何夥伴當成這台的', () => {
  for (const selfNode of ['', undefined, null]) assert.deepEqual(usable(partner(HERE), { ...switchOff, selfNode }), ['info'])
  assert.deepEqual(usable(partner(''), { ...switchOff, selfNode: '' }), [])
})

test('_7389_工作管理員停止這台的夥伴_不看開關', () => {
  const f = partner(HERE)
  const row = { kind: 'claude', name: '小文', partner_id: f.partnerId, by_asn: true, pid: 10 }
  const plan = stopPlan(row, { friends: [f], selfNode: HERE, ops: switchOff })
  assert.deepEqual([plan.path, plan.ok], ['close', true], JSON.stringify(plan))
})
