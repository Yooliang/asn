import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createDmState, withPairs } from '../../ui/lib/chat/pair-transport.mjs'
import { createPostText, createUnsent } from '../../ui/lib/chat/unsent.mjs'
import { startFakeRelay, U, fid } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const NAME = 'T-ASN', WID = fid('W', 'W-政策'), ROOM = 'dm-0123456789abcdef0123'
const roster = () => [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }], asn: [{ window_name: NAME, version: '0.4.0', status: 'online' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'p' }] },
]

async function open(t, { on = true } = {}) {
  const relay = await startFakeRelay({ node: 'T', members: roster() })
  const http = httpTransport(relay.url, NAME)
  const arrived = [], clock = { t: 0 }, lose = { next: false }, dm = createDmState()
  const take = body => {
    const had = arrived.find(m => m.client_id === body.client_id)
    if (!had) arrived.push({ ...body, id: U(700 + arrived.length) })
    if (lose.next) { lose.next = false; throw new Error('連線失敗：逾時') }
    return had ? { id: had.id, seq: 0, duplicate: true } : { id: arrived.at(-1).id, seq: arrived.length }
  }
  const base = {
    ...http,
    send: async p => take({ via: 'send', body: p.body, client_id: p.client_id }),
    pair: async (action, b) => (action === 'pair_open' ? { room: ROOM } : take({ via: action, body: b.body, client_id: b.client_id })),
  }
  dm.note({ dm_rooms: on })
  const now = () => Date.now() + clock.t
  const start = async (saved = memStore()) => {
    const core = new AsnCore({ transport: withPairs(base, { dm }), store: saved, selfNode: 'T', windowName: NAME, now, pollMs: 60_000, rosterMs: 60_000, log: () => {} })
    const unsent = createUnsent({ post: createPostText({ hub: null, getCore: () => core }), now })
    await core.start()
    return { core, unsent, store: saved, rows: () => unsent.rows(WID, core.logOf(WID)), retry: () => unsent.act(WID, unsent.rows(WID, core.logOf(WID))[0].n, 'retry') }
  }
  const running = []
  t.after(async () => { for (const s of running) await s.core.stop(); await relay.close() })
  return { arrived, clock, lose, dm, start: async saved => { const s = await start(saved); running.push(s); return s } }
}

test('#8509 其實送到了、畫面說沒送到：過十分鐘才按、關掉重開才按、走舊路寄的換新路再按，夥伴都只收到一次', async t => {
  for (const how of ['過了十一分鐘', '關掉重開', '換新路']) {
    const w = await open(t, { on: how !== '換新路' })
    let s = await w.start()
    w.lose.next = true
    assert.equal((await s.unsent.send(WID, '寄報表')).ok, false)
    assert.equal(s.rows().length, 1)
    if (how === '過了十一分鐘') w.clock.t += 11 * 60_000
    if (how === '換新路') w.dm.note({ dm_rooms: true })
    if (how === '關掉重開') { const kept = s.unsent.saved(); s = await w.start(s.store); s.unsent.restore(kept.unsent) }
    await s.retry()
    assert.deepEqual([w.arrived.map(m => m.body), s.rows().length], [['寄報表'], 0], how)
  }
})

test('#8509 同一句話說兩次是兩則：第一句其實送到了，再說一次「繼續」不會被當成重寄', async t => {
  const w = await open(t), s = await w.start()
  w.lose.next = true
  await s.unsent.send(WID, '繼續')
  assert.equal((await s.unsent.send(WID, '繼續')).ok, true)
  assert.deepEqual(w.arrived.map(m => m.body), ['繼續', '繼續'])
  assert.notEqual(w.arrived[0].client_id, w.arrived[1].client_id)
})

function wire(answers) {
  const calls = [], dm = createDmState()
  dm.note({ dm_rooms: true })
  const act = (action, x) => { calls.push([action, x]); const a = answers[action]; if (a instanceof Error) throw a; return a }
  return { calls, dm, t: withPairs({ send: async p => act('send', p), pair: async (action, b) => act(action, b) }, { dm, newId: () => U(9) }) }
}
const LETTER = { to_node: 'W', to_agent: 'W-政策', body: '嗨', client_id: U(5) }
const err = (message, code) => Object.assign(new Error(message), code ? { code } : {})
const OPEN = { room: ROOM, key: 'u:x' }

test('#8509 後台說這則早就收過：沒有序號也算寄出；不是重寄卻沒有序號還是算失敗', async () => {
  for (const seq of [{}, { seq: 0 }, { seq: 4 }]) {
    const w = wire({ pair_open: OPEN, room_post: { id: U(7), duplicate: true, ...seq } })
    assert.deepEqual(await w.t.send(LETTER), { id: U(7) })
    assert.equal(w.calls.at(-1)[1].client_id, U(5))
  }
  await assert.rejects(wire({ pair_open: OPEN, room_post: { id: U(7) } }).t.send(LETTER), /沒有回寄出的序號/)
  await assert.rejects(wire({ pair_open: OPEN, room_post: { duplicate: true, seq: 4 } }).t.send(LETTER), /沒有回寄出的序號/)
  const old = wire({ pair_open: OPEN, room_post: { id: U(7), seq: 1 } })
  await old.t.send({ ...LETTER, client_id: undefined })
  assert.equal(old.calls.at(-1)[1].client_id, U(9))
})

test('#8509 確定還沒寄出才退回舊路，原封不動交過去；開關關了記下來，其他原因不動開關', async () => {
  const cases = [
    ['開關關了或找不到', { pair_open: err('pair_open HTTP 404 not_found') }, false],
    ['沒有登入憑證', { pair_open: err('尚未登入，無法使用兩人對話', 'auth:signed_out') }, true],
    ['後台不認憑證', { pair_open: err('pair_open HTTP 403 forbidden') }, true],
    ['兩端是同一個身分', { pair_open: err('pair_open HTTP 409 same_identity') }, true],
    ['後台把這次當成設備而不是本人', { pair_open: { room: ROOM, key: 'n:T' } }, true],
    ['開好之後開關才關', { pair_open: OPEN, room_post: err('room_post HTTP 403 not_member') }, false],
    ['開好之後才登出', { pair_open: OPEN, room_post: err('尚未登入，無法使用兩人對話', 'auth:signed_out') }, true],
  ]
  for (const [why, answers, on] of cases) {
    const w = wire({ send: { id: U(8) }, ...answers })
    assert.deepEqual(await w.t.send(LETTER), { id: U(8) }, why)
    assert.deepEqual([w.calls.at(-1), w.dm.on], [['send', LETTER], on], why)
  }
})

test('#8509 不確定有沒有寄出、或後台明說不收：不走第二條路，照實說沒寄成', async () => {
  const cases = [
    { pair_open: err('pair_open 連線失敗：逾時') }, { pair_open: err('pair_open HTTP 429 rate_limited') }, { pair_open: err('pair_open HTTP 500 internal') }, { pair_open: {} }, { pair_open: null }, { pair_open: OPEN, room_post: null },
    { pair_open: OPEN, room_post: err('room_post 連線失敗：逾時') }, { pair_open: OPEN, room_post: err('room_post HTTP 409 not_receivable') }, { pair_open: OPEN, room_post: err('room_post HTTP 500 internal') },
  ]
  for (const answers of cases) {
    const w = wire(answers)
    await assert.rejects(w.t.send(LETTER))
    assert.deepEqual([w.calls.some(c => c[0] === 'send'), w.dm.on], [false, true])
  }
})
