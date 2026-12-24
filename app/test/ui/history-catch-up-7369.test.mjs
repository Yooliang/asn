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
    if (before) rows = rows.filter(r => Date.parse(r.created_at) < Date.parse(before))
    return { messages: rows.slice(-(limit || 100)) }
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
  try { await fn({ open, close }) } finally { for (const core of opened) await core.stop().catch(() => {}); await relay.close() }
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
    b.total = 350
    await core.syncHistory(FID, { force: true })
    assert.equal(b.calls.length, 2)
    assert.deepEqual(numbers(core), range(200, 349))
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
