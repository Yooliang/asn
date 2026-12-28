import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { friendId } from '../../ui/lib/partner-id.mjs'
import { memStore } from '../helpers.mjs'

const P = 'p_55ee4922d24e0b6ab12c', ID = friendId('W', P), BASE = Date.parse('2026-12-20T00:00:00Z')
const at = n => new Date(BASE + n * 60_000).toISOString()
const uid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const all = n => Array.from({ length: n }, (_, i) => i)

function phone(total, store = memStore()) {
  const w = { mail: [], asked: [], slow: null }
  const rows = all(total).map(n => ({ id: uid(n), ids: [uid(n)], dir: n % 2 ? 'them' : 'me', body: `第${n}則`, created_at: at(n) }))
  const letters = rows.filter(r => r.dir === 'them').map(r => ({ id: r.id, from_node: 'W', from_agent: 'W-政策', from_partner_id: P, to_agent: 'T-ASN', body: r.body, trust: 'member', created_at: r.created_at }))
  const core = new AsnCore({
    transport: {
      list: async () => ({ members: [{ id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'p', partner_id: P }] }] }),
      inbox: async () => ({ messages: w.mail.splice(0, 100) }), ack: async () => ({}), send: async () => ({}),
      history: async (node, agent, partner, before, limit) => {
        w.asked.push(before ?? null)
        if (!before) await w.slow
        return { messages: rows.filter(r => !before || r.created_at < before).slice(-(limit || 100)) }
      },
    },
    store, selfNode: 'T', windowName: 'T-ASN', pollMs: 0, rosterMs: 0,
  })
  const pull = async () => { w.mail = [...letters]; while (w.mail.length) await core.pull('t') }
  const seen = () => core.logOf(ID).filter(m => m.k === 'me' || m.k === 'them').map(m => Number(/\d+/.exec(m.text)[0]))
  return { w, core, pull, seen, store }
}
const opened = async (t, total, store) => { const p = phone(total, store); await p.core.refreshRoster(); t.after(() => p.core.stop()); return p }

test('#8508 沒存過這位的設備：舊信先收進來，第一次打開就把自己說的補齊', async t => {
  const p = await opened(t, 400)
  await p.pull()
  await p.core.syncHistory(ID)
  assert.deepEqual(p.seen(), all(400))
  assert.equal(p.w.asked.length, 3)
})

test('#8508 先讀到最近一頁，舊信才收進來：再打開就補齊；沒再打開、直接往上捲也補齊', async t => {
  const p = await opened(t, 400)
  await p.core.syncHistory(ID, { background: true })
  await p.pull()
  await p.core.syncHistory(ID)
  assert.deepEqual(p.seen(), all(400))

  const q = await opened(t, 400)
  await q.core.syncHistory(ID, { background: true })
  await q.pull()
  for (let i = 0; i < 20 && (await q.core.loadOlder(ID)).more; i++);
  assert.deepEqual(q.seen(), all(400))
})

test('#8508 正在讀最近一頁時舊信收進來：下一次照樣補齊', async t => {
  const p = await opened(t, 400)
  let go
  p.w.slow = new Promise(r => { go = r })
  const reading = p.core.syncHistory(ID)
  await p.pull()
  go(); await reading
  await p.core.syncHistory(ID, { force: true })
  assert.deepEqual(p.seen(), all(400))
})

test('#8508 補齊之後，再打開只問一次；對話很短的也只問一次', async t => {
  const p = await opened(t, 400)
  await p.pull()
  await p.core.syncHistory(ID)
  p.w.asked.length = 0
  await p.core.syncHistory(ID, { force: true })
  assert.equal(p.w.asked.length, 1)
  const q = await opened(t, 60)
  await q.pull()
  await q.core.syncHistory(ID)
  assert.deepEqual([q.seen().length, q.w.asked.length], [60, 1])
})
