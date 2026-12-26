import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { startFakeRelay, U, fid } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const NAME = 'T-ASN', FID = fid('W', 'W-政策')
const row = n => ({ id: U(1000 + n), ids: [U(1000 + n)], dir: n % 2 ? 'me' : 'them', body: `第${n}則`, created_at: new Date(Date.parse('2026-10-20T00:00:00Z') + n * 60_000).toISOString(), reply_to: null, delivered_at: null, acked_at: null })

async function withCore(history, fn) {
  const relay = await startFakeRelay({ node: 'T', members: [
    { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }] },
    { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'p' }] },
  ] })
  const core = new AsnCore({ transport: { ...httpTransport(relay.url, NAME), history }, store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000, log: () => {} })
  await core.start()
  try { await fn(core) } finally { await core.stop().catch(() => {}); await relay.close() }
}

test('這台第一次打開這個對話：最新一批回來就好，不多問更早的；往上捲才問', async () => {
  const all = Array.from({ length: 130 }, (_, n) => row(n)), calls = []
  let answer
  const held = new Promise(r => { answer = r })
  await withCore(async (node, agent, partnerId, before, limit) => {
    calls.push(before ?? '最新')
    await held
    return { messages: all.filter(x => !before || Date.parse(x.created_at) < Date.parse(before)).slice(-(limit || 50)) }
  }, async core => {
    const synced = core.syncHistory(FID), older = core.loadOlder(FID)
    answer()
    assert.deepEqual(await older, { more: true, added: 0 })
    assert.equal(await synced, 50)
    assert.deepEqual(calls, ['最新'])
    const r = await core.loadOlder(FID)
    assert.equal(r.more, true)
    assert.equal(calls.length, 2)
    assert.equal(core.logOf(FID)[0].text, '第31則')
  })
})

test('這台第一次打開、最新一批載不到：再問一次，還是不行才說載不到', async () => {
  const calls = []
  await withCore(async () => { calls.push(1); throw new Error('network error') }, async core => {
    const synced = core.syncHistory(FID)
    assert.deepEqual(await core.loadOlder(FID), { more: true, added: 0, error: true })
    await synced
    assert.equal(calls.length, 2)
  })
})
