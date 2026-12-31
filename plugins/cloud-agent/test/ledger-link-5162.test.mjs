import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { U } from '../../../supabase/test/_skill_fake_relay.mjs'
import { runPython, repoDir, sleep } from './_helpers.mjs'
import { linkWorld, mailFrame } from './_link-world.mjs'

const SEQ = 1_766_542_269
const seat = { delivered_seq: 0, acked_seq: 0, acked_ahead: [] }

async function pairWorld() {
  const w = await linkWorld({ env: { ASN_CLOUD_LINK: '1', ASN_CLOUD_NAMES: '小真' } })
  const said = []
  w.say = seq => { const m = { id: U(seq), room: 'dm-1', seq, from_node: 'W', from_agent: '主線', to_agent: '小真', body: `信${seq}`, created_at: '2026-12-28T00:00:00Z', trust: 'member', expects_reply: true }; said.push(m); return m }
  w.st.extra = (action, p) => {
    if (action === 'inbox') return [200, { messages: said }]
    if (action === 'room_list') return [200, { rooms: [], dm_rooms: true, pairs: [{ room: 'dm-1', key: 'p:p_1', last_seq: said.length, read_seq: 0, visible_from_seq: 0, cursor: seat }] }]
    if (action === 'room_read' && p.by_node) {
      const messages = said.filter(m => m.seq > p.since).map(m => ({ seq: m.seq, at: m.created_at, from: 'n:W/主線', body: m.body, for_me: true, legacy_id: m.id, expects_reply: true, trust: 'member' }))
      return [200, { kind: 'pair', room: 'dm-1', last_seq: said.length, full: false, messages, views: [{ id: 'p:p_1', agent: '小真', visible_from_seq: 0, read_seq: 0, cursor: seat, messages: messages.map(m => ({ seq: m.seq })) }] }]
    }
    return action.startsWith('room_') ? [200, { ok: true }] : null
  }
  w.hot = () => { try { return fs.readFileSync(w.file('ledger/rooms/dm-1.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).seq) } catch { return [] } }
  return w
}

test('#5162 帳本開著、即時連線也開著：兩人對話的信推下來時當成門鈴，照樣從帳本收，不另存一份、不替還沒做的信確認；游標照記', async () => {
  const w = await pairWorld()
  try {
    const conn = await w.linked(1)
    await w.until(() => fs.existsSync(w.file('ledger/rooms')), '帳本打開')
    for (const i of [1, 2]) {
      conn.push(mailFrame(SEQ + i, w.say(i)))
      await w.until(() => w.hot().length === i, `第 ${i} 封進帳本`)
      await w.quiet()
    }
    await w.until(() => w.cursor()?.cursor === SEQ + 2, '下行序號照記')
    await w.quiet()
    assert.deepEqual([w.hot(), w.rows(), w.st.acks], [[1, 2], [], []])
  } finally { await w.close() }
})

test('#5162 帳本那一輪拉到一半又推來一封：補到哪從那一輪開始前算，接著再拉一次，不等下一次輪詢', async () => {
  const w = await pairWorld()
  try {
    const conn = await w.linked(1), real = w.st.extra
    let second = null
    w.st.extra = (action, p) => {
      const got = real(action, p)
      if (action === 'room_delivered' && !second) { second = w.say(2); conn.push(mailFrame(SEQ + 2, second)) }
      return got
    }
    conn.push(mailFrame(SEQ + 1, w.say(1)))
    await w.until(() => w.hot().length === 2, '第二封也進帳本')
    await w.until(() => w.cursor()?.cursor === SEQ + 2, '補完才往前記')
  } finally { await w.close() }
})

test('#5162 只有別台讀到哪動了的門鈴不拉信；真的有信的照拉（Node 與 Muse 一樣）', async () => {
  const w = await linkWorld({ bell: true })
  try {
    await w.until(() => w.log().includes('doorbell joined') && w.count('inbox') > 0, '門鈴接上')
    await w.quiet()
    const before = w.count('inbox')
    w.ring({ kind: 'sync' })
    await sleep(500)
    assert.equal(w.count('inbox'), before)
    w.ring({ kind: 'mail' })
    await w.until(() => w.count('inbox') > before, '有信就拉')
  } finally { await w.close() }
  const code = "import sys; sys.path.insert(0, sys.argv[1]); import bell_poll as b; print([b.wakes_mail({'event': 'broadcast', 'payload': {'event': 'bell', 'payload': {'kind': k}}}) for k in ('sync', 'mail', 'room')])"
  assert.equal((await runPython(['-c', code, `${repoDir}/plugins/muse`], process.env)).stdout.trim(), '[False, True, True]')
})
