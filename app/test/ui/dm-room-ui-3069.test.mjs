import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createDmState, withPairs, inboxMail, historyRow, pairOfPartner } from '../../ui/lib/chat/pair-transport.mjs'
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
const peerWin = { key: 'n:X/X-助手', name: 'X-助手', kind: 'ai', node: 'X' }
const msg = (seq, over = {}) => ({ seq, legacy_id: U(500 + seq), from: `p:${PID}`, from_node: 'W', from_name: 'W-政策', from_kind: 'ai', body: `第${seq}則`, at: AT(seq), for_me: true, pending: true, expects_reply: false, reply_to_seq: null, ...over })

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
  const t = withPairs(base, { dm, windowName: () => NAME })
  await t.inbox(); await t.ack([U(9)]); await t.send({ to_node: 'W', to_agent: 'W-政策', body: 'hi' }); await t.history('W', 'W-政策', PID); await t.readSync({ marks: [{ key: PID, at: 1 }] })
  assert.deepEqual(calls.map(c => c[0]), ['inbox', 'ack', 'send', 'history', 'readSync'])
  assert.deepEqual(calls[1][1], [U(9)])
  assert.deepEqual(calls[2][1], { to_node: 'W', to_agent: 'W-政策', body: 'hi' })
  assert.equal(dm.on, false)
})

test('開關的狀態只看後台列表：沒帶 dm_rooms 就關；pairs 只收兩人對話編號', () => {
  const dm = createDmState()
  dm.note({ dm_rooms: true, pairs: [{ room: ROOM }, { room: 'g1' }, null] })
  assert.equal(dm.on, true)
  assert.deepEqual(dm.pairs.map(p => p.room), [ROOM])
  dm.note({ rooms: [], pairs: [{ room: ROOM }] })
  assert.equal(dm.on, false)
  assert.deepEqual(dm.pairs, [])
  dm.note(null)
  assert.equal(dm.on, false)
})

test('開關開著收信：先重拿列表，只讀有待處理的對話，從這台處理到的地方讀、不標已讀；只收給我且待處理的', async () => {
  const { base, calls } = fakeBase({
    inbox: { messages: [{ id: U(7), from_node: 'Z', to_agent: NAME, body: '通知' }] },
    rooms: onList([{ room: ROOM, peer: peerW, pending: 2, cursor: { acked_seq: 3 } }, { room: ROOM2, peer: peerWin, pending: 0, cursor: { acked_seq: 1 } }]),
    pair: { room_read: { kind: 'pair', key: 'u:me', peer: peerW, messages: [msg(4), msg(5, { for_me: false, from: 'u:me' }), msg(6, { pending: false }), msg(7, { from_kind: 'system', for_me: false })] } },
  })
  const dm = createDmState(); dm.note(onList())
  const t = withPairs(base, { dm, windowName: () => NAME })
  const r = await t.inbox()
  const reads = calls.filter(c => c[0] === 'pair')
  assert.deepEqual(reads, [['pair', 'room_read', { room: ROOM, since: 3, limit: 50, mark: false }]])
  assert.deepEqual(r.messages.map(m => m.id), [U(7), U(504)])
  const m = r.messages[1]
  assert.equal(m.to_agent, NAME)
  assert.equal(m.from_partner_id, PID)
  assert.equal(m.from_node, 'W')
  assert.equal(m.body, '第4則')
  assert.equal(m.created_at, AT(4))
  assert.equal(calls[0][0], 'inbox')
  assert.equal(calls[1][0], 'rooms')
})

test('收到的回信：引用換回舊格式的信件編號，核心才標得到「已回覆」', async () => {
  const { base } = fakeBase({ rooms: onList(), pair: { room_read: { messages: [msg(4), msg(5, { reply_to_seq: 4 }), msg(6, { reply_to_seq: 99 })], peer: peerW } } })
  const dm = createDmState(); dm.note(onList())
  const r = await withPairs(base, { dm, windowName: () => NAME }).inbox()
  assert.deepEqual(r.messages.map(m => m.reply_to ?? null), [null, U(504), null])
})

