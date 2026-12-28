import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LIFF_ROOM_POLL_MS, LIFF_ROOM_TICK_MS, createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { liffUnusableError } from '../../ui/lib/liff/liff-host.mjs'

const ME = '~u:aaaa'
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }

async function world({ path = { kind: 'list' }, down = false } = {}) {
  const w = { down, shown: true, asked: [], pages: [], t: 1_000_000, unread: 0, held: null }
  const ticks = []
  const app = createLiffApp({
    hostCall: async (cmd, args) => {
      if (cmd === 'relay_rooms') w.asked.push(w.t)
      if (w.held) await w.held
      if (w.down) throw w.down === true ? new Error('連不上') : w.down
      if (cmd === 'relay_rooms') return { rooms: [{ id: 'r1', name: '案子', members: [{ member: ME }], mine: [{ member: ME, unread: w.unread }], last_seq: w.unread + 1, last_at: '2026-12-24T01:00:00Z' }], left_rooms: [] }
      return { messages: args.since ? [] : [{ seq: 1, from: 'x:r2', from_name: '阿華', from_kind: 'human', body: '你好', at: '2026-12-24T01:00:00Z' }] }
    },
    reactive: o => new Proxy(o, { set: (x, k, v) => { if (k === 'list') w.pages.push(v); x[k] = v; return true } }),
    nav: () => {}, log: () => {}, now: () => w.t,
    every: (fn, ms) => { ticks.push({ fn, ms }); return ticks.length },
    screen: { visible: () => w.shown },
  })
  await app.open(path)
  const fresh = () => { w.asked.length = 0; w.pages.length = 0; w.from = w.t }
  fresh()
  const pass = async ms => {
    assert.deepEqual(ticks.map(x => x.ms), [LIFF_ROOM_TICK_MS], '定時器只開一個')
    for (const end = w.t + ms; w.t < end;) { w.t += LIFF_ROOM_TICK_MS; ticks[0].fn(); await settle() }
  }
  return Object.assign(w, { app, pass, fresh, unreadShown: () => app.state.rooms.map(r => r.unread), gaps: () => w.asked.map((t, i) => (t - (w.asked[i - 1] ?? w.from)) / 1000) })
}

test('#8436 停在清單、即時通知連不上：一分鐘內自己更新未讀數，不閃「讀取中」', async () => {
  const w = await world()
  assert.deepEqual(w.unreadShown(), [0])
  w.unread = 3
  await w.pass(LIFF_ROOM_POLL_MS)
  assert.deepEqual(w.unreadShown(), [3])
  await w.pass(LIFF_ROOM_POLL_MS * 2)
  assert.deepEqual(w.gaps(), [60, 60, 60])
  assert.ok(!w.pages.includes('busy'))
})

test('#8436 清單定時讀失敗：清單留著，越問越慢最多一分鐘一次；讀到後照原本的間隔', async () => {
  const w = await world()
  await w.pass(LIFF_ROOM_POLL_MS)
  w.fresh()
  w.down = true
  await w.pass(60_000)
  assert.deepEqual([w.app.state.page, w.app.state.list, w.unreadShown()], ['list', 'ready', [0]])
  await w.pass(190_000)
  assert.deepEqual(w.gaps(), [60, 10, 20, 40, 60, 60])
  w.down = false
  w.unread = 1
  await w.pass(60_000)
  assert.deepEqual(w.unreadShown(), [1])
  w.fresh()
  await w.pass(LIFF_ROOM_POLL_MS * 2)
  assert.deepEqual(w.gaps(), [60, 60])
})

test('#8436 第一次就沒讀到清單：不用按重試，十秒後自己再讀', async () => {
  const w = await world({ down: true })
  assert.deepEqual([w.app.state.page, w.app.state.list], ['list', 'unreadable'])
  w.down = false
  await w.pass(10_000)
  assert.deepEqual([w.app.state.list, w.unreadShown()], ['ready', [0]])
})

test('#8436 #8458 從群組網址進來沒讀到：不用按重試，越問越慢最多一分鐘一次，讀到就打開那個群組', async () => {
  const w = await world({ path: { kind: 'room', id: 'r1' }, down: true })
  assert.equal(w.app.state.page, 'waiting')
  await w.pass(190_000)
  assert.deepEqual(w.gaps(), [10, 20, 40, 60, 60])
  w.down = false
  await w.pass(60_000)
  assert.deepEqual([w.app.state.page, w.app.state.room], ['room', 'r1'])
})

test('#8436 切到背景、清單還在讀、換到別的頁、已經無法使用：都不定時讀清單', async () => {
  const w = await world()
  w.shown = false
  await w.pass(LIFF_ROOM_POLL_MS * 3)
  assert.deepEqual(w.asked, [])
  w.shown = true
  let go
  w.held = new Promise(r => { go = r })
  const reading = w.app.loadRooms()
  await w.pass(LIFF_ROOM_POLL_MS * 2)
  assert.equal(w.asked.length, 1, '上一次還沒回來不疊著問')
  w.held = null
  go()
  await reading
  w.app.state.page = 'consent'
  w.fresh()
  await w.pass(LIFF_ROOM_POLL_MS * 2)
  assert.deepEqual(w.asked, [])
  w.app.state.page = 'list'
  w.down = liffUnusableError('again')
  await w.pass(LIFF_ROOM_POLL_MS)
  assert.equal(w.app.state.page, 'unusable')
  w.fresh()
  await w.pass(LIFF_ROOM_POLL_MS * 3)
  assert.deepEqual(w.asked, [], '登入停了就不再問')
})

test('#8436 即時通知剛讓清單讀過、自己按過重試：從那時起再算一分鐘，不緊接著又問', async () => {
  const w = await world()
  await w.pass(50_000)
  await w.app.ring({ kind: 'room' })
  assert.deepEqual(w.gaps(), [50])
  await w.pass(50_000)
  assert.equal(w.asked.length, 1)
  await w.pass(10_000)
  assert.deepEqual(w.gaps(), [50, 60])
  await w.pass(50_000)
  await w.app.loadRooms()
  await w.pass(50_000)
  assert.deepEqual(w.gaps(), [50, 60, 50])
})

test('#8436 從群組回到清單：照樣每分鐘讀一次，不多開定時器；群組裡先前的失敗次數不帶過來', async () => {
  const w = await world({ path: { kind: 'room', id: 'r1' } })
  w.down = true
  await w.pass(130_000)
  await w.app.open({ kind: 'list' })
  w.fresh()
  await w.pass(40_000)
  assert.deepEqual(w.gaps(), [10, 20])
})
