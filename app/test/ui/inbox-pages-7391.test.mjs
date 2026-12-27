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
  const b = { box: [...box], extra: [], pulls: 0, acks: 0, pullFailsAt: 0, ackFailsAt: 0, ackFails: false, stuck: false, onPull: () => {} }
  const transport = {
    list: async () => ({ members }),
    inbox: async () => { b.pulls++; b.onPull(); if (b.pulls === b.pullFailsAt) throw new Error('HTTP 503'); return { messages: [...b.box.slice(0, INBOX_PAGE), ...b.extra] } },
    ack: async ids => { b.acks++; if (b.ackFails || b.acks === b.ackFailsAt) throw new Error('HTTP 503'); if (!b.stuck) b.box = b.box.filter(m => !ids.includes(m.id)); return {} },
  }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000, backlogAfterMs: 5 * 60_000, now: () => NOW, log: () => {} })
  const notes = []
  core.on('notify', n => { if (n.kind === 'msg') notes.push(n) })
  try { await fn({ b, core, notes, texts: () => core.logOf(FID).map(m => m.text), unread: () => core.friends.get(FID)?.unread ?? 0 }) } finally { await core.stop().catch(() => {}) }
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
  await withMailbox(letters(60), async ({ b, core, notes, unread }) => {
    b.stuck = true
    await core.pull('poll')
    assert.equal(b.pulls, 2)
    assert.equal(unread(), 50, '同一批又回來一次，不算兩次未讀')
    assert.deepEqual(notes.map(n => n.count), [50])
  })
})

test('#7391 收信中又被叫來收一次：提示不重複', async () => {
  await withMailbox(letters(20), async ({ b, core, notes }) => {
    b.onPull = () => { if (b.pulls <= 3) void core.pull('doorbell') }
    await core.pull('startup')
    assert.ok(b.pulls > 1)
    assert.deepEqual(notes.map(n => n.count), [20])
  })
})

test('#7391 後面那一頁讀不到、或確認收信失敗：已經收進來的照樣提示，剩下的下一輪收完', async () => {
  await withMailbox(letters(130), async ({ b, core, notes, texts }) => {
    b.pullFailsAt = 2
    await core.pull('startup')
    assert.deepEqual(notes.map(n => n.count), [50])
    await core.pull('poll')
    assert.deepEqual(notes.map(n => n.count), [50, 80])
    assert.equal(texts().length, 130)
  })
  await withMailbox(letters(130), async ({ b, core, notes, texts, unread }) => {
    b.ackFailsAt = 2
    await core.pull('startup')
    assert.deepEqual(notes.map(n => n.count), [100])
    await core.pull('poll')
    assert.deepEqual([texts().length, unread(), b.box.length], [130, 130, 0])
  })
})

test('#7391 電腦版會把別處代收的信併在同一次回來，超過 50 封：一樣收到完', async () => {
  await withMailbox(letters(130), async ({ b, core, texts }) => {
    b.extra = [mail(400, { to_agent: '別人' })]
    await core.pull('startup')
    assert.equal(b.box.length, 0)
    assert.equal(texts().length, 130)
  })
})

test('#7391 分好幾頁時，最後一頁只剩一兩封也併進同一則提示', async () => {
  await withMailbox(letters(51), async ({ core, notes }) => {
    await core.pull('startup')
    assert.deepEqual(notes.map(n => [n.digest, n.count]), [[true, 51]])
  })
})
