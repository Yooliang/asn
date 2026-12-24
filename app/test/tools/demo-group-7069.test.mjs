import test from 'node:test'
import assert from 'node:assert/strict'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { DEMO_CARDS, DEMO_CHATS, DEMO_NAME_TAKEN, DEMO_SELF, demoBackend } from '../../../site_demo/lib/demo-backend.mjs'
import { demoCore } from '../helpers/demo-home.mjs'

const demoGroups = async () => {
  const { core, invoke } = await demoCore()
  const api = createGroupApi(invoke), opened = []
  const hub = createRoomHub({ invoke, groupApi: api, selfNode: 'P', windowName: '測試機' })
  const flow = createGroupFlow({ api, copy: async () => {}, openRoom: id => opened.push(id), refreshRooms: () => hub.refresh(), getFriends: () => [...core.friends.values()], getRoom: id => hub.raw(id), logOf: () => [] })
  const create = async (name, picks) => {
    flow.openCreate()
    flow.state.name = name
    for (const label of picks) flow.togglePick(flow.state.choices.find(c => c.label === label).key)
    await flow.submitCreate()
    return opened.at(-1)
  }
  return { hub, flow, create }
}

test('#7069 示範站建立群組：打開新群組，成員有我和勾選的夥伴，列在對話清單', async () => {
  const { hub, flow, create } = await demoGroups()
  const id = await create('週報小組', ['審稿', 'demo'])
  assert.equal(flow.state.error, '')
  assert.ok(id)
  assert.equal(hub.rowOf(id).name, '週報小組')
  assert.deepEqual(hub.raw(id).members.map(m => m.name), ['我', '審稿', 'demo'])
})

test('#7069 示範站群組發言：訊息留在群組裡、回覆帶得到原訊息，另一個群組看不到', async () => {
  const { hub, create } = await demoGroups()
  const a = await create('甲', ['demo']), b = await create('乙', [])
  await hub.open(a)
  assert.equal(await hub.post(a, '大家早'), true)
  assert.equal(await hub.post(a, '這則是回覆', { replySeq: 1 }), true)
  const log = hub.view(a)
  assert.deepEqual(log.map(m => [m.k, m.text]), [['me', '大家早'], ['me', '這則是回覆']])
  assert.match(JSON.stringify(log[1]), /大家早/)
  await hub.open(b)
  assert.deepEqual(hub.view(b), [])
  assert.equal(hub.st.note, '')
})

test('#7069 示範站群組成員與設定：改名、帶夥伴進來、移出、退出都看得到結果', async () => {
  const { hub, flow, create } = await demoGroups()
  const id = await create('舊名字', ['demo'])
  flow.openManage(id)
  flow.state.newName = '新名字'
  await flow.rename()
  assert.equal(flow.state.roomName, '新名字')
  await flow.addAi(flow.state.addable.find(a => a.label === '審稿').key)
  assert.deepEqual(flow.state.members.map(m => m.label), ['我', 'demo', '審稿'])
  await flow.removeAi(flow.state.members.find(m => m.label === 'demo').ref)
  assert.deepEqual(flow.state.members.map(m => m.label), ['我', '審稿'])
  await flow.leave()
  assert.equal(flow.state.error, '')
  assert.equal(hub.raw(id), null)
})

test('#7069 示範站不做的群組動作（邀請連結）：說得出沒成功，不露英文', async () => {
  const { hub, flow, create } = await demoGroups()
  const id = await create('週報小組', [])
  await flow.openInvite({ type: 'room', room: hub.raw(id) })
  await flow.confirmInvite()
  assert.notEqual(flow.state.error, '')
  assert.doesNotMatch(flow.state.error, /[A-Za-z_]{4,}/)
})

test('#7069 示範站：不是在示範站建的群組，讀、寫、改名都照原本的假資料；群組裡沒有的成員不會出錯', async () => {
  const asked = []
  const next = async (cmd, args) => { asked.push([cmd, args]); return { from: 'base' } }
  const backend = demoBackend({ chats: DEMO_CHATS, cards: DEMO_CARDS, self: DEMO_SELF, nameTaken: DEMO_NAME_TAKEN })
  const others = [['relay_room_read', { room: 'other', since: 0 }], ['relay_room_post', { body: { room: 'other', body: '早' } }], ['relay_group', { action: 'group_rename', body: { room: 'other', name: '新' } }]]
  for (const [cmd, args] of others) assert.deepEqual(await backend(cmd, args, next), { from: 'base' })
  assert.deepEqual(asked, others)
  const { id } = await backend('relay_group', { action: 'group_create', body: { name: '週報', ai: [] } }, next)
  assert.deepEqual(await backend('relay_group', { action: 'group_allow_others', body: { room: id, key: 'nobody', allow: true } }, next), { ok: true })
  assert.equal(asked.length, others.length)
})
