import test from 'node:test'
import assert from 'node:assert/strict'
import { buildOpRequest, menuItems, opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { opDialogText } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { buildPartnerMenu } from '../../ui/lib/partner/partner-menu.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'

const machines = machinesByNode({ machines: [{ node: 'H', launcher: { profiles: [{ id: 'pi' }], cwd_allow: ['D:/x'] }, online: true }] })
const ctx = { machines, loaded: true, signedIn: true, asn: {} }
const pi = (over = {}) => ({ id: 'H/小丙', partnerId: 'p_00000000000000000003', node: 'H', agent: '小丙', nick: '小丙', engine: 'pi', status: 'idle', ...over })
const item = friend => menuItems(friend, ctx).find(i => i.key === 'new_chat')

test('pi 視窗可以開新對話：送夥伴代號；離線、剛開還沒代號的說明原因', () => {
  assert.equal(item(pi()).ok, true)
  assert.deepEqual(buildOpRequest(pi(), 'new_chat', {}), { node: 'H', op: 'new_chat', partner_id: 'p_00000000000000000003' })
  assert.equal(item(pi({ status: 'offline' })).reason, '這個 pi 視窗已離線，現在不能「開新對話」')
  const young = item(pi({ partnerId: '' }))
  assert.equal(young.ok, false)
  assert.ok(young.reason)
})

test('自己在終端機開、還沒接手的 pi 不列開新對話', () => {
  const rows = buildPartnerMenu(pi({ partnerId: '', kind: 'process', process: true, pid: 5 }), ctx, 'phone')
  assert.ok(!rows.some(r => r.key === 'new_chat' && r.ok))
})

test('確認框說會關掉再開、新的知道舊紀錄在哪；做完說已開新對話', () => {
  const box = opDialogText('new_chat', '小丙', '', 'pi')
  assert.equal(box.ok, '開新對話')
  assert.ok(box.points.some(p => p.includes('視窗會關掉再開一個新的')))
  assert.ok(!box.points.some(p => p.includes('收發室記的往來記錄')))
  assert.match(opProgressView({ op: 'new_chat', status: 'ok', result: { engine: 'pi' } }, { op: 'new_chat' }).text, /已開新對話/)
})
