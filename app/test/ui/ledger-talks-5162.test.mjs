import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withoutHeldTalk } from '../../../supabase/functions/_shared/held_rows.ts'
import { createLedgerGate } from '../../ui/lib/link/ledger-gate.mjs'
import { createMemoryLedger } from '../../ui/lib/link/ledger-memory.mjs'
import { withTalkLedger } from '../../ui/lib/link/ledger-talks.mjs'
import { makeRelayApi } from '../../ui/lib/core/tauri.mjs'
import { historyBody } from '../../ui/lib/web/web-requests.mjs'
import { DEFAULT_IMPLS, transportsFor } from '../../ui/shells/transports.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { U } from '../fake-relay.mjs'

const PID = 'p_0123456789abcdef0123'
const NOW_ROOM = 'dm-0123456789abcdef0123', OLD_ROOM = 'dm-aaaaaaaaaaaaaaaaaaaa'
const at = n => new Date(Date.parse('2026-12-29T01:00:00Z') + n * 1000).toISOString()

function dice(seed) {
  let s = seed
  return n => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor((s / 2147483648) * n) }
}

function backend({ knowsHeld = true } = {}) {
  const rows = [], asked = []
  const say = (over = {}) => {
    const n = rows.length + 1
    const room = over.room === undefined ? NOW_ROOM : over.room
    const seq = room ? (rows.findLast(r => r.room === room)?.seq ?? 0) + 1 + (over.skip ?? 0) : 0
    rows.push({ id: U(n), fanout_id: null, ids: [U(n)], dir: n % 2 ? 'me' : 'them', body: `第 ${n} 則`, reply_to: null, created_at: at(n), delivered_at: null, acked_at: null, from_node: 'W', kind: null, from_owner: true, from_node_name: '工作機', attachments: [], ...(room ? { room, seq } : {}) })
    return n
  }
  const api = makeRelayApi(async (cmd, args) => {
    assert.equal(cmd, 'relay_chat_history')
    const body = historyBody(args)
    asked.push(args)
    const got = rows.filter(r => !body.before || r.created_at < body.before).slice(-(body.limit ?? 100))
    return structuredClone({ messages: knowsHeld ? withoutHeldTalk(got, body.held) : got })
  })
  return { rows, asked, say, api, read: n => { rows[n - 1].acked_at = at(9999) } }
}

const linesOf = t => { const lines = []; t.mock.method(console, 'info', (...a) => { lines.push(a.join(' ')) }); return lines }
const reader = (b, { on = true, keep } = {}) => {
  const gate = createLedgerGate({ ledger: createMemoryLedger({ keep }) })
  gate.note({ dm_rooms: on })
  return { gate, api: withTalkLedger(b.api, gate) }
}
const page = (...rest) => ['W', 'W-政策', PID, ...rest]

for (const [name, keep] of [['一般', undefined], ['記憶體只留 6 則', 6]]) {
  test(`好友對話的歷史：從帳本讀和從後台讀，每一次回來的都逐字相同，也沒有多問：${name}`, async t => {
    const lines = linesOf(t)
    let borrowed = 0
    for (let seed = 1; seed <= 40; seed++) {
      const roll = dice(seed), b = backend(), { api, gate } = reader(b, { keep })
      for (let i = 0; i < 4; i++) b.say({ room: null })
      for (let step = 0; step < 40; step++) {
        const kind = roll(8)
        if (kind === 0) { for (let i = roll(12); i > 0; i--) b.say() }
        else if (kind === 1) b.say({ skip: 1 })
        else if (kind === 2) b.say({ room: OLD_ROOM })
        else if (kind === 3) b.read(1 + roll(b.rows.length))
        else if (kind === 4 && roll(4) === 0) gate.forget()
        const before = roll(3) === 0 ? b.rows[roll(b.rows.length)].created_at : undefined
        const limit = [undefined, 3, 20][roll(3)]
        const n = b.asked.length
        const got = await api.history(...page(before, limit))
        assert.equal(b.asked.length, n + 1)
        assert.deepEqual(got, await b.api.history(...page(before, limit)), `種子 ${seed} 第 ${step} 步`)
      }
      borrowed += b.asked.filter(a => a.held).length
    }
    assert.ok(borrowed > 100, `真的有從帳本拿（${borrowed}）`)
    assert.deepEqual(lines, [])
  })
}

test('同一段歷史再問一次：告訴後台帳本有哪一段，內文不再傳一次', async () => {
  const b = backend(), { api } = reader(b)
  b.say(); b.say()
  await api.history(...page())
  b.say()
  const r = await api.history(...page())
  assert.deepEqual(b.asked.map(a => a.held), [undefined, { room: NOW_ROOM, from: 1, to: 2 }])
  assert.deepEqual(r.messages.map(m => m.body), ['第 1 則', '第 2 則', '第 3 則'])
})

test('開關關著：交給後台的參數和現在逐字相同', async () => {
  const b = backend(), { api } = reader(b, { on: false })
  b.say()
  await api.history(...page())
  await api.history(...page(at(9), 5))
  assert.deepEqual(b.asked, [{ node: 'W', agent: 'W-政策', partnerId: PID, before: null, limit: null }, { node: 'W', agent: 'W-政策', partnerId: PID, before: at(9), limit: 5 }])
})

