import assert from 'node:assert/strict'
import test from 'node:test'
import { createCoreTimers } from '../../ui/lib/core/core-timers.mjs'
import { createPacedQuery, sinceMs } from '../../ui/lib/core/paced-query.mjs'
import { createPresence } from '../../ui/lib/web/web-presence.mjs'

const HOUR = 3_600_000
const START = 100 * HOUR

test('sinceMs：往回跳超過 5 秒算很久以前；小幅校正與正常走照實算', () => {
  assert.equal(sinceMs(START, START - 8 * HOUR), Infinity)
  assert.equal(sinceMs(START, START - 3000), -3000)
  assert.equal(sinceMs(START, START + 60_000), 60_000)
  assert.equal(sinceMs(-Infinity, START), Infinity)
})

test('定時查詢：時間往回調 8 小時，下一次就查，之後照平常的間隔', async () => {
  let t = START, n = 0
  const q = createPacedQuery({ run: () => { n++ }, shownMs: 60_000, now: () => t })
  await q.tick()
  t -= 8 * HOUR
  assert.equal(await q.tick(), true)
  t += 10_000
  assert.equal(await q.tick(), false)
  t += 50_000
  assert.equal(await q.tick(), true)
  assert.equal(n, 3)
})

test('回到前景：時間往回調之後照樣補查，30 秒內不重複', async () => {
  let t = START, n = 0
  const q = createPacedQuery({ run: () => { n++ }, now: () => t })
  await q.wake()
  t -= 8 * HOUR
  await q.wake(); await q.wake()
  assert.equal(n, 2)
})

test('看不到視窗時的已讀同步：時間往回調之後照樣做', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let at = START, reads = 0
  const timers = createCoreTimers({
    refreshList: async () => {}, pullInbox: async () => {}, syncReads: async () => { reads++ }, readsDue: () => true, failing: () => false,
    screen: { visible: () => false, onFocus() {}, onVisibility() {} }, now: () => at,
  })
  const ids = timers.start(60_000, 120_000)
  const step = async () => { t.mock.timers.tick(10_000); for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)) }
  await step(); await step()
  assert.equal(reads, 1)
  at -= 8 * HOUR
  await step(); await step()
  assert.equal(reads, 2)
  ids.forEach(clearInterval)
})

test('網頁版的在線回報：時間往回調之後照樣回報', async () => {
  let t = START, sent = 0, beat
  const p = createPresence({
    backend: { ping: async () => { sent++ } }, session: { signedIn: () => true }, version: '1.0.0',
    screen: { visible: () => true, onVisibility() {} }, win: { addEventListener() {} }, setTimer: f => { beat = f; return 1 }, clearTimer() {}, now: () => t,
  })
  p.start()
  assert.equal(sent, 1)
  t -= 8 * HOUR
  beat()
  assert.equal(sent, 2)
})