test('沒拉過的對話（pending 是空的）也要拉一次；有一間讀失敗，其他照讀，讀完整輪收信失敗', async () => {
  const { base, calls } = fakeBase({ rooms: onList([{ room: ROOM2, peer: peerWin }, { room: ROOM, peer: peerW, pending: null }]), pair: { room_read: b => { if (b.room === ROOM2) throw new Error('壞了'); return { messages: [msg(1)], peer: peerW } } } })
  const logs = []
  const dm = createDmState(); dm.note(onList())
  const t2 = withPairs(base, { dm, windowName: () => NAME, log: s => logs.push(s) })
  await assert.rejects(t2.inbox(), /兩人對話讀不到（1 間）/)
  assert.deepEqual(calls.filter(c => c[1] === 'room_read').map(c => c[2].room), [ROOM2, ROOM], '壞掉那間之後的對話照讀')
  assert.ok(logs.some(s => s.includes(ROOM2)))
})

test('核心收信：兩人對話讀失敗時，這一輪算失敗、不標回連線正常', async () => {
  const { base } = fakeBase({ rooms: onList([{ room: ROOM, peer: peerW, pending: 1 }]), pair: { room_read: () => { throw new Error('not_member') } } })
  const dm = createDmState(); dm.note(onList())
  const t = withPairs(base, { dm, windowName: () => NAME })
  await assert.rejects(t.inbox())
})

test('確認收到：兩人對話的照對話分批 room_ack，其餘照舊 ack', async () => {
  const { base, calls } = fakeBase({ rooms: onList(), pair: { room_read: { messages: [msg(4), msg(5)], peer: peerW }, room_ack: { ok: true } } })
  const dm = createDmState(); dm.note(onList())
  const t = withPairs(base, { dm, windowName: () => NAME })
  await t.inbox()
  await t.ack([U(504), U(9), U(505)])
  assert.deepEqual(calls.filter(c => c[1] === 'room_ack').map(c => c[2]), [{ room: ROOM, seqs: [4, 5] }])
  assert.deepEqual(calls.filter(c => c[0] === 'ack').map(c => c[1]), [[U(9)]])
  calls.length = 0
  await t.ack([U(504)])
  assert.deepEqual(calls.map(c => c[0]), ['ack'], '確認過的不再送第二次 room_ack')
})

test('寄信：照收件位址開（或找回）對話再寄；引用換成序號；震動與沒有內文的照舊寄', async () => {
  const { base, calls } = fakeBase({
    rooms: onList([{ room: ROOM, peer: peerW, pending: 1, cursor: { acked_seq: 0 } }]),
    pair: { room_read: { messages: [msg(3)], peer: peerW }, room_post: b => ({ room: b.room, seq: 9, id: U(900) }), pair_open: b => ({ room: b.node === 'X' ? ROOM2 : ROOM, peer: b.node === 'X' ? peerWin : peerW }) },
  })
  const dm = createDmState(); dm.note(onList())
  const t = withPairs(base, { dm, windowName: () => NAME })
  const a = await t.send({ to_node: 'X', to_agent: 'X-助手', body: '嗨', expects_reply: true })
  assert.deepEqual(a, { id: U(900) })
  assert.deepEqual(calls.filter(c => c[0] === 'pair').map(c => [c[1], c[2]]), [['pair_open', { node: 'X', agent: 'X-助手' }], ['room_post', { room: ROOM2, body: '嗨', expects_reply: true }]])
  await t.inbox()
  calls.length = 0
  await t.send({ to_node: 'W', to_agent: 'W-政策', body: '回', reply_to: U(503), voice: true })
  assert.deepEqual(calls.filter(c => c[0] === 'pair').map(c => [c[1], c[2]]), [['pair_open', { node: 'W', agent: 'W-政策' }], ['room_post', { room: ROOM, body: '回', reply_to: 3, voice: true }]])
  calls.length = 0
  await t.send({ to_node: 'W', to_agent: 'W-政策', nudge: true })
  assert.deepEqual(calls.map(c => c[0]), ['send'])
})