test('兩位夥伴各讀各的，不會拿到對方那一段', async () => {
  const b = backend(), { api } = reader(b)
  b.say()
  await api.history(...page())
  await api.history('W', 'W-別人', 'p_ffffffffffffffffffff')
  assert.equal(b.asked[1].held, undefined)
})

test('後台少給了帳本沒有的那則：整段再問一次，記一行', async t => {
  const b = backend(), lines = linesOf(t)
  b.say(); b.say()
  const ledger = { read: () => ({ messages: [{ seq: 2, msg: { body: '第 2 則' } }, { seq: 3, msg: { body: '沒這則' } }], missing: [] }), take: () => true }
  const gate = createLedgerGate({ ledger })
  gate.note({ dm_rooms: true })
  const odd = { ...b.api, history: async (...a) => { const r = await b.api.history(...a); return a[5] ? { messages: r.messages.map(({ body: _b, ...m }) => m) } : r } }
  const api = withTalkLedger(odd, gate)
  await api.history(...page())
  const r = await api.history(...page())
  assert.deepEqual(r.messages.map(m => m.body), ['第 1 則', '第 2 則'])
  assert.equal(b.asked.length, 3)
  assert.equal(lines.length, 1)
})

test('別的對話同一號少了內文：不拿手上這個對話的來頂，整段再問一次', async t => {
  const b = backend(), lines = linesOf(t)
  b.say({ room: OLD_ROOM }); b.say()
  const { gate } = reader(b)
  const odd = { ...b.api, history: async (...a) => { const r = await b.api.history(...a); return a[5] ? { messages: r.messages.map(({ body: _b, ...m }) => m) } : r } }
  const api = withTalkLedger(odd, gate)
  await api.history(...page())
  assert.deepEqual((await api.history(...page())).messages.map(m => m.body), ['第 1 則', '第 2 則'])
  assert.equal(lines.length, 1)
})

test('登出時還在路上的歷史，回來後不寫回；下一位讀過的那一段也不受影響', async () => {
  const b = backend(), gate = createLedgerGate({ ledger: createMemoryLedger() })
  gate.note({ dm_rooms: true })
  let release = null
  const slow = { ...b.api, history: async (...a) => { const r = await b.api.history(...a); if (release === null) await new Promise(go => { release = go }); return r } }
  const api = withTalkLedger(slow, gate)
  b.say({ room: OLD_ROOM })
  const late = api.history(...page())
  while (release === null) await new Promise(setImmediate)
  gate.forget()
  b.say()
  await api.history(...page())
  release()
  await late
  assert.deepEqual((await gate.heldTail(OLD_ROOM)).to, 0)
  await api.history(...page())
  assert.deepEqual(b.asked.at(-1).held, { room: NOW_ROOM, from: 1, to: 1 })
})

test('往前翻到別的對話那幾頁，不會忘了現在這個對話帳本有哪一段', async () => {
  const b = backend(), { api } = reader(b)
  b.say({ room: OLD_ROOM }); b.say({ room: OLD_ROOM }); b.say()
  await api.history(...page())
  await api.history(...page(b.rows[2].created_at, 2))
  await api.history(...page())
  assert.equal(b.asked.at(-1).held.room, NOW_ROOM)
})

test('舊後台不認得帳本範圍：照給的用，不多問', async () => {
  const b = backend({ knowsHeld: false }), { api } = reader(b)
  b.say()
  await api.history(...page())
  assert.deepEqual((await api.history(...page())).messages.map(m => m.body), ['第 1 則'])
  assert.equal(b.asked.length, 2)
})

test('網頁的傳輸層：好友對話和群組用同一份帳本，開關跟著群組列表，登出一起清', async () => {
  const b = backend()
  b.say()
  const rooms = { ...DEFAULT_IMPLS.web.rooms, rooms: async () => ({ rooms: [], dm_rooms: true }) }
  const web = transportsFor(capsWeb, { ...DEFAULT_IMPLS, web: { ...DEFAULT_IMPLS.web, relay: { ...DEFAULT_IMPLS.web.relay, history: b.api.history }, rooms } })
  await web.relay.history(...page()); await web.relay.history(...page())
  await web.rooms.rooms()
  await web.relay.history(...page()); await web.relay.history(...page())
  web.forgetLedger()
  await web.relay.history(...page())
  assert.deepEqual(b.asked.map(a => a.held?.to), [undefined, undefined, undefined, 1, undefined])
})

test('網頁送給後台的帳本範圍只有對話、起、迄三樣；沒有就不帶', () => {
  const asked = held => historyBody({ node: 'W', held })
  assert.deepEqual(asked({ room: NOW_ROOM, from: 1, to: 2, more: 1 }).held, { room: NOW_ROOM, from: 1, to: 2 })
  for (const held of [undefined, null, { to: 0 }]) assert.equal('held' in asked(held), false)
})

test('電腦的橋先收到最新那則、本人還沒看過：前面存好的照樣算數，不整頁重抓', async () => {
  const row = seq => ({ seq, msg: { body: `第 ${seq} 則` } })
  const held = async (messages, missing) => {
    const gate = createLedgerGate({ ledger: { read: () => ({ messages, missing }) } })
    const { from, to } = await gate.heldTail(NOW_ROOM)
    return [from, to]
  }
  assert.deepEqual(await held([row(1), row(2)], [[3, 3]]), [1, 2])
  assert.deepEqual(await held([row(1), row(4), row(5)], [[2, 3], [6, 9]]), [4, 5])
  assert.deepEqual(await held([], [[1, 9]]), [0, 0])
})
