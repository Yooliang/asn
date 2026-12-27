import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createDmState, createResend, withPairs, RESEND_MS } from '../../ui/lib/chat/pair-transport.mjs'
import { WEB_CUSTOM_COMMANDS } from '../../ui/lib/web/web-commands.mjs'
import { WEB_PAIR_ACTIONS, pairRequest } from '../../ui/lib/web/web-requests.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { host, setHost } from '../../ui/lib/core/host.mjs'
import { transportsFor } from '../../ui/shells/transports.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { startFakeRelay, U, fid } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const NAME = 'T-ASN'
const ROOM = 'dm-0123456789abcdef0123'
const ROOM2 = 'dm-aaaaaaaaaaaaaaaaaaaa'
const WID = fid('W', 'W-政策')
const PID = WID.split('/')[1]
const AT = n => new Date(Date.parse('2026-12-24T00:00:00Z') + n * 60_000).toISOString()
const peerW = { key: `p:${PID}`, name: 'W-政策', kind: 'ai', partner_id: PID, node: 'W' }
const letter = (seq, over = {}) => ({ id: U(500 + seq), from_node: 'W', from_agent: 'W-政策', from_partner_id: PID, from_owner: true, to_agent: NAME, body: `第${seq}則`, created_at: AT(seq), expects_reply: false, reply_to: null, room: ROOM, seq, ...over })

function fakeBase({ inbox = { messages: [] }, rooms = null, pair = {} } = {}) {
  const calls = []
  const canned = { inbox, history: { messages: [{ id: U(1), dir: 'them', body: '舊', created_at: AT(0) }] }, send: { id: U(2) }, readSync: { marks: {} } }
  const rec = method => async (...a) => { calls.push([method, ...a]); return canned[method] ?? { ok: true } }
  const base = { list: rec('list'), inbox: rec('inbox'), ack: rec('ack'), send: rec('send'), history: rec('history'), readSync: rec('readSync'), sentStatus: rec('sentStatus') }
  base.rooms = async () => { calls.push(['rooms']); return rooms ?? { rooms: [] } }
  base.pair = async (action, body) => {
    calls.push(['pair', action, body])
    const h = pair[action]
    if (typeof h === 'function') return h(body)
    if (h) return h
    throw new Error(`沒準備 ${action}`)
  }
  return { base, calls }
}

const onList = (pairs = [{ room: ROOM, peer: peerW, pending: 2, read_seq: 0, cursor: { acked_seq: 3 } }]) => ({ rooms: [], dm_rooms: true, pairs })

test('開關關著：每個動作原樣交給舊路徑，不問兩人對話、不多打列表', async () => {
  const { base, calls } = fakeBase()
  const dm = createDmState()
  dm.note({ rooms: [] })
  const t = withPairs(base, { dm })
  await t.inbox(); await t.ack([U(9)]); await t.send({ to_node: 'W', to_agent: 'W-政策', body: 'hi' }); await t.history('W', 'W-政策', PID); await t.readSync({ marks: [{ key: PID, at: 1 }] })
  assert.deepEqual(calls.map(c => c[0]), ['inbox', 'ack', 'send', 'history', 'readSync'])
  assert.deepEqual(calls[1][1], [U(9)])
  assert.deepEqual(calls[2][1], { to_node: 'W', to_agent: 'W-政策', body: 'hi' })
  assert.equal(dm.on, false)
})

test('開關的狀態只看後台列表：沒帶 dm_rooms 就關', () => {
  const dm = createDmState()
  dm.note({ dm_rooms: true, pairs: [] })
  assert.equal(dm.on, true)
  dm.note({ rooms: [], pairs: [{ room: ROOM }] })
  assert.equal(dm.on, false)
  dm.note(null)
  assert.equal(dm.on, false)
})

test('開關開著：收信、確認、往來記錄、已讀都只打一次舊的動作，不重拿列表也不另讀兩人對話；收到的原樣交回', async () => {
  const letters = { messages: [{ id: U(7), from_node: 'Z', to_agent: NAME, body: '通知' }, letter(4), letter(5, { reply_to: U(504) })] }
  const { base, calls } = fakeBase({ inbox: letters })
  const dm = createDmState(); dm.note(onList())
  const t = withPairs(base, { dm })
  assert.deepEqual(await t.inbox(), letters)
  await t.ack([U(504), U(7)]); await t.history('W', 'W-政策', PID); await t.readSync({ marks: [{ key: PID, at: 1 }] })
  assert.deepEqual(calls.map(c => c[0]), ['inbox', 'ack', 'history', 'readSync'])
  assert.deepEqual(calls[1][1], [U(504), U(7)])
  assert.deepEqual(calls[2].slice(1), ['W', 'W-政策', PID])
})

const POST = { pair_open: b => ({ room: b.node === 'X' ? ROOM2 : ROOM }), room_post: b => ({ room: b.room, seq: 9, id: U(900) }) }
const pairsOf = calls => calls.filter(c => c[0] === 'pair').map(c => [c[1], c[2]])

