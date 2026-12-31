import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { olderCursor } from '../../ui/lib/chat/history.mjs'
import { startFakeRelay, U, fid } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const NAME = 'T-ASN'
const FID = fid('W', 'W-政策')
const T0 = Date.parse('2026-10-20T00:00:00Z')
const row = (n, more = {}) => ({ id: U(1000 + n), ids: [U(1000 + n)], dir: 'them', body: `第${n}則`, created_at: new Date(T0 + n * 60_000).toISOString(), ...more })
const allowed = n => row(n, { body: '已同意', kind: 'sys:ask_allowed' })
const span = (from, to, make) => Array.from({ length: to - from }, (_, i) => make(from + i))

async function readAll(all) {
  const relay = await startFakeRelay({ node: 'T', members: [
    { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }], asn: [{ window_name: NAME, version: '0.4.0', status: 'online' }] },
    { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'p' }] },
  ] })
  const history = async (node, agent, partnerId, before, limit) => ({ messages: all.filter(r => !before || Date.parse(r.created_at) < Date.parse(before)).slice(-(limit || 100)) })
  const core = new AsnCore({ transport: { ...httpTransport(relay.url, NAME), history }, store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000, log: () => {} })
  try {
    await core.start()
    await core.syncHistory(FID, { force: true })
    let asked = 0
    while (asked < 30 && (await core.loadOlder(FID)).more) asked += 1
    return core.logOf(FID)
  } finally { await core.stop().catch(() => {}); await relay.close() }
}

test('#7724 中間連著 120 則「已同意」：往上捲仍載得到更早的訊息', async () => {
  const log = await readAll([...span(0, 30, row), ...span(30, 150, allowed), ...span(150, 210, row)])
  assert.equal(log.length, 210)
  assert.equal(log[0].text, '第0則')
  assert.equal(log.filter(m => m.k === 'sys').length, 120)
})

test('#7724 最近 100 則全是「已同意」：往上捲仍載得到前面的訊息', async () => {
  const log = await readAll([...span(0, 20, row), ...span(20, 150, allowed)])
  assert.equal(log.length, 150)
  assert.equal(log[0].text, '第0則')
})

test('#7724 只在這台寫的小字沒有後台編號，不拿來當往前載的位置', () => {
  assert.equal(olderCursor([{ k: 'sys', t: 1 }, { k: 'sys', t: 2, rid: undefined }, { k: 'them', t: 30, id: U(1) }]), 30)
  assert.equal(olderCursor([{ k: 'sys', t: 1 }]), null)
  assert.equal(olderCursor([{ k: 'sys', t: 5, rid: U(2) }, { k: 'them', t: 30, id: U(1) }]), 5)
})
