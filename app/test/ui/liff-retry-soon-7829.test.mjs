import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LIFF_ROOM_POLL_MS, LIFF_ROOM_TICK_MS, createLiffApp } from '../../ui/lib/liff/liff-app.mjs'

const ME = '~u:aaaa'
const msg = (seq, body) => ({ seq, from: 'n1~阿華', from_name: '小幫手', from_display_label: '小幫手 · 阿華的 AI', from_kind: 'ai', body, at: `2026-12-24T01:0${seq}:00Z` })

async function world() {
  const w = { down: false, shown: true, asked: [], t: 1_000_000, seq: 1 }
  const ticks = []
  const app = createLiffApp({
    hostCall: async (cmd, args) => {
      if (cmd === 'relay_rooms') w.asked.push(w.t)
      if (w.down === true || w.down === cmd) throw new Error('連不上')
      if (cmd === 'relay_rooms') return { rooms: [{ id: 'r1', name: '案子', members: [{ member: ME }, { member: 'n1~阿華', display_label: '小幫手 · 阿華的 AI' }], mine: [{ member: ME, unread: 0 }], last_seq: w.seq, last_at: '2026-12-24T01:00:00Z' }], left_rooms: [] }
      return { messages: Array.from({ length: w.seq }, (_, i) => msg(i + 1, `第 ${i + 1} 則`)).filter(m => m.seq > (args.since ?? 0)) }
    },
    nav: () => {}, log: () => {}, now: () => w.t,
    every: (fn, ms) => { ticks.push({ fn, ms }); return ticks.length },
    screen: { visible: () => w.shown },
  })
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }
  await app.open({ kind: 'room', id: 'r1' })
  const pass = async ms => {
    assert.deepEqual(ticks.map(x => x.ms), [LIFF_ROOM_TICK_MS])
    for (const end = w.t + ms; w.t < end;) { w.t += LIFF_ROOM_TICK_MS; ticks[0].fn(); await settle() }
  }
  const back = async () => { w.t += 31_000; await app.poll.wake(); w.asked.length = 0; w.from = w.t }
  return Object.assign(w, { app, pass, back, texts: () => app.roomView().log.map(m => m.text), gaps: () => w.asked.map((t, i) => (t - (w.asked[i - 1] ?? w.from)) / 1000) })
}

for (const down of [true, 'relay_room_read']) {
  test(`#7829 切回來那一次沒讀到（${down === true ? '整個斷線' : '只有訊息讀不到'}）：十秒後自己再讀，說明跟著消失`, async () => {
    const w = await world()
    w.seq = 3
    w.down = down
    await w.back()
    assert.ok(w.app.state.bar?.lost)
    assert.deepEqual(w.texts(), ['第 1 則'])
    w.down = false
    await w.pass(10_000)
    assert.deepEqual(w.texts(), ['第 1 則', '第 2 則', '第 3 則'])
    assert.equal(w.app.state.bar, null)
  })
}

test('#7829 一直讀不到：越問越慢，最多一分鐘一次；恢復後照原本的間隔', async () => {
  const w = await world()
  w.down = true
  await w.back()
  await w.pass(250_000)
  assert.deepEqual(w.gaps(), [10, 20, 40, 60, 60, 60])
  w.down = false
  await w.pass(60_000)
  w.asked.length = 0; w.from = w.t
  await w.pass(LIFF_ROOM_POLL_MS * 3)
  assert.equal(w.asked.length, 3)
})

test('#7829 切到背景時不問', async () => {
  const w = await world()
  w.down = true
  await w.back()
  w.shown = false
  await w.pass(120_000)
  assert.deepEqual(w.asked, [])
})
