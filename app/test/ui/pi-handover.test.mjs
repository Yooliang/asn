import test from 'node:test'
import assert from 'node:assert/strict'
import { buildOpRequest, menuItems, opFormError, opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { opDialogText } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'

const machines = machinesByNode({ machines: [{ node: 'H', launcher: { profiles: [{ id: 'pi' }], cwd_allow: ['D:/x'] }, online: true }] })
const ctx = { machines, loaded: true, signedIn: true, asn: {} }
const pi = (over = {}) => ({ id: 'H/小丙', partnerId: 'p_00000000000000000003', node: 'H', agent: '小丙', nick: '小丙', engine: 'pi', status: 'idle', ...over })
const item = friend => menuItems(friend, ctx).find(i => i.key === 'handover')
const done = result => opProgressView({ op: 'handover', status: 'ok', result }, { op: 'handover' })

test('pi 視窗：在線可以換班接手，送出去照夥伴代號；離線說明原因', () => {
  assert.deepEqual([item(pi()).ok, item(pi()).label], [true, '換班接手'])
  assert.equal(opFormError(pi(), 'handover', { note: '先做甲' }, item(pi())), '')
  assert.deepEqual(buildOpRequest(pi(), 'handover', { note: '先做甲' }), { node: 'H', op: 'handover', partner_id: 'p_00000000000000000003', note: '先做甲' })
  assert.deepEqual([item(pi({ status: 'offline' })).ok, item(pi({ status: 'offline' })).reason], [false, '這個 pi 視窗已離線，現在不能「換班接手」'])
})

test('pi 換班前先講清楚哪些不會帶過去；Claude 的說明不變', () => {
  const points = engine => opDialogText('handover', '小丙', '', engine).points
  assert.ok(points('pi').some(p => p.includes('參數不會帶過去')))
  assert.ok(!points('claude').some(p => p.includes('參數不會帶過去')))
})

test('pi 換班的結果：沒帶過去的參數有幾個講得出來，沒有就不提', () => {
  const base = { engine: 'pi', model: 'minimax/MiniMax-M3.1', model_basis: 'record', handoff_path: '/h/a.md', handoff_done: true }
  assert.equal(done({ ...base, dropped_args: ['--thinking', '--api-key'] }).text, '已換班，新視窗接手了，有 2 個啟動參數沒帶過去')
  assert.equal(done({ ...base, dropped_args: [] }).text, '已換班，新視窗接手了')
  assert.equal(done({ ...base, dropped_args: null, kept_terminal: true }).text, '已換班，新視窗接手了，它原本的啟動參數讀不到，沒帶過去')
  assert.equal(done({ ...base, dropped_args: null, kept_terminal: false }).text, '已換班，新視窗接手了')
  assert.ok(done(base).log.some(l => l.includes('minimax/MiniMax-M3.1')))
})
