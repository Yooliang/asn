import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { createLiffHost } from '../../ui/lib/liff/liff-host.mjs'
import { liffRoute } from '../../ui/lib/liff/liff-route.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'

const ME = '~u:me'
const CODE = 'Abcdefgh12345678_-xy'
const mk = (id, name) => ({ id, name, is_host: true, members: [{ key: ME, member: ME, display_label: '小明', member_kind: 'human', role: 'owner', mine: true }], mine: [{ member: ME, unread: 0 }], last_seq: 0 })
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)) }

function server(rooms) {
  const s = { rooms, held: [], hold: false, fail: false }
  s.list = async () => {
    if (s.fail) throw new Error('連不上')
    const body = { rooms: structuredClone(s.rooms), signed: true }
    if (s.hold) await new Promise(r => s.held.push(r))
    return body
  }
  return s
}

function world(rooms) {
  const s = server(rooms)
  const opened = []
  const invoke = async (cmd, args) => {
    if (cmd === 'relay_rooms') return s.list()
    if (cmd !== 'relay_group') return {}
    if (args.action === 'group_create') { s.rooms = [...s.rooms, mk('r9', args.body.name)]; return { id: 'r9' } }
    if (args.action === 'group_invite_accept') { s.rooms = [...s.rooms, mk('r9', '別人的群組')]; return { room_id: 'r9' } }
    if (args.action === 'group_leave') { s.rooms = s.rooms.filter(r => r.id !== args.body.room); return { ok: true } }
    return { valid: true, room_name: '別人的群組' }
  }
  const api = createGroupApi(invoke)
  const errs = []
  const hub = createRoomHub({ invoke, groupApi: api, selfNode: 'n', windowName: 'w', onFail: e => errs.push(e.message) })
  const flow = createGroupFlow({ api, copy: async () => {}, openRoom: id => opened.push(id), refreshRooms: () => hub.refresh(), getFriends: () => [], getRoom: id => hub.raw(id), logOf: () => [] })
  return { s, hub, flow, opened, errs, ids: () => hub.st.rooms.map(r => r.id) }
}

const ACTS = [
  ['建立', async w => { w.flow.openCreate(); w.flow.state.name = '新群組'; await w.flow.submitCreate(); assert.deepEqual(w.opened, ['r9']) }, ['r1', 'r9']],
  ['加入', async w => { await w.flow.openJoin(CODE); await w.flow.acceptInvite(); assert.deepEqual(w.opened, ['r9']) }, ['r1', 'r9']],
  ['退出', async w => { w.flow.openManage('r1'); await w.flow.leave() }, []],
]
for (const [name, act, want] of ACTS) {
  test(`#8143 ${name}群組時，比較早發出的那次清單晚回來，不蓋掉較新的`, async () => {
    const w = world([mk('r1', '小組')])
    await w.hub.refresh()
    w.s.hold = true
    const old = w.hub.refresh()
    await tick()
    w.s.hold = false
    await act(w)
    assert.equal(w.flow.state.error, '')
    assert.deepEqual(w.ids(), want)
    w.s.held[0]()
    await old
    assert.deepEqual(w.ids(), want, '舊的那次回來，清單不變')
    await w.hub.refresh()
    assert.deepEqual(w.ids(), want)
  })
}

test('#8143 舊的那次先回來：等到較新的那次才算數，等的人拿到的也是較新的', async () => {
  const w = world([mk('r1', '小組')])
  w.s.hold = true
  let done = false
  const old = w.hub.refresh().then(r => { done = true; return r })
  await tick()
  w.s.rooms = [mk('r1', '小組'), mk('r2', '新的')]
  const fresh = w.hub.refresh()
  await tick()
  w.s.held[0](); await tick()
  assert.equal(done, false)
  w.s.held[1]()
  assert.deepEqual((await old).map(r => r.id), ['r1', 'r2'])
  await fresh
  assert.equal(w.hub.st.loaded, true)
})

test('#8143 單獨一次照舊：讀不到記失敗、清單留著，再讀到就清掉', async () => {
  const w = world([mk('r1', '小組')])
  await w.hub.refresh()
  w.s.fail = true
  await w.hub.refresh()
  assert.equal(w.hub.st.err, true)
  assert.deepEqual([w.errs, w.ids()], [['連不上'], ['r1']])
  w.s.fail = false
  await w.hub.refresh()
  assert.equal(w.hub.st.err, false)
})

test('#8143 LINE 入口：清單還在讀就打開剛加入的群組，舊的那次回來後對話還在', async () => {
  const s = server([])
  const session = { deviceId: () => 'D'.repeat(32), token: () => 'tok', signedIn: () => true, setToken() {}, clearToken() {} }
  const fetchFn = async url => {
    const body = new URL(url).searchParams.get('action') === 'room_list' ? await s.list() : { messages: [] }
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }
  }
  const backend = createBackend({ base: 'https://relay.example/functions/v1/relay', session, fetchFn, log: () => {} })
  const host = createLiffHost({ backend, login: { renew: async () => ({ ok: false, reason: 'unusable' }) } })
  const app = createLiffApp({ hostCall: host.invoke, nav: () => {}, log: () => {}, every: () => 1 })
  s.hold = true
  const old = app.open(liffRoute('/'))
  await tick()
  s.hold = false
  s.rooms = [mk('r9', '新群組')]
  assert.equal(await app.open(liffRoute('/c/r9')), 'room')
  assert.equal(app.roomView()?.friend.nick, '新群組')
  s.held[0]()
  await old
  assert.equal(app.state.page, 'room')
  assert.equal(app.roomView()?.friend.nick, '新群組')
})
