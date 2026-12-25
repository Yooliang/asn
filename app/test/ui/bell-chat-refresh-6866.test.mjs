import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createBell } from '../../ui/lib/web/web-bell.mjs'
import { bellJobs, createRoomBellGate } from '../../ui/lib/rooms/bell-rooms.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { roomChatId, roomIdOf } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { startFakeRelay, fid, withCodes } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const NAME = 'T-ASN'
const until = async (cond, ms = 3000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await new Promise(res => setTimeout(res, 2)); return cond() }

class FakeSocket {
  constructor(url) { this.url = url; this.sent = []; FakeSocket.all.push(this) }
  send(t) { this.sent.push(t) }
  close() { this.closed = true }
}
FakeSocket.all = []

async function ringBell(kind) {
  FakeSocket.all = []
  let handler = null
  const bell = createBell({
    backend: { call: async () => ({ bell_topic: 'relay-bell-x' }) },
    base: 'https://relay.example.test', anon: 'a',
    emit: (evt, p) => { assert.equal(evt, 'relay-bell'); handler?.(p) },
    onDown: () => {}, makeSocket: u => new FakeSocket(u),
    setTimer: () => 1, clearTimer: () => {}, setBeat: () => 1, clearBeat: () => {}, log: () => {},
  })
  return {
    bell,
    async start(onBell) {
      bell.start()
      assert.equal(await until(() => FakeSocket.all.length > 0), true, '門鈴連線沒建立')
      const s = FakeSocket.all[0]
      s.onopen()
      s.onmessage({ data: JSON.stringify({ event: 'phx_reply', topic: 'realtime:relay-bell-x', payload: { status: 'ok' } }) })
      handler = onBell
      return () => s.onmessage({ data: JSON.stringify({ event: 'broadcast', topic: 'realtime:relay-bell-x', payload: { event: 'bell', payload: { kind } } }) })
    },
  }
}

test('#6866 停在同一個對話：真門鈴響（mail）→ 收信核心拉信 → 對話窗格自己多一則，不用重開', async () => {
  const members = [
    { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }] },
    { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'policy-tw' }] },
  ].map(withCodes)
  const relay = await startFakeRelay({ node: 'T', members })
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store: memStore(), selfNode: 'T', windowName: NAME, isChatVisible: async () => true, pollMs: 60_000, rosterMs: 60_000 })
  const id = fid('W', 'W-政策')
  const pane = {}
  const pushLog = cid => { pane[cid] = core.paneViewOf(cid) }
  core.on('log', pushLog)
  const roomBells = createRoomBellGate({ refresh: () => { throw new Error('mail 門鈴不該重抓群組') } })
  const { bell, start } = await ringBell('mail')
  try {
    relay.mail(1, { body: '第一則' })
    await core.start()
    pushLog(id)
    assert.deepEqual(pane[id].map(m => m.text), ['第一則'])
    const ring = await start(p => { const j = bellJobs(p); if (j.mail) void core.pull('bell', p?.mail ?? null); roomBells.ring(p) })
    relay.mail(2, { body: '門鈴後的新信' })
    assert.deepEqual(pane[id].map(m => m.text), ['第一則'], '門鈴還沒響，窗格不該先多一則')
    const inboxBefore = relay.reqs.filter(r => r.action === 'inbox').length
    ring()
    assert.equal(await until(() => pane[id].some(m => m.text === '門鈴後的新信')), true, '門鈴響了之後，正在看的對話窗格要自己多那一則')
    assert.deepEqual(pane[id].map(m => m.text), ['第一則', '門鈴後的新信'])
    assert.ok(relay.reqs.filter(r => r.action === 'inbox').length > inboxBefore, '門鈴要真的去拉信')
    assert.equal(core.snapshot().friends.find(f => f.id === id).unread, 0, '正在看的對話不加未讀')
  } finally {
    bell.stop()
    await core.stop()
    await relay.close()
  }
})

