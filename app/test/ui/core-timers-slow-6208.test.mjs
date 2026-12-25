import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { AsnCore } from '../../ui/lib/core/core.mjs'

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

test('#6208 沒收過通知（旗標關、網頁）：收信照原節奏每小時 30 次', async t => {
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

test('#6208 接線：電腦與手機共用的清單頁收到 relay-pace 就交給核心', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/chat-open.mjs', import.meta.url), 'utf8')
  assert.match(src, /core\.on\('relay-pace', p => core\.paced\.setPace\(p\)\)/)
})
