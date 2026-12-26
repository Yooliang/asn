import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountLiff } from '../../ui/lib/liff/liff-boot.mjs'
import { createLiffBell } from '../../ui/lib/liff/liff-bell.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'

const ME = '~u:aaaa'
const TOPIC = 'relay-bell-x'
const tick = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }
const at = seq => `2026-12-24T01:0${seq}:00Z`
const room = extra => ({ id: 'r1', name: '案子', members: [{ member: ME }, { member: 'n1~阿華', display_label: '小幫手 · 阿華的 AI' }], mine: [{ member: ME, unread: 0 }], last_seq: 1, last_at: at(1), ...extra })
const msg = (seq, body) => ({ seq, from: 'n1~阿華', from_name: '小幫手', from_display_label: '小幫手 · 阿華的 AI', from_kind: 'ai', body, at: at(seq) })

async function world(t, path, { hold = false } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const back = { rooms: [room()], messages: [msg(1, '你好')], calls: [], fail: false, hold: null }
  let go = () => {}
  const stop = () => { back.hold = new Promise(r => { go = () => { back.hold = null; r() } }) }
  if (hold) stop()
  const seen = []
  const vis = []
  const focus = []
  let shown = true
  const screen = { visible: () => shown, onVisibility: fn => vis.push(fn), onFocus: fn => focus.push(fn) }
  const hostCall = async (cmd, args) => {
    back.calls.push(cmd)
    if (back.fail) throw new Error('連不上')
    const rooms = structuredClone(back.rooms), messages = structuredClone(back.messages)
    if (back.hold) await back.hold
    if (cmd === 'relay_rooms') return { rooms, left_rooms: [] }
    if (cmd === 'relay_room_read') return { messages: messages.filter(m => m.seq > (args.since ?? 0)) }
    throw new Error(cmd)
  }
  const page = { location: { pathname: path, search: '', hash: '' }, history: { state: { asnLiff: true }, pushState() {}, replaceState() {} }, addEventListener() {} }
  const reactive = o => new Proxy(o, { set: (x, k, v) => { if (k === 'list' || k === 'chat') seen.push(v); x[k] = v; return true } })
  const Vue = { reactive, createApp: () => ({ component() {}, mount() {} }) }
  const m = mountLiff({ Vue, login: { boot: async () => ({ ok: true }) }, hostCall, page, screen, log: () => {} })
  const session = createWebSession({ storage: { getItem: () => null, setItem() {} } })
  const sockets = []
  const timers = []
  const bell = createLiffBell({
    backend: { call: async () => ({ bell_topic: TOPIC }) }, session, base: 'https://relay.example/functions/v1/relay', anon: 'anon-key', log: () => {}, screen,
    emit: (_event, payload) => m.app.ring(payload), onJoin: () => m.app.catchUp.joined(),
    bellDeps: { makeSocket: () => { const s = { send() {}, close() {} }; sockets.push(s); return s }, setTimer: fn => { timers.push(fn); return timers.length }, clearTimer() {}, setBeat: () => 1, clearBeat() {} },
  })
  session.setToken('a.b.c')
  await tick()
  const w = {
    app: m.app, back, seen, sockets, bell, stop, go: () => go(),
    asked: () => back.calls.filter(c => c === 'relay_rooms').length,
    join: () => sockets.at(-1).onmessage({ data: JSON.stringify({ event: 'phx_reply', topic: `realtime:${TOPIC}`, payload: { status: 'ok' } }) }),
    ringBell: () => sockets.at(-1).onmessage({ data: JSON.stringify({ event: 'broadcast', topic: `realtime:${TOPIC}`, payload: { event: 'bell', payload: { kind: 'room' } } }) }),
    say: body => {
      const seq = back.messages.length + 1
      back.messages.push(msg(seq, body))
      back.rooms = [room({ last_seq: seq, last_at: at(seq), mine: [{ member: ME, unread: seq - 1 }], last_body: body })]
    },
    hide: () => { shown = false; for (const fn of vis) fn() },
    appear: () => { shown = true },
    noticed: () => { for (const fn of vis) fn(); for (const fn of focus) fn() },
    show: () => { w.appear(); w.noticed() },
    pass: ms => t.mock.timers.tick(ms),
    fresh: () => { back.calls.length = 0; seen.length = 0 },
    bodies: () => m.app.roomView().log.map(x => x.text),
    unread: () => m.app.state.rooms[0].unread,
  }
  if (!hold) { await m.done; w.fresh() }
  return w
}

test('#7797 停在清單，即時通道還沒接通時有人說話：一接通就看到未讀，不閃「讀取中」，只問一次', async t => {
  const w = await world(t, '/')
  w.say('在嗎')
  w.pass(2000)
  w.join()
  await tick()
  assert.equal(w.unread(), 1)
  assert.equal(w.asked(), 1)
  assert.ok(!w.seen.includes('busy'))
})

