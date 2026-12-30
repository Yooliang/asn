import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const HOST = { key: '~u:me', name: '甲', label: '甲', member_kind: 'human', role: 'owner', mine: true }
const GUEST = { key: 'x:26a98925-430e-41ad-8a91-cafa64fa1e56', name: '乙', label: '乙', member_kind: 'human', role: 'member', mine: false }

function setup() {
  const room = { v: { id: 'g1', name: '群', is_host: true, members: [HOST] } }
  const flow = createGroupFlow({ api: { rename: async () => {}, aiAdd: async () => {} }, copy: async () => {}, openRoom: () => {}, refreshRooms: async () => {}, getFriends: () => [], getRoom: id => (room.v?.id === id ? room.v : null), logOf: () => [] })
  const change = next => { room.v = next && { ...room.v, ...next }; flow.syncManage() }
  return { flow, change, labels: () => flow.state.members.map(m => m.label) }
}

test('成員與設定開著時有人加入、離開：名單跟著變', () => {
  const t = setup()
  t.flow.openManage('g1')
  assert.deepEqual(t.labels(), ['甲'])
  t.change({ members: [HOST, GUEST] })
  assert.deepEqual(t.labels(), ['甲', '乙'])
  t.flow.askRemove(GUEST.key)
  t.change({ members: [HOST] })
  assert.deepEqual(t.labels(), ['甲'])
  assert.equal(t.flow.state.removing, '', '正要移出的人自己走了：不再問')
})

test('別的設備改了群組名稱：沒打字就跟著變，正在打的字留著', () => {
  const t = setup()
  t.flow.openManage('g1')
  t.change({ name: '新群' })
  assert.equal(t.flow.state.newName, '新群')
  t.flow.state.newName = '我正在打'
  t.change({ name: '又改了' })
  assert.equal(t.flow.state.roomName, '又改了')
  assert.equal(t.flow.state.newName, '我正在打')
})

test('自己改完名、清單還沒跟上：名單更新或帶夥伴進來都不退回舊名；清單跟上後照清單', async () => {
  const t = setup()
  t.flow.openManage('g1')
  t.flow.state.newName = '新名字'
  await t.flow.rename()
  t.change({ members: [HOST, GUEST] })
  assert.deepEqual([t.flow.state.roomName, t.flow.state.newName], ['新名字', '新名字'])
  await t.flow.addAi('n1~p01')
  assert.equal(t.flow.state.roomName, '新名字')
  t.change({ name: '新名字' })
  t.change({ name: '別人又改' })
  assert.deepEqual([t.flow.state.roomName, t.flow.state.newName], ['別人又改', '別人又改'])
  t.flow.openManage('g1')
  assert.equal(t.flow.state.roomName, '別人又改')
})

test('自己被移出群組：對話框關掉；別的對話框、正在送出時不動', () => {
  const t = setup()
  t.flow.openManage('g1')
  t.flow.state.busy = true
  t.change(null)
  assert.equal(t.flow.state.view, 'manage')
  t.flow.state.busy = false
  t.flow.syncManage()
  assert.equal(t.flow.state.view, '')
  t.flow.openCreate()
  t.flow.state.name = '打到一半'
  t.flow.syncManage()
  assert.equal(t.flow.state.view, 'create')
  assert.equal(t.flow.state.name, '打到一半')
})

test('群組清單一變就更新開著的成員與設定', () => {
  assert.match(jsSource('ui/pages/list/chat-open.mjs'), /watch\(\(\) => \[hub\.raw\(groupFlow\.state\.roomId\), friends\.value\], \(\) => groupFlow\.syncManage\(\)\)/)
})
