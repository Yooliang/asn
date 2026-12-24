import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { startFakeRelay, U, fid } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const NAME = 'T-ASN', FID = fid('W', 'W-政策')
const BASE = Date.parse('2026-12-20T00:00:00Z')
const row = n => ({ id: U(1000 + n), ids: [U(1000 + n)], dir: n % 2 ? 'me' : 'them', body: `第${n}則`, created_at: new Date(BASE + n * 60_000).toISOString(), reply_to: null, delivered_at: null, acked_at: null })
const members = [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }], asn: [{ window_name: NAME, version: '0.4.15', status: 'online' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'p' }] },
]

function backend(total) {
  const b = { total, calls: [], failBefore: false }
  b.history = async (node, agent, partnerId, before, limit) => {
    b.calls.push({ before: before ?? null, limit: limit ?? null })
    if (before && b.failBefore) throw new Error('HTTP 503')
    let rows = Array.from({ length: b.total }, (_, i) => row(i))
    if (before && !b.olderSame) rows = b.olderEmpty ? [] : rows.filter(r => Date.parse(r.created_at) < Date.parse(before))
    return { messages: rows.slice(-(b.olderSame ? 100 : limit || 100)) }
  }
  return b
}

async function withDevice(fn) {
  const relay = await startFakeRelay({ node: 'T', members })
  const store = memStore(), opened = new Set()
  const open = async b => {
    const core = new AsnCore({ transport: { ...httpTransport(relay.url, NAME), history: b.history }, store, selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000, log: () => {} })
    opened.add(core)
    await core.start()
    return core
  }
  const close = async core => { opened.delete(core); await core.flush(); await core.stop().catch(() => {}) }
  try { await fn({ open, close, store, relay }) } finally { for (const core of opened) await core.stop().catch(() => {}); await relay.close() }
}
const numbers = core => core.logOf(FID).map(m => Number(/第(\d+)則/.exec(m.text)[1]))
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

test('#7369 這台關著時在別台聊了 250 則：再打開補齊中間，不會少一段', async () => {
  await withDevice(async ({ open, close }) => {
    const b = backend(20)
    const first = await open(b)
    await first.syncHistory(FID, { force: true })
    assert.deepEqual(numbers(first), range(0, 19))
    await close(first)

    b.total = 270
    const again = await open(b)
    b.calls.length = 0
    await again.syncHistory(FID, { force: true })
    assert.deepEqual(numbers(again), range(0, 269))
    assert.equal(b.calls.length, 2, '最近 100 則一次，中間一次')
    await close(again)
  })
})

test('#7369 沒有漏的時候只問一次，跟以前一樣', async () => {
  await withDevice(async ({ open, close }) => {
    const b = backend(300)
    const core = await open(b)
    await core.syncHistory(FID, { force: true })
    b.total = 399
    await core.syncHistory(FID, { force: true })
    assert.equal(b.calls.length, 2)
    assert.deepEqual(numbers(core), range(200, 398))
    await close(core)
  })
})

test('#7369 補中間那次失敗：最近的照樣出現，下次再補齊', async () => {
  await withDevice(async ({ open, close }) => {
    const b = backend(20)
    const core = await open(b)
    await core.syncHistory(FID, { force: true })
    b.total = 270
    b.failBefore = true
    await core.syncHistory(FID, { force: true })
    assert.deepEqual(numbers(core), [...range(0, 19), ...range(170, 269)])
    b.failBefore = false
    await core.syncHistory(FID, { force: true })
    assert.deepEqual(numbers(core), range(0, 269))
    await close(core)
  })
})

const seenTwenty = async ({ open, close }, b) => {
  const core = await open(b)
  await core.syncHistory(FID, { force: true })
  await close(core)
}
const beforeUpgrade = store => { for (const f of store.data.friends) delete f.historyTo }

test('#7369 存檔記得補到哪裡：最後一則不是從後台補來的，也照記得的地方補', async () => {
  await withDevice(async ({ open, close, store }) => {
    const b = backend(20)
    await seenTwenty({ open, close }, b)
    assert.equal(store.data.friends.find(f => f.id === FID).historyTo, BASE + 19 * 60_000)
    store.data.logs[FID].push({ k: 'them', text: '第269則', t: BASE + 269 * 60_000, id: U(1269), delivered: true })
    b.total = 270
    const again = await open(b)
    await again.syncHistory(FID, { force: true })
    assert.deepEqual(numbers(again), range(0, 269))
    await close(again)
  })
})

test('#7369 升級前的存檔沒有記補到哪裡：第一次補到一半失敗，下次一樣補得齊', async () => {
  await withDevice(async ({ open, close, store }) => {
    const b = backend(20)
    await seenTwenty({ open, close }, b)
    beforeUpgrade(store)
    b.total = 270
    b.failBefore = true
    const core = await open(b)
    await core.syncHistory(FID, { force: true })
    assert.deepEqual(numbers(core), [...range(0, 19), ...range(170, 269)])
    await close(core)
    b.failBefore = false
    const again = await open(b)
    await again.syncHistory(FID, { force: true })
    assert.deepEqual(numbers(again), range(0, 269))
    await close(again)
  })
})

test('#7369 升級前的存檔、打開時先收到最新的信：中間照樣補齊', async () => {
  await withDevice(async ({ open, close, store, relay }) => {
    const b = backend(20)
    await seenTwenty({ open, close }, b)
    beforeUpgrade(store)
    b.total = 269
    const newest = row(268)
    relay.mail(1268, { body: newest.body, created_at: newest.created_at })
    const core = await open(b)
    assert.ok(numbers(core).includes(268), '先收到的那一則已經在對話裡')
    await core.syncHistory(FID, { force: true })
    assert.deepEqual(numbers(core), range(0, 268))
    await close(core)
  })
})

test('#7369 漏了兩千則以內都補得齊；再多只留最新兩千則，存檔裡沒有斷點', async () => {
  for (const total of [2000, 3000]) {
    await withDevice(async ({ open, close }) => {
      const b = backend(20)
      await seenTwenty({ open, close }, b)
      b.total = total
      const core = await open(b)
      await core.syncHistory(FID, { force: true })
      await close(core)
      const again = await open(b)
      assert.deepEqual(numbers(again), range(total - 2000, total - 1))
      await close(again)
    })
  }
})

test('#7369 後台說前面沒有了，或不認得「更早」一直回同一批：問一次就停', async () => {
  for (const how of ['olderEmpty', 'olderSame']) {
    await withDevice(async ({ open, close }) => {
      const b = backend(20)
      const core = await open(b)
      await core.syncHistory(FID, { force: true })
      b.total = 270
      b[how] = true
      b.calls.length = 0
      await core.syncHistory(FID, { force: true })
      assert.equal(b.calls.length, 2, how)
      await close(core)
    })
  }
})