test('寄信：照收件位址開（或找回）對話再寄；引用換成序號；震動與沒有內文的照舊寄', async () => {
  const { base, calls } = fakeBase({ inbox: { messages: [letter(3)] }, pair: POST })
  const dm = createDmState(); dm.note(onList())
  let n = 0
  const t = withPairs(base, { dm, newId: () => U(++n) })
  const a = await t.send({ to_node: 'X', to_agent: 'X-助手', body: '嗨', expects_reply: true })
  assert.deepEqual(a, { id: U(900) })
  assert.deepEqual(pairsOf(calls), [['pair_open', { node: 'X', agent: 'X-助手' }], ['room_post', { room: ROOM2, body: '嗨', client_id: U(1), expects_reply: true }]])
  await t.inbox()
  calls.length = 0
  await t.send({ to_node: 'W', to_agent: 'W-政策', body: '回', reply_to: U(503), voice: true })
  assert.deepEqual(pairsOf(calls), [['pair_open', { node: 'W', agent: 'W-政策' }], ['room_post', { room: ROOM, body: '回', client_id: U(2), reply_to: 3, voice: true }]])
  calls.length = 0
  await t.send({ to_node: 'W', to_agent: 'W-政策', nudge: true })
  assert.deepEqual(calls.map(c => c[0]), ['send'])
})

test('寄信：引用的那封這次執行還沒記到序號，或記在別的對話，整封交給舊路徑，不默默拿掉引用', async () => {
  const { base, calls } = fakeBase({ inbox: { messages: [letter(3)] }, pair: POST })
  const dm = createDmState(); dm.note(onList())
  const t = withPairs(base, { dm })
  const payload = { to_node: 'W', to_agent: 'W-政策', body: '回', reply_to: U(503), expects_reply: false, voice: true, as_person: true }
  assert.deepEqual(await t.send(payload), { id: U(2) })
  assert.deepEqual(calls, [['send', payload]], '沒記到就不開對話、不寄第二份')
  await t.inbox()
  calls.length = 0
  const other = { ...payload, to_node: 'X', to_agent: 'X-助手' }
  await t.send(other)
  assert.deepEqual(calls, [['pair', 'pair_open', { node: 'X', agent: 'X-助手' }], ['send', other]])
  calls.length = 0
  await t.send(payload)
  assert.deepEqual(calls.map(c => c[1]), ['pair_open', 'room_post'])
  assert.equal(calls[1][2].reply_to, 3)
  assert.equal(calls[1][2].expects_reply, false, '不用回要照樣說，沒說會變成不知道、之後被催')
})

test('寄信沒成功再按一次：同一段對話、同一句話沿用同一個編號；成功過、換一句、換對話、對方來信之後、過了時間都用新的', async () => {
  let down = true, clock = 0, n = 0, inbox = { messages: [] }
  const { base, calls } = fakeBase({ pair: { ...POST, room_post: b => { if (down) throw new Error('room_post 連線失敗：逾時'); return POST.room_post(b) } } })
  base.inbox = async () => inbox
  const dm = createDmState(); dm.note(onList())
  const t = withPairs(base, { dm, now: () => clock, newId: () => U(++n) })
  const say = async (body, to = 'W', x = {}) => { calls.length = 0; await t.send({ to_node: to, body, ...x }).catch(() => {}); return pairsOf(calls).at(-1)[1].client_id }
  const first = await say('好')
  assert.equal(await say('好', 'W', { voice: true }), first, '又逾時：還是同一個')
  assert.notEqual(await say('在嗎'), first)
  assert.notEqual(await say('好', 'X'), first)
  down = false
  assert.equal(await say('好'), first)
  assert.notEqual(await say('好'), first, '寄成功以後再說一次是新的一則')
  down = true
  const late = await say('好')
  clock += RESEND_MS
  assert.notEqual(await say('好'), late)
  const seen = await say('好')
  inbox = { messages: [letter(8)] }
  await t.inbox()
  assert.notEqual(await say('好'), seen, '對方已經接話，同一句是新的一則')
})

test('同一句話連按兩次、第一次還沒回來：是兩則，各用各的編號', () => {
  let n = 0
  const r = createResend({ now: () => 0, newId: () => ++n })
  const a = r.take(ROOM, '好'), b = r.take(ROOM, '好')
  assert.notEqual(a, b)
  r.keep(ROOM, '好', a)
  assert.equal(r.take(ROOM, '好'), a)
  assert.notEqual(r.take(ROOM, '好'), a)
})

