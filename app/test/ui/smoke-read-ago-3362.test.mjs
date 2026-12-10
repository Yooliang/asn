import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agoText } from '../../ui/lib/account/cloud-invite.mjs'
import { readMinute } from '../smoke/smoke-roster.mjs'

test('#3362 截圖假資料的「10 分鐘前」：起點在哪一秒、載頁慢幾秒都不會跳成 11 分鐘', () => {
  const minute = Date.parse('2026-12-11T03:00:00.000Z')
  for (const startMs of [0, 1, 29_999, 30_000, 58_000, 59_999]) {
    for (const loadMs of [0, 5_000, 20_000]) {
      const now = minute + startMs
      assert.equal(agoText(readMinute(now), now + loadMs), '10 分鐘前', `起點 ${startMs} 毫秒、載頁 ${loadMs} 毫秒`)
    }
  }
})
