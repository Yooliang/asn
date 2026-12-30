import test from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { pageTabs } from '../../ui/lib/roster/dims.mjs'
import { launchDeviceRows } from '../../ui/lib/partner/partner-launch-ui.mjs'

const pc = (id, name, online = true) => ({ id, name, agents: [{ name: `${id}夥伴`, partner_id: 'p_' + id.repeat(20), status: 'idle', online, engine: 'claude' }] })

async function shown(members, extra = {}) {
  const core = new AsnCore({
    transport: { list: async () => ({ members }), inbox: async () => ({ messages: [] }), ack: async () => {}, send: async () => ({}), readSync: async () => ({ marks: {} }), sentStatus: async () => [] },
    store: { load: async () => null, save: async () => {} }, selfNode: 'c', windowName: '這台',
  })
  await core.refreshRoster()
  await core.stop()
  const s = core.snapshot()
  const opt = { selfNode: s.selfNode, nodeNames: s.nodeNames, nodeOrder: s.nodeOrder, ...extra }
  const names = keys => keys.map(k => members.find(m => m.id === k).name || k)
  return { tabs: names(pageTabs(s.friends, 'device', opt).all.map(t => t.key)), page: names(launchDeviceRows(s.friends, { ...opt, withMembers: true }).map(d => d.key)) }
}

test('左邊設備頁籤和設備頁照名字排，2 在 10 前面；這台照舊第一、離線的照舊在後', async () => {
  const got = await shown([pc('a', '電腦10'), pc('b', '電腦2'), pc('c', '這台'), pc('d', '電腦1'), pc('e', '筆電', false), pc('f', '工作機', false)])
  const want = ['這台', '電腦1', '電腦2', '電腦10', '工作機', '筆電']
  assert.deepEqual(got, { tabs: want, page: want })
})

test('自己拖過的順序照舊；沒有名字的設備排在有名字的後面', async () => {
  const members = [pc('a', ''), pc('b', '電腦2'), pc('c', '這台'), pc('d', '電腦1')]
  assert.deepEqual((await shown(members)).page, ['這台', '電腦1', '電腦2', 'a'])
  assert.deepEqual((await shown(members, { deviceOrder: ['b', 'd'] })).page, ['這台', '電腦2', '電腦1', 'a'])
})