test('寄信：引用的那封這次執行還沒記到序號，或記在別的對話，整封交給舊路徑，不默默拿掉引用', async () => {
  const { base, calls } = fakeBase({
    rooms: onList([{ room: ROOM, peer: peerW, pending: 1, cursor: { acked_seq: 0 } }]),
    pair: { room_read: { messages: [msg(3)], peer: peerW }, pair_open: b => ({ room: b.node === 'X' ? ROOM2 : ROOM }), room_post: b => ({ room: b.room, seq: 9, id: U(900) }) },
  })
  const dm = createDmState(); dm.note(onList())
  const t = withPairs(base, { dm, windowName: () => NAME })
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

for (const [name, caps] of [['電腦', capsDesktop], ['手機', capsAndroid], ['網頁', capsWeb]]) {
  test(`${name}的收送物件接得上兩人對話：開著走新路徑，關著只送舊的`, async () => {
    const relay = transportsFor(caps).relay
    assert.deepEqual([typeof relay.pair, typeof relay.rooms], ['function', 'function'])
    const sent = [], orig = host
    const answer = { relay_inbox: { messages: [] }, relay_rooms: onList(), relay_send: { id: U(2) } }
    const pair = { pair_open: { room: ROOM }, room_post: { seq: 9, id: U(900) }, room_read: { messages: [], peer: peerW } }
    const back = createWebHost({ backend: { call: async (action, { body } = {}) => { sent.push(action); return pair[action] ?? { room_list: onList(), inbox: { messages: [] }, send: { id: U(2) } }[action] ?? (() => { throw new Error(`${action} ${JSON.stringify(body)}`) })() } } })
    const rust = { kind: 'fake', available: true, hasEvent: false, invoke: async (cmd, args) => { sent.push(cmd === 'relay_pair' ? args.action : { relay_rooms: 'room_list', relay_inbox: 'inbox', relay_send: 'send' }[cmd]); return cmd === 'relay_pair' ? pair[args.action] : answer[cmd] } }
    setHost(caps === capsWeb ? back : rust)
    try {
      const dm = createDmState(), t = withPairs(relay, { dm, windowName: () => NAME })
      await t.inbox(); await t.send({ to_node: 'n70d80d08', body: 'hi', expects_reply: false })
      assert.deepEqual(sent, ['inbox', 'send'])
      sent.length = 0
      dm.note(onList())
      await t.inbox(); await t.send({ to_node: 'n70d80d08', body: 'hi', expects_reply: false })
      assert.deepEqual(sent, ['inbox', 'room_list', 'room_read', 'pair_open', 'room_post'])
    } finally { setHost(orig) }
  })
}

test('寄信：room_post 沒回合格的序號或代號就算寄失敗，不回空的代號', async () => {
  for (const bad of [{ ok: false }, { seq: 9 }, { seq: 0, id: U(900) }, { seq: 9, id: 'x' }, null]) {
    const { base } = fakeBase({ pair: { pair_open: { room: ROOM, peer: peerW }, room_post: () => bad } })
    const dm = createDmState(); dm.note(onList())
    const t = withPairs(base, { dm, windowName: () => NAME })
    await assert.rejects(t.send({ to_node: 'W', to_agent: 'W-政策', body: 'hi' }), /沒有回寄出的序號/, JSON.stringify(bad))
  }
})

test('往來記錄：舊的照拿，再補上兩人對話最近的；往上翻舊的只問舊路徑；開對話不會因看記錄被建立', async () => {
  const { base, calls } = fakeBase({ pair: { room_read: { key: 'u:me', messages: [msg(1), msg(2, { from: 'u:me', from_kind: 'human' }), msg(3, { from_kind: 'system' })] } } })
  const dm = createDmState(); dm.note(onList())
  const t = withPairs(base, { dm, windowName: () => NAME })
  const r = await t.history('W', 'W-政策', PID)
  assert.deepEqual(r.messages.map(m => [m.id, m.dir]), [[U(1), 'them'], [U(501), 'them'], [U(502), 'me']])
  assert.deepEqual(calls.filter(c => c[0] === 'pair').map(c => c[2]), [{ room: ROOM, tail: true, limit: 50, mark: false }])
  calls.length = 0
  await t.history('W', 'W-政策', PID, AT(1), 50)
  await t.history('Q', 'Q-沒聊過', null)
  assert.deepEqual(calls.map(c => c[0]), ['history', 'history'])
})

test('已讀：照讀到的時間換成序號推兩人對話的已讀；舊的已讀照送', async () => {
  const { base, calls } = fakeBase({ rooms: onList(), pair: { room_read: b => (b.mark ? { messages: [] } : { messages: [msg(4), msg(5)], peer: peerW }) } })
  const dm = createDmState(); dm.note(onList())
  const t = withPairs(base, { dm, windowName: () => NAME })
  await t.inbox()
  calls.length = 0
  await t.readSync({ marks: [{ key: PID, at: Date.parse(AT(4)) + 30_000 }, { key: 'g:room1', at: 1 }] })
  assert.equal(calls[0][0], 'readSync')
  assert.deepEqual(calls.filter(c => c[0] === 'pair').map(c => c[2]), [{ room: ROOM, since: 3, limit: 1, mark: true }])
})

test('已讀：推兩人對話的已讀失敗要往外丟，核心才不會清掉記號', async () => {
  const { base, calls } = fakeBase({ rooms: onList(), pair: { room_read: b => { if (b.mark) throw new Error('壞了'); return { messages: [msg(4), msg(5)], peer: peerW } } } })
  const dm = createDmState(); dm.note(onList())
  const t = withPairs(base, { dm, windowName: () => NAME })
  await t.inbox()
  calls.length = 0
  await assert.rejects(t.readSync({ marks: [{ key: PID, at: Date.parse(AT(5)) + 1 }] }), /已讀沒送到（1 間）/)
  assert.equal(calls[0][0], 'readSync', '舊的已讀先送了')
})

test('找對話只用夥伴代號：沒代號的視窗不從清單找', () => {
  const pairs = [{ room: ROOM, peer: peerW }, { room: ROOM2, peer: peerWin }]
  assert.equal(pairOfPartner(pairs, PID)?.room, ROOM)
  assert.equal(pairOfPartner(pairs, null), null)
  assert.equal(pairOfPartner(pairs, undefined), null)
  assert.equal(pairOfPartner(pairs, 'X-助手'), null)
  assert.equal(inboxMail(msg(1, { legacy_id: 'x' }), peerW, { windowName: NAME, legacyOf: () => null }), null)
  assert.equal(historyRow(msg(1, { from_kind: 'system' }), 'u:me'), null)
})

const roster = () => [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }], asn: [{ window_name: NAME, version: '0.1.35', status: 'online' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'p' }] },
]

