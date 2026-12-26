import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { createReadAgain } from '../../ui/lib/rooms/read-again.mjs'
import { LIFF_ROOM_TICK_MS, createLiffApp } from '../../ui/lib/liff/liff-app.mjs'

const G = 'g0123456789ab', ME = '~u:11111111-2222-4333-8444-555555555555'
const msg = (seq, body) => ({ seq, from: ME, relation: 'me', from_kind: 'human', from_label: '我', body, at: '2026-12-25T00:00:00Z' })

function setup() {
  const server = { msgs: [msg(1, '大家好')], broken: false, gate: null, reads: 0 }
  const member = { key: ME, member: ME, label: '我', member_kind: 'human', role: 'owner', mine: true }
  const invoke = async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [{ id: G, name: '群', kind: 'group', role: 'owner', members: [member], mine: [{ member: ME, agent: null, unread: 0 }], last_seq: server.msgs.length }], signed: true }
    if (cmd === 'relay_room_post') { server.msgs.push(msg(server.msgs.length + 1, args.body)); return { seq: server.msgs.length } }
    if (cmd !== 'relay_room_read') return {}
    server.reads += 1
    const snapshot = server.msgs.filter(m => m.seq > (args.since ?? 0))
    if (server.gate) await server.gate
    if (server.broken) throw new Error('relay_room_read 連線失敗')
    return { messages: snapshot, reads: {}, last_seq: server.msgs.length }
  }
  const hub = createRoomHub({ invoke, groupApi: { confirmList: async () => ({}) }, selfNode: 'T', windowName: 'w' })
  const shown = []
  hub.whenReadAgain(id => shown.push(hub.view(id).map(e => e.body ?? e.text ?? e.t).length))
  return { server, hub, shown, bodies: () => hub.st.logs[G].map(e => e.seq) }
}

test('#7595 群組發言送到了、接著那次讀取斷線：幾秒後自己再讀，自己那一則會出現', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { server, hub, shown, bodies } = setup()
  await hub.open(G)
  server.broken = true
  assert.equal(await hub.post(G, '我這則會到'), true)
  assert.deepEqual(bodies(), [1], '前提：讀取失敗，還沒有自己那一則')
  server.broken = false
  t.mock.timers.tick(2000)
  await new Promise(r => setImmediate(r))
  assert.deepEqual(bodies(), [1, 2])
  assert.equal(shown.length, 1, '補讀完要通知畫面重畫')
})

test('#7595 發言時剛好有一次讀取還沒回來：那次結束後馬上再讀一次', async () => {
  const { server, hub, bodies } = setup()
  await hub.open(G)
  let release
  server.gate = new Promise(r => { release = r })
  const slow = hub.read(G, { force: true })
  await new Promise(r => setImmediate(r))
  const posted = hub.post(G, '中間送的')
  await posted
  server.gate = null
  release()
  await slow
  await new Promise(r => setImmediate(r))
  assert.deepEqual(bodies(), [1, 2])
})

test('#7595 一直讀不到：只多試兩次就停，下一次失敗再重新算', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { server, hub } = setup()
  await hub.open(G)
  server.broken = true
  server.reads = 0
  for (const round of [1, 2]) {
    await hub.read(G, { force: true })
    for (let i = 0; i < 5; i++) { t.mock.timers.tick(10_000); await new Promise(r => setImmediate(r)) }
    assert.equal(server.reads, round * 3)
  }
})

test('#7595 沒有接畫面的地方不多打後台', () => {
  let timers = 0
  const again = createReadAgain({ read: () => assert.fail('不該讀'), setTimer: () => { timers += 1 } })
  again.busy(G)
  again.ended(G, false)
  assert.equal(timers, 0)
})

test('#7595 名單頁有接：補讀完把對話與名單重畫', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.match(src, /hub\.whenReadAgain\(rid => \{ pushLog\(roomChatId\(rid\)\); sync\(\) \}\)/)
})

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }

async function lineRoom() {
  const s = { msgs: [msg(1, '大家好')], broken: false, reads: 0, asked: [], t: 1_000_000 }
  const ticks = []
  const hostCall = async (cmd, args) => {
    if (cmd === 'relay_rooms') { s.asked.push(s.t); return { rooms: [{ id: G, name: '群', members: [{ member: ME }], mine: [{ member: ME, unread: 0 }], last_seq: s.msgs.length }], left_rooms: [] } }
    if (cmd === 'relay_room_post') { s.msgs.push(msg(s.msgs.length + 1, args.body)); return { seq: s.msgs.length } }
    if (cmd !== 'relay_room_read') return {}
    s.reads += 1
    if (s.broken) throw new Error('relay_room_read 連線失敗')
    return { messages: s.msgs.filter(m => m.seq > (args.since ?? 0)), last_seq: s.msgs.length }
  }
  const app = createLiffApp({ hostCall, nav: () => {}, log: () => {}, now: () => s.t, every: fn => { ticks.push(fn); return ticks.length } })
  const pass = async (t, ms) => { for (const end = s.t + ms; s.t < end;) { s.t += 1000; t.mock.timers.tick(1000); if (s.t % LIFF_ROOM_TICK_MS === 0) for (const fn of ticks) fn(); await settle() } }
  return Object.assign(s, { app, pass, seqs: () => app.roomView().log.map(m => m.seq) })
}

test('#7595 LINE 入口：發言送到了、接著那次讀取斷線，兩秒後自己那一則會出現，說明跟著消失', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const r = await lineRoom()
  await r.app.open({ kind: 'room', id: G })
  r.broken = true
  assert.equal(await r.app.send('我這則會到'), true)
  assert.deepEqual(r.seqs(), [1], '前提：讀取失敗，還沒有自己那一則')
  await r.pass(t, 2000)
  assert.ok(r.app.state.bar?.lost, '再讀一次還是讀不到，要有說明')
  r.broken = false
  await r.pass(t, 8000)
  assert.deepEqual([r.seqs(), r.app.state.bar], [[1, 2], null])
})

test('#7595 LINE 入口第一次打開就讀不到：有說明和「重試」，網路回來會自己出現', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const r = await lineRoom()
  r.broken = true
  await r.app.open({ kind: 'room', id: G })
  assert.equal(r.app.state.chat, 'unreadable')
  r.broken = false
  await r.pass(t, 2000)
  assert.deepEqual([r.app.state.chat, r.seqs()], ['ready', [1]])
})

test('#7595 LINE 入口一直讀不到：中間多讀的不算進重試次數，定時重問照舊 10、20、40、60 秒', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const r = await lineRoom()
  await r.app.open({ kind: 'room', id: G })
  r.msgs.push(msg(2, '新的一則'))
  r.broken = true
  await r.pass(t, 60_000)
  assert.equal(r.asked.length, 2)
  await r.pass(t, 190_000)
  assert.deepEqual(r.asked.slice(2).map((x, i) => (x - r.asked[i + 1]) / 1000), [10, 20, 40, 60, 60])
})

test('#7595 LINE 入口：已經換到別的地方，補讀完不動現在的畫面', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const r = await lineRoom()
  r.broken = true
  await r.app.open({ kind: 'room', id: G })
  await r.app.open({ kind: 'list' })
  const before = { page: r.app.state.page, chat: r.app.state.chat }
  r.broken = false
  await r.pass(t, 2000)
  assert.deepEqual({ page: r.app.state.page, chat: r.app.state.chat }, before)
})
