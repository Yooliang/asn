import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore, INBOX_PAGE } from '../../ui/lib/core/core.mjs'
import { PID, U, fid, withCodes } from '../fake-relay.mjs'
import { memStore } from '../helpers.mjs'

const NAME = 'T-ASN', FID = fid('W', 'W-政策'), NOW = Date.parse('2026-12-24T08:00:00Z')
const members = [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }], asn: [{ window_name: NAME, version: '0.4.15', status: 'online' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'p' }] },
].map(withCodes)
const mail = (n, extra = {}) => ({ id: U(3000 + n), from_node: 'W', from_agent: 'W-政策', from_partner_id: PID('W', 'W-政策'), to_agent: NAME, body: `第 ${n} 封`, created_at: new Date(NOW - (500 - n) * 60_000).toISOString(), ...extra })

async function withMailbox(box, fn) {
  const b = { box: [...box], pulls: 0, ackFails: false, stuck: false }
  const transport = {
    list: async () => ({ members }),
    inbox: async () => { b.pulls++; return { messages: b.box.slice(0, INBOX_PAGE) } },
    ack: async ids => { if (b.ackFails) throw new Error('HTTP 503'); if (!b.stuck) b.box = b.box.filter(m => !ids.includes(m.id)); return {} },
  }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000, backlogAfterMs: 5 * 60_000, now: () => NOW, log: () => {} })
  const notes = []
  core.on('notify', n => { if (n.kind === 'msg') notes.push(n) })
  try { await fn({ b, core, notes, texts: () => core.logOf(FID).map(m => m.text) }) } finally { await core.stop().catch(() => {}) }
}
const letters = n => Array.from({ length: n }, (_, i) => mail(i))

test('#7391 離線積了 130 封：回來一次收完，提示只跳一則、寫總數', async () => {
  await withMailbox(letters(130), async ({ b, core, notes, texts }) => {
    await core.pull('startup')
    assert.equal(b.box.length, 0)
    assert.equal(b.pulls, 3)
    assert.equal(texts().length, 130)
    assert.equal(texts().at(-1), '第 129 封')
    assert.deepEqual(notes.map(n => [n.digest, n.count]), [[true, 130]])
  })
})

test('#7391 不到一頁：照舊只問一次', async () => {
  await withMailbox(letters(20), async ({ b, core }) => {
    await core.pull('poll')
    assert.equal(b.pulls, 1)
    assert.equal(b.box.length, 0)
  })
})

test('#7391 整頁都不是寄給這個視窗、確認收信失敗、確認了還是同一頁：不會一直重問', async () => {
  await withMailbox(letters(60).map(m => ({ ...m, to_agent: '別人' })), async ({ b, core }) => {
    await core.pull('poll')
    assert.equal(b.pulls, 1)
  })
  await withMailbox(letters(60), async ({ b, core }) => {
    b.ackFails = true
    await core.pull('poll')
    assert.equal(b.pulls, 1)
  })
  await withMailbox(letters(60), async ({ b, core }) => {
    b.stuck = true
    await core.pull('poll')
    assert.equal(b.pulls, 2)
  })
})
