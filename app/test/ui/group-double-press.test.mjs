import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { copyText, createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { createCollab, newCollabState } from '../../ui/lib/rooms/collab.mjs'
import { createReplaceFlow, newReplaceState } from '../../ui/lib/device/device-replace.mjs'
import { createDeviceSync } from '../../ui/lib/device/device-sync.mjs'
import { applyStatusRow } from '../../ui/lib/chat/sent-status.mjs'

const held = () => { const h = {}; h.promise = new Promise((resolve, reject) => { h.resolve = resolve; h.reject = reject }); return h }
const CODE = 'AbCdEf0123456789_-xyz'
const P1 = 'p_00000000000000000001'

function groupRig({ rooms = [], respond = {} } = {}) {
  const calls = []
  const invoke = async (cmd, args) => {
    calls.push(args?.action ?? cmd)
    if (cmd === 'relay_rooms') return { rooms }
    return (await respond[args?.action ?? cmd]) ?? {}
  }
  const flow = createGroupFlow({
    api: createGroupApi(invoke), copy: async () => {}, openRoom: () => {}, refreshRooms: async () => {},
    getFriends: () => [{ id: 'T/財務', node: 'T', agent: '財務', nick: '財務', status: 'online' }], getRoom: id => rooms.find(r => r.id === id), logOf: () => [],
  })
  const hub = createRoomHub({ invoke, groupApi: createGroupApi(invoke), selfNode: 'T', windowName: 'w', visible: () => false })
  return { calls, flow, hub }
}

test('群組：建立、加入還沒回來，再按一次不會多送', async () => {
  const h = held()
  const t = groupRig({ respond: { group_create: h.promise, group_invite_accept: h.promise, group_invite_preview: Promise.resolve({ name: '財務小組' }) } })
  t.flow.openCreate()
  t.flow.state.name = '財務小組'
  t.flow.togglePick('T~財務')
  const create = [t.flow.submitCreate(), t.flow.submitCreate()]
  h.resolve({ id: 'g9' })
  await Promise.all(create)
  assert.deepEqual(t.calls, ['group_create'])
  await t.flow.openJoin(CODE)
  await Promise.all([t.flow.acceptInvite(), t.flow.acceptInvite()])
  assert.deepEqual(t.calls, ['group_create', 'group_invite_preview', 'group_invite_accept'])
})

test('群組：沒有邀請連結、沒有邀請碼、不是自己帶的 AI，按了什麼都不送也不報錯', async () => {
  const members = [{ key: 'x:u1', name: '林經理' }, { key: 'U~客服', name: '客服', mine: false }]
  const t = groupRig({ rooms: [{ id: 'g1', name: '群', members }] })
  t.flow.openManage('g1')
  for (const press of [() => t.flow.revokeInvite(), () => t.flow.acceptInvite(), () => t.flow.removeAi('U~客服'), () => t.flow.setAllow('U~客服', true)]) {
    await press()
    assert.equal(t.flow.state.error, '')
  }
  assert.deepEqual(t.calls, ['group_note_list'])
})

const ROOM = { id: 'g1', name: '群', last_seq: 3, members: [{ key: 'T~w' }], mine: [{ member: 'T~w', unread: 0 }] }

test('群組：同一個群組正在讀，不再讀一次；主持人連按兩次同意只送一次', async () => {
  const h = held()
  const { calls, hub } = groupRig({ rooms: [ROOM], respond: { relay_room_read: h.promise, group_confirm_decide: h.promise } })
  await hub.refresh()
  const reads = [hub.read('g1', { force: true }), hub.read('g1', { force: true })]
  h.resolve({ messages: [] })
  await Promise.all(reads)
  assert.equal(calls.filter(c => c === 'relay_room_read').length, 1)
  const decided = await Promise.all([hub.decide('g1', 'c1', true), hub.decide('g1', 'c1', false)])
  assert.deepEqual(decided, [true, false])
  assert.equal(calls.filter(c => c === 'group_confirm_decide').length, 1)
})

test('群組：這個群組裡沒有自己的身分，點舊訊息編號不去讀', async () => {
  const { calls, hub } = groupRig({ rooms: [{ ...ROOM, members: [{ key: 'U~客服' }], mine: [] }] })
  await hub.refresh()
  assert.deepEqual(await hub.loadBack('g1', 2), { found: false })
  assert.equal(calls.includes('relay_room_read'), false)
})

function collabRig(respond) {
  const calls = []
  const state = newCollabState()
  const flow = createCollab({ state, now: () => 0, log: () => {}, api: { act: (action, body) => { calls.push([action, body]); return respond(action, body) } } })
  return { calls, state, flow }
}

test('協作額度：存預設、補卡還沒回來，再按不會多送，也改不動正在送的數字', async () => {
  const h = held()
  const { calls, state, flow } = collabRig(() => h.promise)
  Object.assign(state, { ask: 10, exec: 3 })
  const saving = flow.saveDefaults()
  assert.equal(await flow.saveDefaults(), false)
  flow.openGrant({ kind: 'ask', room: 'g1', member: 'x:u1', partner: P1, name: '林經理', ai: '財務' })
  flow.setGrant('count', '5')
  const granting = flow.submitGrant()
  assert.equal(await flow.submitGrant(), false)
  flow.setGrant('count', '99')
  flow.setGrant('kind', 'exec')
  assert.deepEqual([state.grant.count, state.grant.kind], [5, 'ask'])
  assert.deepEqual(calls.map(c => c[0]), ['group_card_default_set', 'group_card_grant'])
  h.resolve({})
  await Promise.all([saving, granting])
})

test('協作額度：預設張數不是數字就不送；沒開補卡時改不會出錯', async () => {
  for (const bad of [{ ask: 'x', exec: 3 }, { ask: 3, exec: null }]) {
    const { calls, state, flow } = collabRig(async () => ({}))
    Object.assign(state, bad)
    assert.equal(await flow.saveDefaults(), false)
    flow.setGrant('count', '5')
    assert.equal(await flow.submitGrant(), false)
    assert.deepEqual(calls, [])
  }
})

test('協作額度找人：先找的比較晚回來，不蓋掉後找的', async () => {
  const people = who => ({ people: [{ name: who, cards: [{ ai_name: 'A', partner_id: P1, room: 'g1', member: 'x:u1' }] }] })
  for (const late of [h => h.resolve(people('先找的')), h => h.reject(new Error('HTTP 500'))]) {
    const first = held()
    const { state, flow } = collabRig((_, { q }) => (q === '先' ? first.promise : Promise.resolve(people('後找的'))))
    const early = flow.find('先')
    await flow.find('後')
    late(first)
    await early
    assert.deepEqual([state.found[0].name, state.findError, state.finding], ['後找的', '', false])
  }
})

test('取代設備：選的不在候選裡就不送', async () => {
  const calls = []
  const state = newReplaceState()
  const flow = createReplaceFlow({ state, now: () => 0, log: () => {}, beforeReplace: async () => { calls.push('sync'); return true }, api: new Proxy({}, { get: (_, k) => async (...a) => { calls.push([k, ...a]); return {} } }) })
  state.raw = { cards: [{ node: 'NEW', name: '電腦', platform: 'windows', candidates: [{ node: 'OLD', name: '舊' }] }] }
  assert.equal(flow.view().length, 1)
  assert.equal(await flow.replace('NEW', 'OTHER'), false)
  assert.equal(await flow.replace('OTHER', 'OLD'), false)
  assert.deepEqual([calls, state.error], [[], ''])
})

test('設備設定同步：上一次還沒送完，不同時再送一次', async () => {
  const h = held()
  let sets = 0
  const sync = createDeviceSync({ prefs: { deviceOrder: ['A'], deviceShown: [], deviceRemoved: [], deviceRev: 5, deviceSynced: true }, api: { get: async () => ({}), set: () => { sets++; return h.promise } } })
  const first = sync.push()
  await new Promise(r => setImmediate(r))
  const second = sync.push()
  h.resolve({})
  await Promise.all([first, second])
  assert.equal(sets, 1)
})

test('訊息狀態：別則的已讀不套到這一則', () => {
  const msg = { id: 'a', k: 'me' }
  assert.equal(applyStatusRow(msg, { id: 'b', acked_at: '2026-12-24T00:00:00Z' }), false)
  assert.equal(applyStatusRow(msg, null), false)
  assert.equal(msg.ackedAt, undefined)
})

test('複製：瀏覽器說沒複製成功，就要丟錯，不能當成複製好了', async t => {
  const was = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  t.after(() => { if (was) Object.defineProperty(globalThis, 'document', was); else delete globalThis.document; if (nav) Object.defineProperty(globalThis, 'navigator', nav) })
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true })
  let ok = false
  const el = { style: {}, setAttribute() {}, select() {}, remove() {} }
  Object.defineProperty(globalThis, 'document', { value: { createElement: () => el, body: { appendChild() {} }, execCommand: () => ok }, configurable: true })
  await assert.rejects(() => copyText('x'), /copy failed/)
  ok = true
  await copyText('x')
})