for (const [name, caps] of [['電腦', capsDesktop], ['手機', capsAndroid], ['網頁', capsWeb]]) {
  test(`${name}的收送物件接得上兩人對話：開著走新路徑，關著只送舊的`, async () => {
    const relay = transportsFor(caps).relay
    assert.deepEqual([typeof relay.pair, typeof relay.rooms], ['function', 'function'])
    const sent = [], orig = host
    const answer = { relay_inbox: { messages: [] }, relay_rooms: onList(), relay_send: { id: U(2) } }
    const pair = { pair_open: { room: ROOM }, room_post: { seq: 9, id: U(900) } }
    const back = createWebHost({ backend: { call: async (action, { body } = {}) => { sent.push(action); return pair[action] ?? { room_list: onList(), inbox: { messages: [] }, send: { id: U(2) } }[action] ?? (() => { throw new Error(`${action} ${JSON.stringify(body)}`) })() } } })
    const rust = { kind: 'fake', available: true, hasEvent: false, invoke: async (cmd, args) => { sent.push(cmd === 'relay_pair' ? args.action : { relay_rooms: 'room_list', relay_inbox: 'inbox', relay_send: 'send' }[cmd]); return cmd === 'relay_pair' ? pair[args.action] : answer[cmd] } }
    setHost(caps === capsWeb ? back : rust)
    try {
      const dm = createDmState(), t = withPairs(relay, { dm })
      await t.inbox(); await t.send({ to_node: 'n70d80d08', body: 'hi', expects_reply: false })
      assert.deepEqual(sent, ['inbox', 'send'])
      sent.length = 0
      dm.note(onList())
      await t.inbox(); await t.send({ to_node: 'n70d80d08', body: 'hi', expects_reply: false })
      assert.deepEqual(sent, ['inbox', 'pair_open', 'room_post'])
    } finally { setHost(orig) }
  })
}

test('寄信：room_post 沒回合格的序號或代號就算寄失敗，不回空的代號', async () => {
  for (const bad of [{ ok: false }, { seq: 9 }, { seq: 0, id: U(900) }, { seq: 9, id: 'x' }, null]) {
    const { base } = fakeBase({ pair: { pair_open: { room: ROOM }, room_post: () => bad } })
    const dm = createDmState(); dm.note(onList())
    const t = withPairs(base, { dm })
    await assert.rejects(t.send({ to_node: 'W', to_agent: 'W-政策', body: 'hi' }), /沒有回寄出的序號/, JSON.stringify(bad))
  }
})

const roster = () => [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }], asn: [{ window_name: NAME, version: '0.1.35', status: 'online' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'p' }] },
]

async function runCore(wrap, on) {
  const relay = await startFakeRelay({ node: 'T', members: roster() })
  const http = httpTransport(relay.url, NAME)
  const sent = []
  const dm = createDmState()
  const base = { ...http, pair: async (action, body) => { sent.push([action, body]); return POST[action](body) }, rooms: async () => onList() }
  if (on) dm.note(onList())
  const core = new AsnCore({ transport: wrap ? withPairs(base, { dm, newId: () => U(1) }) : base, store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000, log: () => {} })
  try {
    await core.start()
    relay.mail(1, on ? { body: '兩人對話的信', room: ROOM, seq: 4 } : { body: '舊路徑的信' })
    await core.pull('test')
    const out = { texts: core.logOf(WID).map(m => m.text), unread: core.friends.get(WID)?.unread }
    if (on) await core.send(WID, '收到')
    return { ...out, sent }
  } finally { await core.stop().catch(() => {}); await relay.close() }
}

test('核心：開關關著，包一層跟不包收到的對話一模一樣', async () => {
  const plain = await runCore(false, false)
  const wrapped = await runCore(true, false)
  assert.deepEqual(wrapped, plain)
  assert.deepEqual(wrapped.sent, [])
})

test('核心：開關開著，兩人對話的信進同一位夥伴的對話、算未讀；回信帶得到那一則的序號', async () => {
  const r = await runCore(true, true)
  assert.deepEqual([r.texts, r.unread], [['兩人對話的信'], 1])
  assert.deepEqual(r.sent.map(c => c[0]), ['pair_open', 'room_post'])
  assert.deepEqual(r.sent[1][1], { room: ROOM, body: '收到', client_id: U(1), reply_to: 4, expects_reply: true })
})

test('接線：名單頁的核心包上兩人對話，群組列表回來時順便記開關；Rust 與網頁都有 relay_pair', () => {
  const roster = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.ok(roster.includes('transport: withPairs(transport, { dm })'))
  assert.ok(roster.includes('onRooms: r => { reloginWatch.noteRooms(r); roomLeft.note(r); dm.note(r) }'))
  const tauri = fs.readFileSync(new URL('../../ui/lib/core/tauri.mjs', import.meta.url), 'utf8')
  assert.ok(tauri.includes("pair: (action, body) => call('relay_pair', { action, body })"))
  const lib = fs.readFileSync(new URL('../../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  assert.equal(lib.split('relay_cmds::relay_pair,').length - 1, 2)
  assert.ok(WEB_CUSTOM_COMMANDS.includes('relay_pair'))
  assert.deepEqual([...WEB_PAIR_ACTIONS], ['pair_open', 'room_read', 'room_post', 'room_delivered', 'room_ack'])
  assert.throws(() => pairRequest({ action: 'group_create', body: {} }), /不認得的兩人對話動作/)
  assert.deepEqual(pairRequest({ action: 'room_ack', body: { room: ROOM, seqs: [1] } }), { action: 'room_ack', body: { room: ROOM, seqs: [1] } })
})
