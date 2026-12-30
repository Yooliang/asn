import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'

function setup(answers, taken = new Set()) {
  const ids = [], opened = []
  const rooms = new Set()
  const invoke = async (cmd, { action, body }) => {
    assert.equal(`${cmd} ${action}`, 'relay_group group_create')
    ids.push(body.id)
    const answer = answers.shift()
    if (answer === 'down') throw new Error('group_create 連線失敗：x')
    if (rooms.has(body.id) || taken.delete('first')) throw new Error('group_create HTTP 409 id_taken')
    rooms.add(body.id)
    if (answer === 'lost') throw new Error('group_create 連線失敗：x')
    return { id: body.id }
  }
  const flow = createGroupFlow({ api: createGroupApi(invoke), copy: async () => {}, openRoom: id => opened.push(id), refreshRooms: async () => {}, getFriends: () => [], getRoom: () => null, logOf: () => [] })
  return { flow, ids, opened, rooms }
}
const press = async (t, name = '財務小組') => { t.flow.state.name = name; await t.flow.submitCreate() }

test('建好了但回應沒傳回來：再按一次打開建好的那一個，不會多一個', async () => {
  const t = setup(['lost', 'ok'])
  t.flow.openCreate()
  await press(t)
  assert.match(t.flow.state.error, /網路/)
  assert.equal(t.flow.state.view, 'create')
  await press(t)
  assert.equal(t.rooms.size, 1)
  assert.deepEqual(t.opened, [...t.rooms])
  assert.equal(t.flow.state.view, '')
})

test('真的沒做到：再按一次建好一個，用的是同一個編號', async () => {
  const t = setup(['down', 'ok'])
  t.flow.openCreate()
  await press(t)
  await press(t)
  assert.equal(new Set(t.ids).size, 1)
  assert.match(t.ids[0], /^g[0-9a-f]{12}$/)
  assert.deepEqual(t.opened, [t.ids[0]])
})

test('重新打開框就是新的群組', async () => {
  const t = setup(['ok', 'ok'])
  t.flow.openCreate(); await press(t)
  t.flow.openCreate(); await press(t)
  assert.equal(t.rooms.size, 2)
})

test('第一次就說編號有人用了：不打開別人的，換一個編號再試就好', async () => {
  const t = setup(['ok', 'ok'], new Set(['first']))
  t.flow.openCreate()
  await press(t)
  assert.deepEqual(t.opened, [])
  assert.match(t.flow.state.error, /再試一次/)
  await press(t)
  assert.notEqual(t.ids[0], t.ids[1])
  assert.deepEqual(t.opened, [t.ids[1]])
})

test('退出好了但回應沒傳回來：再按一次就關掉框、名單重抓，不說「你不在這個群組裡」', async () => {
  const answers = ['連線失敗：x', 'HTTP 409 host_must_transfer', 'HTTP 403 not_member']
  let refreshed = 0
  const invoke = async (_, { action }) => { if (action === 'group_note_list') return { notes: [] }; throw new Error(`${action} ${answers.shift()}`) }
  const flow = createGroupFlow({ api: createGroupApi(invoke), copy: async () => {}, openRoom: () => {}, refreshRooms: async () => { refreshed++ }, getFriends: () => [], getRoom: () => ({ id: 'g1', name: '群', members: [] }), logOf: () => [] })
  flow.openManage('g1')
  await flow.leave()
  assert.match(flow.state.error, /網路/)
  await flow.leave()
  assert.match(flow.state.error, /主持人/)
  assert.equal(flow.state.view, 'manage')
  await flow.leave()
  assert.equal(flow.state.view, '')
  assert.equal(refreshed, 1)
})