async function runCore(wrap, on) {
  const relay = await startFakeRelay({ node: 'T', members: roster() })
  const http = httpTransport(relay.url, NAME)
  const acks = []
  const dm = createDmState()
  const pair = async (action, body) => {
    if (action === 'room_read') return { kind: 'pair', key: 'u:me', peer: peerW, messages: acks.length ? [] : [msg(1)] }
    if (action === 'room_ack') { acks.push(body); return { ok: true } }
    throw new Error(action)
  }
  const base = { ...http, pair, rooms: async () => onList() }
  if (on) dm.note(onList())
  const core = new AsnCore({ transport: wrap ? withPairs(base, { dm, windowName: () => NAME }) : base, store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000, log: () => {} })
  try {
    await core.start()
    relay.mail(1, { body: '舊路徑的信' })
    await core.pull('test')
    return { texts: core.logOf(WID).map(m => m.text), unread: core.friends.get(WID)?.unread, acks }
  } finally { await core.stop().catch(() => {}); await relay.close() }
}

test('核心：開關關著，包一層跟不包收到的對話一模一樣', async () => {
  const plain = await runCore(false, false)
  const wrapped = await runCore(true, false)
  assert.deepEqual(wrapped, plain)
  assert.deepEqual(wrapped.acks, [])
})

test('核心：開關開著，兩人對話的信進同一位夥伴的對話、算未讀、處理完回 room_ack', async () => {
  const r = await runCore(true, true)
  assert.ok(r.texts.includes('第1則'), JSON.stringify(r.texts))
  assert.ok(r.texts.includes('舊路徑的信'))
  assert.deepEqual(r.acks, [{ room: ROOM, seqs: [1] }])
})

test('接線：名單頁的核心包上兩人對話，群組列表回來時順便記開關；Rust 與網頁都有 relay_pair', () => {
  const roster = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.ok(roster.includes('transport: withPairs(transport, { dm,'))
  assert.ok(roster.includes('onRooms: r => { reloginWatch.noteRooms(r); dm.note(r) }'))
  const tauri = fs.readFileSync(new URL('../../ui/lib/core/tauri.mjs', import.meta.url), 'utf8')
  assert.ok(tauri.includes("pair: (action, body) => call('relay_pair', { action, body })"))
  const lib = fs.readFileSync(new URL('../../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  assert.equal(lib.split('relay_cmds::relay_pair,').length - 1, 2)
  assert.ok(WEB_CUSTOM_COMMANDS.includes('relay_pair'))
  assert.deepEqual([...WEB_PAIR_ACTIONS], ['pair_open', 'room_read', 'room_post', 'room_delivered', 'room_ack'])
  assert.throws(() => pairRequest({ action: 'group_create', body: {} }), /不認得的兩人對話動作/)
  assert.deepEqual(pairRequest({ action: 'room_ack', body: { room: ROOM, seqs: [1] } }), { action: 'room_ack', body: { room: ROOM, seqs: [1] } })
})
