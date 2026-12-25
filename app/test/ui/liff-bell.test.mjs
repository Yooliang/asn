import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { createLiffBell } from '../../ui/lib/liff/liff-bell.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'

const ME = '~u:aaaa'
const tick = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }
const room = extra => ({ id: 'r1', name: '案子', members: [{ member: ME }, { member: 'n1~阿華', display_label: '小幫手 · 阿華的 AI' }], mine: [{ member: ME, unread: 0 }], last_seq: 1, last_at: '2026-12-24T01:00:00Z', ...extra })
const msg = (seq, body) => ({ seq, from: 'n1~阿華', from_name: '小幫手', from_display_label: '小幫手 · 阿華的 AI', from_kind: 'ai', body, at: `2026-12-24T01:0${seq}:00Z` })

function world() {
  const back = { rooms: [room()], messages: [msg(1, '你好')], calls: [], hold: null, fail: false }
  let shown = true
  const timers = []
  const app = createLiffApp({
    hostCall: async (cmd, args) => {
      back.calls.push(cmd)
      if (back.hold) await back.hold
      if (back.fail) throw new Error('連不上')
      if (cmd === 'relay_rooms') return { rooms: structuredClone(back.rooms), left_rooms: [] }
      if (cmd === 'relay_room_read') return { messages: back.messages.filter(m => m.seq > (args.since ?? 0)) }
      throw new Error(cmd)
    },
    nav: () => {},
    log: () => {},
    every: fn => { timers.push(fn); return timers.length },
    screen: { visible: () => shown },
  })
  const say = body => {
    const seq = back.messages.length + 1
    back.messages.push(msg(seq, body))
    back.rooms = [room({ last_seq: seq, last_at: msg(seq).at, mine: [{ member: ME, unread: 1 }], last_body: body })]
    back.calls.length = 0
  }
  return { app, back, say, show: v => { shown = v }, bodies: () => app.roomView().log.map(m => m.text) }
}

test('#7797 停在對話頁，對方一說話就讀進來，不用等定時更新', async () => {
  const w = world()
  await w.app.open({ kind: 'room', id: 'r1' })
  w.say('報價好了')
  await w.app.ring({ kind: 'room' })
  assert.deepEqual(w.bodies(), ['你好', '報價好了'])
  assert.deepEqual(w.back.calls, ['relay_rooms', 'relay_room_read'])
})

test('#7797 後台沒帶種類的通知也會更新；寄信和名單的通知和這一頁無關，不去問後台', async () => {
  const w = world()
  await w.app.open({ kind: 'room', id: 'r1' })
  w.say('一')
  await w.app.ring({ kind: 'mail' })
  await w.app.ring({ kind: 'roster' })
  assert.deepEqual(w.back.calls, [])
  await w.app.ring({ kind: null })
  assert.deepEqual(w.bodies(), ['你好', '一'])
})

test('#7797 更新到一半又來好幾個通知：做完再補一次，不會每個通知各問一次，也不會漏掉最後一則', async () => {
  const w = world()
  await w.app.open({ kind: 'room', id: 'r1' })
  w.say('一')
  let go
  w.back.hold = new Promise(r => { go = r })
  const first = w.app.ring({ kind: 'room' })
  await tick()
  for (let i = 0; i < 5; i++) await w.app.ring({ kind: 'room' })
  w.back.hold = null
  go()
  await first
  w.back.messages.push(msg(3, '二'))
  w.back.rooms = [room({ last_seq: 3, mine: [{ member: ME, unread: 1 }] })]
  await tick()
  assert.deepEqual(w.bodies(), ['你好', '一', '二'])
  assert.equal(w.back.calls.filter(c => c === 'relay_rooms').length, 2)
})

