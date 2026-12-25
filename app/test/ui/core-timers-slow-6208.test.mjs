import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createCoreTimers } from '../../ui/lib/core/core-timers.mjs'
import { createListPace } from '../../ui/lib/core/paced-query.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const SLOW = { mail_ms: 600_000, for_ms: 150_000, pull: false }
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }

async function boot(t, { pollMs = 120_000 } = {}) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 })
  const n = { list: 0, inbox: 0 }
  const core = new AsnCore({
    transport: { list: async () => { n.list++; return { members: [] } }, inbox: async () => { n.inbox++; return { messages: [] } }, ack: async () => {}, send: async () => ({}), readSync: async () => ({ marks: {} }), sentStatus: async () => [] },
    store: { load: async () => null, save: async () => {} }, selfNode: 'T', windowName: 'me', pollMs,
  })
  await core.start()
  await settle()
  t.after(() => core.stop())
  const during = async (ms, told = () => {}) => {
    const before = { ...n }
    for (let i = 0; i < ms / 1000; i++) {
      if (i % 60 === 0) told()
      t.mock.timers.tick(1000)
      await settle()
    }
    return { list: n.list - before.list, inbox: n.inbox - before.inbox }
  }
  return { core, n, during }
}

test('#6208 沒收過通知（旗標關）：收信照原節奏每小時 30 次', async t => {
  const h = await boot(t)
  assert.deepEqual(await h.during(HOUR), { list: 60, inbox: 30 })
})

test('#6208 連線健康：收信每小時 6 次，名單回報與名單查詢不變；回復後照原節奏', async t => {
  const h = await boot(t)
  assert.deepEqual(await h.during(HOUR, () => h.core.paced.setPace(SLOW)), { list: 60, inbox: 6 })
  h.core.paced.setPace({ mail_ms: null, for_ms: 0, pull: true })
  assert.deepEqual(await h.during(HOUR), { list: 60, inbox: 30 })
})

test('#6208 斷線的通知一到就立刻補收一次，不等下一輪；手機進背景的不補收', async t => {
  const h = await boot(t)
  await h.during(5 * MIN, () => h.core.paced.setPace(SLOW))
  const before = h.n.inbox
  h.core.paced.setPace({ mail_ms: null, for_ms: 0, pull: false })
  await settle()
  assert.equal(h.n.inbox, before)
  h.core.paced.setPace(SLOW)
  h.core.paced.setPace({ mail_ms: null, for_ms: 0, pull: true })
  await settle()
  assert.equal(h.n.inbox, before + 1)
})

test('#6208 後面沒再收到通知（漏了、本機程式停住、手機解凍）：期限到就自己回原節奏', async t => {
  const h = await boot(t)
  h.core.paced.setPace(SLOW)
  assert.deepEqual((await h.during(2 * MIN + 20_000)).inbox, 0)
  assert.ok((await h.during(30_000)).inbox === 1, '期限一到，已經超過兩分鐘就補')
  assert.equal((await h.during(20 * MIN)).inbox, 10)
})

test('#6208 內容不對的通知當作沒放慢；本來就更慢的不會變快；停掉之後不再收', async t => {
  const h = await boot(t, { pollMs: 900_000 })
  assert.equal((await h.during(HOUR, () => h.core.paced.setPace(SLOW))).inbox, 4)
  for (const bad of [null, {}, { mail_ms: 'x', for_ms: 1 }, { mail_ms: 600_000 }, { mail_ms: -1, for_ms: 1, pull: 'true' }]) h.core.paced.setPace(bad)
  await h.core.stop()
  const before = h.n.inbox
  h.core.paced.setPace({ mail_ms: null, for_ms: 0, pull: true })
  await settle()
  assert.equal(h.n.inbox, before)
})

test('#6208 接線：電腦與手機共用的清單頁收到 relay-pace 就交給核心與名單等五樣的節奏', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/chat-open.mjs', import.meta.url), 'utf8')
  assert.match(src, /core\.on\('relay-pace', p => \{ core\.paced\.setPace\(p\); listPace\.set\(p\) \}\)/)
})

test('#8010 名單放慢時有紅點等別台已讀：看得到也照每分鐘只同步已讀；沒紅點或沒放慢就不多問', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })
  const n = { list: 0, reads: 0 }
  const due = { on: true }
  const listPace = createListPace()
  const core = createCoreTimers({ refreshList: async () => { n.list++; if (due.on) n.reads++ }, pullInbox: async () => {}, syncReads: async () => { n.reads++ }, readsDue: () => due.on, failing: () => false, listPace })
  core.list.mark()
  const timers = core.start(MIN, 2 * MIN)
  t.after(() => { timers.forEach(clearInterval); core.stop() })
  const during = async (ms, told = () => {}) => {
    const from = { ...n }
    for (let i = 0; i < ms / 10_000; i++) { if (i % 6 === 0) told(); t.mock.timers.tick(10_000); await settle() }
    return { list: n.list - from.list, reads: n.reads - from.reads }
  }
  assert.deepEqual(await during(HOUR), { list: 60, reads: 60 })
  const slow = () => listPace.set({ ...SLOW, list_ms: 5 * MIN })
  await during(5 * MIN, slow)
  assert.deepEqual(await during(HOUR, slow), { list: 12, reads: 60 })
  due.on = false
  assert.deepEqual(await during(HOUR, slow), { list: 12, reads: 0 })
})

test('#8010 放慢中電腦時間往回跳 8 小時：名單等五樣的節奏馬上回原來的；小幅校正不算；下一次通知照樣放慢並補拉一次', () => {
  let clock = 100 * HOUR, pulls = 0
  const pace = createListPace({ now: () => clock })
  pace.onTurn(() => { pulls++ })
  pace.set({ ...SLOW, list_ms: 5 * MIN })
  clock -= 3000
  assert.equal(pace.ms(MIN), 5 * MIN)
  clock -= 8 * HOUR
  assert.equal(pace.ms(MIN), MIN)
  assert.equal(pulls, 1)
  pace.set({ ...SLOW, list_ms: 5 * MIN })
  assert.equal(pace.ms(MIN), 5 * MIN)
  assert.equal(pulls, 2)
  clock += 150_000
  assert.equal(pace.ms(MIN), MIN)
})

test('#8010 放慢中電腦時間往回跳 8 小時：收信也回原節奏，不會停在十分鐘', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })
  let back = 0, inbox = 0
  const core = createCoreTimers({ refreshList: async () => {}, pullInbox: async () => { inbox++ }, syncReads: async () => {}, readsDue: () => false, failing: () => false, now: () => Date.now() + 100 * HOUR - back })
  const timers = core.start(MIN, 2 * MIN)
  t.after(() => { timers.forEach(clearInterval); core.stop() })
  core.setPace(SLOW)
  back = 8 * HOUR
  await core.inbox.wake(true)
  inbox = 0
  for (let i = 0; i < 120; i++) { t.mock.timers.tick(10_000); await settle() }
  assert.equal(inbox, 10)
})
