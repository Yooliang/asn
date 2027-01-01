import test from 'node:test'
import assert from 'node:assert/strict'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { createRoomLeftWatch } from '../../ui/lib/rooms/room-left.mjs'

const CUT = 'error sending request for url (https://x): connection closed before message completed'
const ME = { key: '~u:me', name: '小明', label: '小明', member_kind: 'human', role: 'member', mine: true }
const BOT = { key: 'n1~p01', name: 'p01', label: 'p01', display_label: 'p01', member_kind: 'ai', kind: 'window', mine: true }

async function world() {
  const w = { cut: '', stuck: false, said: [], rooms: { g1: [ME, BOT] }, left: [] }
  const done = (act, change, missing) => async (...a) => {
    const r = change(...a)
    if (w.cut === act) { w.cut = ''; throw new Error(CUT) }
    if (r === false) throw new Error(`relay_group ${act} HTTP 404 ${missing}`)
    return { ok: true }
  }
  w.kick = id => { delete w.rooms[id]; w.left = [{ id, name: '專案' }] }
  const watch = createRoomLeftWatch({ gone: x => { if (!x.here) w.said.push(x.name) } })
  w.api = watch.api({
    leave: done('leave', id => (w.rooms[id] ? w.kick(id) : false), 'not_member'),
    aiRemove: done('aiRemove', (id, key) => { const had = w.rooms[id].some(m => m.key === key); if (!w.stuck) w.rooms[id] = w.rooms[id].filter(m => m.key !== key); return had && !w.stuck ? undefined : false }, 'not_found'),
    noteList: async () => ({ notes: [] }),
  })
  w.hub = createRoomHub({ invoke: async () => null, groupApi: w.api, selfNode: 'n9', windowName: 'w', onRooms: r => watch.note(r),
    roomApi: { rooms: async () => ({ rooms: Object.entries(w.rooms).map(([id, members]) => ({ id, name: '專案', last_seq: 1, members: [...members], mine: [] })), left_rooms: w.left }) } })
  w.flow = createGroupFlow({ api: w.api, copy: async () => {}, openRoom: () => {}, refreshRooms: () => w.hub.refresh(), getFriends: () => [], getRoom: id => w.hub.raw(id), hasRoom: id => w.hub.raw(id) !== null, logOf: () => [] })
  await w.hub.refresh()
  await w.flow.openManage('g1')
  return w
}

test('#8514 自己按退出、回應斷掉：再按一次或等清單更新，都不說被移出', async () => {
  const w = await world()
  w.cut = 'leave'
  await w.flow.leave()
  assert.notEqual(w.flow.state.error, '')
  await w.flow.leave()
  assert.deepEqual([w.flow.state.view, w.said], ['', []])
  const quiet = await world()
  quiet.cut = 'leave'
  await quiet.flow.leave()
  await quiet.hub.refresh()
  assert.deepEqual(quiet.said, [])
})

test('#8514 退出沒成功、之後才被別人移出：照樣說', async () => {
  const w = await world()
  const real = w.rooms.g1
  w.cut = 'leave'
  await w.flow.leave()
  w.rooms.g1 = real; w.left = []
  await w.hub.refresh()
  w.kick('g1')
  await w.hub.refresh()
  assert.deepEqual(w.said, ['專案'])
  const late = await world()
  late.kick('g1')
  await late.flow.leave()
  assert.deepEqual(late.said, ['專案'], '按之前就已經被移出')
})

test('#8514 移出自己的 AI、回應斷掉再按一次：名單上那位拿掉，不說找不到', async () => {
  const w = await world()
  w.cut = 'aiRemove'
  await w.flow.removeAi(BOT.key)
  assert.notEqual(w.flow.state.error, '')
  await w.flow.removeAi(BOT.key)
  assert.deepEqual([w.flow.state.error, w.flow.state.members.map(m => m.ref)], ['', [ME.key]])
})

test('#8514 重讀後那位還在，或是別的錯：照樣說沒成功', async () => {
  const w = await world()
  w.stuck = true
  await w.flow.removeAi(BOT.key)
  assert.notEqual(w.flow.state.error, '')
  const off = await world()
  off.api.aiRemove = async () => { throw new Error(CUT) }
  await off.flow.removeAi(BOT.key)
  assert.notEqual(off.flow.state.error, '')
  assert.equal(off.flow.state.members.length, 2)
})