test('#7797 LINE 切到背景時不問後台；切回來馬上補上剛剛錯過的，沒錯過就不多問', async () => {
  const w = world()
  await w.app.open({ kind: 'room', id: 'r1' })
  w.show(false)
  w.say('背景來的')
  await w.app.ring({ kind: 'room' })
  assert.deepEqual(w.back.calls, [])
  w.show(true)
  await w.app.missedBell.wake()
  assert.deepEqual(w.bodies(), ['你好', '背景來的'])
  w.back.calls.length = 0
  await w.app.missedBell.wake()
  assert.deepEqual(w.back.calls, [])
})

test('#7797 停在群組清單，別人說話時未讀數會跟著變，畫面不會先閃成「讀取中」；讀不到就留著原本的清單', async () => {
  const w = world()
  await w.app.open({ kind: 'list' })
  assert.equal(w.app.state.rooms[0].unread, 0)
  w.say('在嗎')
  const p = w.app.ring({ kind: 'room' })
  assert.equal(w.app.state.list, 'ready')
  await p
  assert.equal(w.app.state.rooms[0].unread, 1)
  w.back.fail = true
  await w.app.ring({ kind: 'room' })
  assert.equal(w.app.state.list, 'ready')
  assert.equal(w.app.state.rooms.length, 1)
})

function wire({ topic = 'relay-bell-x' } = {}) {
  const session = createWebSession({ storage: { getItem: () => null, setItem() {} } })
  const sockets = []
  const rings = []
  const seen = []
  let shown = true
  let onVis = null
  const timers = []
  createLiffBell({
    backend: { call: async action => { seen.push(action); return { bell_topic: topic } } },
    session, base: 'https://relay.example/functions/v1/relay', anon: 'anon-key', log: () => {},
    screen: { visible: () => shown, onVisibility: fn => { onVis = fn } },
    emit: (_event, payload) => rings.push(payload),
    bellDeps: { makeSocket: url => { const s = { url, sent: [], send: t => s.sent.push(JSON.parse(t)), close() {} }; sockets.push(s); return s }, setTimer: fn => { timers.push(fn); return timers.length }, clearTimer() {}, setBeat: () => 1, clearBeat() {} },
  })
  return { session, sockets, rings, seen, timers, show: v => { shown = v; onVis() } }
}

test('#7797 LINE 登入完成才連上即時通知，收到就轉給頁面；換憑證時重連，不會同時留兩條', async () => {
  const w = wire()
  await tick()
  assert.deepEqual(w.seen, [])
  w.session.setToken('a.b.c')
  await tick()
  assert.equal(w.sockets.length, 1)
  assert.match(w.sockets[0].url, /^wss:\/\/relay\.example\/realtime\/v1\/websocket\?apikey=anon-key/)
  w.sockets[0].onopen()
  assert.equal(w.sockets[0].sent[0].topic, 'realtime:relay-bell-x')
  w.sockets[0].onmessage({ data: JSON.stringify({ event: 'broadcast', topic: 'realtime:relay-bell-x', payload: { event: 'bell', payload: { kind: 'room' } } }) })
  assert.deepEqual(w.rings, [{ kind: 'room' }])
  w.session.clearToken()
  assert.equal(w.sockets[0].onmessage, null)
  w.session.setToken('d.e.f')
  await tick()
  assert.equal(w.sockets.length, 2)
})

test('#7797 連不上的次數到頂就停手，不會一直重試；切回 LINE 時再試', async () => {
  const w = wire()
  w.session.setToken('a.b.c')
  await tick()
  for (let i = 0; i < 20; i++) {
    const s = w.sockets.at(-1)
    s.onclose?.()
    w.timers.pop()?.()
    await tick()
  }
  const tried = w.sockets.length
  assert.equal(tried, 8)
  w.show(false)
  await tick()
  assert.equal(w.sockets.length, tried)
  w.show(true)
  await tick()
  assert.equal(w.sockets.length, tried + 1)
})

test('#7797 LINE 入口的正式頁有把即時通知接到頁面上', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/liff/liff.js', import.meta.url), 'utf8')
  assert.match(src, /createLiffBell\(\{[^\n]*anon: config\.ANON_KEY[^\n]*app\.ring\(payload\)/)
})