test('#6866 停在同一個群組：真門鈴響（room）→ 重抓群組並讀開著的群組 → 群組窗格自己多一則', async () => {
  const room = { id: 'g1', name: '財務小組', last_seq: 1, is_host: true, external: false, mine: [{ member: '~u:u1', unread: 0 }], members: [
    { key: '~u:u1', label: '牧陽', member_kind: 'human', mine: true, role: 'owner' }, { key: 'x:r1', label: '擁有者', member_kind: 'human' }] }
  const msgs = [{ seq: 1, from: 'x:r1', relation: 'other', from_kind: 'human', from_label: '擁有者', body: '群組第一則', at: '2026-10-23T10:00:00Z' }]
  const invoke = async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [JSON.parse(JSON.stringify({ ...room, last_seq: msgs.length }))] }
    if (cmd === 'relay_room_read') return { messages: msgs.filter(m => m.seq > args.since), last_seq: msgs.length }
    if (cmd === 'relay_group') return { confirms: [] }
    return {}
  }
  const hub = createRoomHub({ invoke, groupApi: createGroupApi(invoke), selfNode: 'T', windowName: NAME })
  const chatId = roomChatId('g1')
  const openedRooms = new Set([chatId])
  const pane = {}
  const pushLog = cid => { pane[cid] = hub.view(roomIdOf(cid)) }
  const refreshRooms = async () => {
    await hub.refresh()
    for (const cid of openedRooms) { await hub.read(roomIdOf(cid)); pushLog(cid) }
  }
  const roomBells = createRoomBellGate({ refresh: () => void refreshRooms() })
  const { bell, start } = await ringBell('room')
  try {
    await hub.open('g1')
    pushLog(chatId)
    assert.deepEqual(pane[chatId].map(m => m.text), ['群組第一則'])
    const ring = await start(p => { const j = bellJobs(p); assert.equal(j.mail, false, 'room 門鈴不拉私信'); roomBells.ring(p) })
    msgs.push({ seq: 2, from: 'x:r1', relation: 'other', from_kind: 'human', from_label: '擁有者', body: '群組門鈴後的新發言', at: '2026-10-23T10:01:00Z' })
    assert.deepEqual(pane[chatId].map(m => m.text), ['群組第一則'], '門鈴還沒響，群組窗格不該先多一則')
    ring()
    assert.equal(await until(() => pane[chatId].some(m => m.text === '群組門鈴後的新發言')), true, '門鈴響了之後，正在看的群組窗格要自己多那一則')
    assert.deepEqual(pane[chatId].map(m => m.text), ['群組第一則', '群組門鈴後的新發言'])
  } finally {
    bell.stop()
  }
})

test('#6866 接線：畫面門鈴照 bellJobs 拉信並交給 roomBells，拉完的 log 事件接 pushLog 重畫窗格，群組 refreshRooms 讀開著的群組並 pushLog', () => {
  const list = jsSource('ui/pages/list/list.js')
  const top = list.split('\n').find(l => /^\s*core\.on\('relay-bell'/.test(l))
  assert.ok(top, '頂層門鈴接收處不見了')
  assert.ok(top.includes("if (j.mail) void core.pull('bell', p?.mail ?? null)"), '拿掉「響了去拉信」這支要紅')
  assert.ok(top.includes('roomBells.ring(p)'), '群組門鈴要交給 roomBells')
  assert.ok(list.includes("core.on('log', pushLog)"), '拿掉「拉完重畫」這支要紅')
  assert.ok(/export const pushLog = id => \{[\s\S]*?logs\[id\] = \[\.\.\.l, \.\.\.left\]/.test(list), 'pushLog 要把新記錄寫進窗格的 logs')
  const roster = jsSource('ui/pages/list/core-roster.mjs')
  const start = roster.indexOf('export async function refreshRooms(')
  assert.ok(start >= 0, 'core-roster 的 refreshRooms 不見了')
  let depth = 0
  let end = start
  for (; end < roster.length; end++) {
    if (roster[end] === '{') depth++
    else if (roster[end] === '}' && --depth === 0) break
  }
  const body = roster.slice(start, end + 1)
  const loop = body.indexOf('for (const id of openedRooms)')
  const read = body.indexOf('await hub.read(rid)')
  const push = body.indexOf('pushLog(id)')
  assert.ok(loop >= 0, 'refreshRooms 要逐一處理開著的群組 openedRooms，拿掉這支要紅')
  assert.ok(body.includes('const rid = roomIdOf(id)'), 'refreshRooms 要把開著的群組 id 換成 room id')
  assert.ok(read > loop, 'refreshRooms 要對開著的群組 await hub.read(rid)，拿掉群組讀取這支要紅')
  assert.ok(push > read, 'refreshRooms 讀完要 pushLog(id) 重畫群組窗格，拿掉群組重畫這支要紅')
})
