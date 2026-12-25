import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EMPTY_PINS, isPinned, togglePin } from '../../ui/lib/chat/chat-pins.mjs'
import { syncPinsOnce } from '../../ui/lib/chat/pins-sync.mjs'

const CHAT = 'room:g1', NOW = 1_800_000_000_000, HOUR = 3_600_000

function account() {
  let saved = null
  const api = {
    get: async () => ({ pins: saved }),
    set: async body => {
      if (saved && body.rev !== saved.rev + 1) return { pins: saved, stale: true }
      saved = body
      return { pins: saved }
    },
  }
  return skew => {
    let mine = EMPTY_PINS
    return {
      press: at => { mine = togglePin(mine, CHAT, at + skew).state },
      sync: async () => { mine = (await syncPinsOnce({ getLocal: () => mine, api, wait: async () => {} })).state ?? mine },
      pinned: () => isPinned(mine, CHAT),
    }
  }
}

async function pressThenBothSync(who, other, at) {
  who.press(at)
  await who.sync()
  await other.sync()
}

for (const [name, first, second] of [['先按的那台快一小時', HOUR, 0], ['後按的那台慢一年', 0, -365 * 24 * HOUR], ['兩台都準', 0, 0]]) {
  test(`#7984 ${name}：看到釘選之後才按取消，兩台都取消；再釘一次，兩台都釘著`, async () => {
    const device = account(), a = device(first), b = device(second)
    await pressThenBothSync(a, b, NOW)
    assert.deepEqual([a.pinned(), b.pinned()], [true, true])
    await pressThenBothSync(b, a, NOW + 60_000)
    assert.deepEqual([a.pinned(), b.pinned()], [false, false])
    await pressThenBothSync(b, a, NOW + 120_000)
    assert.deepEqual([a.pinned(), b.pinned()], [true, true])
    await pressThenBothSync(a, b, NOW + 180_000)
    assert.deepEqual([a.pinned(), b.pinned()], [false, false])
  })
}

test('#7984 時間都準時照舊看誰後按：離線那台先釘、另一台後取消，晚一點才同步也是沒釘', async () => {
  const device = account(), a = device(0), b = device(0)
  await pressThenBothSync(a, b, NOW)
  a.press(NOW + 1000)
  a.press(NOW + 2000)
  b.press(NOW + 3000)
  await b.sync()
  await a.sync()
  await b.sync()
  assert.deepEqual([a.pinned(), b.pinned()], [false, false])
})
