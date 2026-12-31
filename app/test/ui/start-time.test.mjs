import { test } from 'node:test'
import assert from 'node:assert/strict'
import { localStart } from '../../ui/lib/roster/start-time.mjs'
import { psmOf } from '../../ui/lib/roster/roster.mjs'

const inZone = (tz, fn) => {
  const was = process.env.TZ
  process.env.TZ = tz
  try { fn() } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was }
}
const NOW = Date.UTC(2026, 11, 25, 4, 0)

test('沒接管的視窗：啟動時間照看的人所在的時區寫，不露出 UTC', () => {
  inZone('Asia/Taipei', () => {
    assert.equal(localStart('偵測到，未接管 · 啟動 12-25 02:50 UTC', NOW), '偵測到，未接管 · 啟動 12-25 10:50')
    assert.equal(localStart('偵測到，未接管 · 啟動 12-24 20:05 UTC', NOW), '偵測到，未接管 · 啟動 12-25 04:05', '跨日')
  })
  inZone('America/New_York', () => assert.equal(localStart('偵測到，未接管 · 啟動 12-25 02:50 UTC', NOW), '偵測到，未接管 · 啟動 12-24 21:50'))
})

test('跨年：1 月看到 12 月啟動的，用去年算（夏令時間才不會差一小時）', () => {
  inZone('America/New_York', () => {
    assert.equal(localStart('啟動 07-01 12:00 UTC', Date.UTC(2027, 0, 2)), '啟動 07-01 08:00')
    assert.equal(localStart('啟動 12-31 23:30 UTC', Date.UTC(2027, 0, 1, 1)), '啟動 12-31 18:30')
  })
})

test('其他說明一個字都不動；名單上的個人訊息走同一個換算', () => {
  for (const s of ['', '背景工作 2 件', '偵測到，未接管', '說到 UTC 的說明']) assert.equal(localStart(s, NOW), s)
  assert.doesNotMatch(psmOf({ cwd_label: 'proj', detail: '偵測到，未接管 · 啟動 12-25 02:50 UTC' }), /UTC/)
})
