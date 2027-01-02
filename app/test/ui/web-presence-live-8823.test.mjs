import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPresence, PRESENCE_LIVE_S, PRESENCE_MS } from '../../ui/lib/web/web-presence.mjs'
import { createWebPace, PACE_SLOW } from '../../ui/lib/web/web-pace.mjs'

function rig({ slow = false, live = PRESENCE_LIVE_S, visible = true } = {}) {
  let now = 1_000_000
  const calls = []
  const state = { slow }
  const p = createPresence({
    backend: {
      ping: async (action, o) => { calls.push({ via: 'ping', action, body: o.body }) },
      call: async (action, o) => { calls.push({ via: 'call', action, body: o.body }); return live === null ? { ok: true } : { ok: true, live_seconds: live } },
    },
    session: { signedIn: () => true },
    version: '0.4.26',
    screen: { visible: () => visible, onVisibility: () => {} },
    win: { addEventListener: () => {}, removeEventListener: () => {} },
    setTimer: () => 1,
    clearTimer: () => {},
    now: () => now,
    log: () => {},
    slow: () => state.slow,
  })
  const tick = async ms => { now += ms; await p.beat(false) }
  return { p, calls, state, tick }
}

test('#8823 網頁：連線正常、已放慢時在線回報帶「十分鐘內再報」，後台接受就十分鐘才報一次', async () => {
  const r = rig({ slow: true })
  r.p.start()
  await new Promise(res => setImmediate(res))
  assert.deepEqual(r.calls.map(c => [c.via, c.body.next_within]), [['call', 600]])
  for (let i = 0; i < 9; i++) await r.tick(60_000)
  assert.equal(r.calls.length, 1, '九分鐘內不再報')
  await r.tick(60_000)
  assert.equal(r.calls.length, 2, '滿十分鐘再報')
  r.p.stop()
})

test('#8823 網頁：沒放慢、或後台太舊沒回秒數，照舊每分鐘報、不帶秒數', async () => {
  const plain = rig({ slow: false })
  plain.p.start()
  await new Promise(res => setImmediate(res))
  await plain.tick(PRESENCE_MS)
  assert.deepEqual(plain.calls.map(c => [c.via, 'next_within' in c.body]), [['ping', false], ['ping', false]])
  const old = rig({ slow: true, live: null })
  old.p.start()
  await new Promise(res => setImmediate(res))
  await old.tick(PRESENCE_MS)
  assert.equal(old.calls.length, 2, '後台沒說接受，就不放慢')
})

test('#8823 網頁：放慢中連線斷了（不再放慢），一分鐘內就回到每分鐘報、不帶秒數', async () => {
  const r = rig({ slow: true })
  r.p.start()
  await new Promise(res => setImmediate(res))
  r.state.slow = false
  await r.tick(PRESENCE_MS)
  assert.equal(r.calls.length, 2)
  assert.equal(r.calls[1].via, 'ping')
  assert.equal('next_within' in r.calls[1].body, false)
})

test('#8823 網頁的放慢訊號讀得出現在是不是放慢', () => {
  let t = 0
  const pace = createWebPace({ steadyMs: 0, now: () => t, show: () => {}, tell: () => {} })
  assert.equal(pace.slow(), false)
  pace.hear(PACE_SLOW)
  assert.equal(pace.slow(), true)
  pace.lost()
  assert.equal(pace.slow(), false)
})

test('#8918 網頁：在線回報失敗或跟著補漏那次後台沒收，就不再照十分鐘放慢，下一分鐘照原間隔報，並寫 log', async () => {
  for (const how of ['報失敗', '補漏帶的沒收']) {
    let now = 1_000_000
    let fail = false
    const calls = []
    const logs = []
    const p = createPresence({
      backend: {
        ping: async () => {},
        call: async (action, o) => { calls.push(o.body); if (fail) throw new Error('asn_presence HTTP 500'); return { ok: true, live_seconds: PRESENCE_LIVE_S } },
      },
      session: { signedIn: () => true },
      version: '0.4.26',
      screen: { visible: () => true, onVisibility: () => {} },
      win: { addEventListener: () => {}, removeEventListener: () => {} },
      setTimer: () => 1,
      clearTimer: () => {},
      now: () => now,
      log: (...a) => logs.push(a.join(' ')),
      slow: () => true,
    })
    p.start()
    await new Promise(res => setImmediate(res))
    now += 60_000
    await p.beat(false)
    assert.equal(calls.length, 1, `${how}：前提，後台接受十分鐘就不每分鐘報`)
    if (how === '報失敗') {
      fail = true
      await p.beat(true)
    } else {
      p.covered({ ok: false, error: 'internal' })
    }
    assert.ok(logs.some(l => l.includes('網頁在線回報失敗')), `${how}：寫 log`)
    fail = false
    const before = calls.length
    now += PRESENCE_MS
    await p.beat(false)
    assert.equal(calls.length, before + 1, `${how}：下一分鐘照原間隔報`)
    p.stop()
  }
})
