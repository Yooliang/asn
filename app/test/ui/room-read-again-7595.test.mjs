import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { createReadAgain } from '../../ui/lib/rooms/read-again.mjs'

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

test('#7595 名單頁和 LINE 入口都有接：補讀完重畫', () => {
  assert.match(fs.readFileSync(new URL('../../ui/lib/liff/liff-app.mjs', import.meta.url), 'utf8'), /hub\.whenReadAgain\(id => \{ if \(state\.page === 'room' && state\.room === id\) settle\(id, readErr\[id\]\) \}\)/)
  const src = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.match(src, /hub\.whenReadAgain\(rid => \{ pushLog\(roomChatId\(rid\)\); sync\(\) \}\)/)
})
