import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPresence, PRESENCE_HIDDEN_MS } from '../../ui/lib/web/web-presence.mjs'

test('#8009 網頁看不到時在線回報 240 秒一次，不卡在後台五分鐘離線窗邊上', async () => {
  assert.equal(PRESENCE_HIDDEN_MS, 240_000)
  let now = 1_000_000
  let sent = 0
  const p = createPresence({
    backend: { ping: async () => { sent++ } },
    session: { signedIn: () => true },
    version: '1',
    screen: { visible: () => false, onVisibility: () => {} },
    win: { addEventListener: () => {}, removeEventListener: () => {} },
    setTimer: () => 1,
    clearTimer: () => {},
    now: () => now,
  })
  p.start()
  await Promise.resolve()
  assert.equal(sent, 1, '啟動先報一次')
  for (const step of [60_000, 60_000, 60_000]) { now += step; await p.beat(false) }
  assert.equal(sent, 1, '還沒滿 240 秒不重報')
  now += 60_000
  await p.beat(false)
  assert.equal(sent, 2, '滿 240 秒就報，不等到 300 秒')
  p.stop()
})
