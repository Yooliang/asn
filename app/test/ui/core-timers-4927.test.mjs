import assert from 'node:assert/strict'
import test from 'node:test'
import { createCoreTimers } from '../../ui/lib/core/core-timers.mjs'

async function rig({ visible = true, readsDue = false } = {}) {
  let t = 1_000_000
  const n = { list: 0, inbox: 0, reads: 0 }
  const timers = []
  const realSetInterval = globalThis.setInterval
  globalThis.setInterval = (f, ms) => { timers.push({ f, ms }); return timers.length }
  const core = createCoreTimers({
    refreshList: async () => { n.list++ },
    pullInbox: async () => { n.inbox++ },
    syncReads: async () => { n.reads++ },
    readsDue: () => readsDue,
    failing: () => false,
    screen: { visible: () => visible, onFocus() {}, onVisibility() {} },
    now: () => t,
  })
  try { core.start(60_000, 120_000) } finally { globalThis.setInterval = realSetInterval }
  const tickList = async ms => { t += ms; timers[0].f(); for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)) }
  return { core, n, timers, tickList, jump: ms => { t += ms }, at: () => t }
}

test('#4927 名單門鈴重抓抵扣定時地板：鈴後不到一分鐘的定時輪不重抓，滿一分鐘補抓', async () => {
  const r = await rig()
  assert.equal(r.timers[0].ms, 10_000, '名單定時器切細，門鈴抵扣後最晚約 65 秒補抓')
  assert.equal(r.timers[1].ms, 120_000, '收信定時器不變')
  await r.tickList(60_000)
  assert.equal(r.n.list, 1, '沒有門鈴時照舊每分鐘抓一次')
  await r.tickList(50_000)
  r.core.list.mark()
  await r.tickList(10_000)
  assert.equal(r.n.list, 1, '門鈴剛重抓過，緊接著的定時輪不重抓')
  await r.tickList(40_000)
  assert.equal(r.n.list, 1, '距門鈴重抓 50 秒還不抓')
  await r.tickList(10_000)
  assert.equal(r.n.list, 2, '距門鈴重抓滿一分鐘補抓，新鮮度不靠等下一整輪')
})

test('#4927 門鈴與定時輪錯位：補抓距門鈴重抓不到 65 秒', async () => {
  const r = await rig()
  await r.tickList(60_000)
  assert.equal(r.n.list, 1)
  r.jump(1_000)
  r.core.list.mark()
  await r.tickList(9_000)
  for (let i = 0; i < 4; i++) await r.tickList(10_000)
  assert.equal(r.n.list, 1, '定時輪在距門鈴重抓 49 秒時還不抓')
  await r.tickList(10_000)
  assert.equal(r.n.list, 2, '距門鈴重抓 59 秒的定時輪就補抓，最壞不到 65 秒')
})

test('#4927 看得到時名單未到期不另外同步已讀', async () => {
  const r = await rig({ visible: true, readsDue: true })
  await r.tickList(60_000)
  assert.equal(r.n.list, 1)
  r.core.list.mark()
  for (let i = 0; i < 5; i++) await r.tickList(10_000)
  assert.equal(r.n.reads, 0, '可見時已讀跟著名單抓取同步，中間輪不新增請求')
})

test('#4927 名單定時器切細後，已讀同步仍最多一分鐘一次', async () => {
  const r = await rig({ visible: false, readsDue: true })
  r.core.list.mark()
  for (let i = 0; i < 6; i++) await r.tickList(10_000)
  assert.equal(r.n.list, 0, '看不到時名單照舊放慢')
  assert.equal(r.n.reads, 1, '切細的定時輪不能把已讀同步打成每 10 秒一次')
  await r.tickList(10_000)
  assert.equal(r.n.reads, 2, '滿一分鐘再同步一次')
})