test('#7797 停在對話頁，即時通道還沒接通時有人說話：一接通就出現；斷線後重新接通也是，各只問一次', async t => {
  const w = await world(t, '/c/r1')
  w.say('報價好了')
  w.pass(2000)
  w.join()
  await tick()
  assert.deepEqual(w.bodies(), ['你好', '報價好了'])
  assert.equal(w.asked(), 1)
  assert.ok(!w.seen.includes('busy'))
  w.fresh()
  w.sockets.at(-1).onclose()
  w.say('還在嗎')
  w.pass(5000)
  w.bell.online()
  await tick()
  w.join()
  await tick()
  assert.deepEqual(w.bodies(), ['你好', '報價好了', '還在嗎'])
  assert.equal(w.asked(), 1)
})

for (const [name, path] of [['清單', '/'], ['對話頁', '/c/r1']]) test(`#7797 ${name}還在讀的時候接通：讀完再補問一次，讀到一半才說的話不會漏`, async t => {
  const w = await world(t, path, { hold: true })
  w.say('剛說的')
  w.pass(2000)
  w.join()
  await tick()
  assert.equal(w.asked(), 1)
  w.go()
  await tick()
  assert.equal(w.asked(), 2)
  if (path === '/') assert.equal(w.unread(), 1)
  else assert.deepEqual(w.bodies(), ['你好', '剛說的'])
  assert.equal(w.app.state.list, 'ready')
  assert.equal(w.seen.filter(x => x === 'busy').length, path === '/' ? 1 : 2)
})

for (const [name, path] of [['清單', '/'], ['對話頁', '/c/r1']]) test(`#7797 停在${name}切到背景再切回來：連線斷了沒人通知也馬上補問，只問一次，不閃「讀取中」`, async t => {
  const w = await world(t, path)
  for (const [body, away] of [['離開八秒', 8000], ['離開一分鐘', 60_000]]) {
    w.pass(5000)
    w.hide()
    w.say(body)
    w.pass(away)
    await tick()
    assert.equal(w.asked(), 0, '背景時不問')
    w.show()
    await tick()
    assert.equal(w.asked(), 1, body)
    if (path === '/') assert.equal(w.unread(), w.back.messages.length - 1)
    else assert.equal(w.bodies().at(-1), body)
    assert.ok(!w.seen.includes('busy'))
    w.fresh()
  }
})

test('#7797 在背景收到通知、又在背景重新接通：都不問，切回來一次補齊', async t => {
  const w = await world(t, '/c/r1')
  w.pass(5000)
  w.hide()
  w.say('一')
  w.join()
  w.ringBell()
  await tick()
  assert.equal(w.asked(), 0)
  w.show()
  await tick()
  assert.deepEqual(w.bodies(), ['你好', '一'])
  assert.equal(w.asked(), 1)
})

for (const order of [['noticed', 'join'], ['join', 'noticed']]) test(`#7797 切回來和接通同時發生（先${order[0] === 'join' ? '接通' : '切回來'}）：只問一次`, async t => {
  for (const path of ['/', '/c/r1']) {
    const w = await world(t, path)
    w.pass(5000)
    w.hide()
    w.say('一')
    w.pass(8000)
    w.appear()
    for (const k of order) w[k]()
    await tick()
    assert.equal(w.asked(), 1, path)
    if (path === '/') assert.equal(w.unread(), 1)
    else assert.deepEqual(w.bodies(), ['你好', '一'])
    t.mock.timers.reset()
  }
})

test('#7797 切回來問的那次還沒回，連線才接通：接通前一刻說的話也不會漏，問完再補一次就停', async t => {
  const w = await world(t, '/')
  w.pass(5000)
  w.hide()
  w.pass(8000)
  w.stop()
  w.show()
  await tick()
  w.say('剛好這時說')
  w.pass(500)
  w.join()
  w.go()
  await tick()
  assert.equal(w.unread(), 1)
  assert.equal(w.asked(), 2)
})

test('#7797 問到一半又收到通知、接著切到背景：問完不在背景再問，切回來才補', async t => {
  const w = await world(t, '/')
  w.join()
  await tick()
  w.fresh()
  w.stop()
  w.ringBell()
  await tick()
  w.say('一')
  w.ringBell()
  w.hide()
  w.go()
  await tick()
  assert.equal(w.asked(), 1)
  w.show()
  await tick()
  assert.equal(w.unread(), 1)
  assert.equal(w.asked(), 2)
})

test('#7797 清單第一次讀不到，連線接通後自己補上，不用按重試', async t => {
  const w = await world(t, '/', { hold: true })
  w.back.fail = true
  w.go()
  await tick()
  await w.app.loadRooms()
  assert.equal(w.app.state.list, 'unreadable')
  w.back.fail = false
  w.pass(2000)
  w.join()
  await tick()
  assert.equal(w.app.state.list, 'ready')
  assert.equal(w.app.state.rooms.length, 1)
})

test('#7797 LINE 入口的正式頁有把「接通」接到補問', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/liff/liff.js', import.meta.url), 'utf8')
  assert.match(src, /createLiffBell\(\{[^\n]*onJoin: \(\) => app\.catchUp\.joined\(\) \}\)/)
})
