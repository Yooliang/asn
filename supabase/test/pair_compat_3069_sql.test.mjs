import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { SNAPSHOT_SQL, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { dmFixture, one, all, U1, U2, T1, PHN, PC, W1, W2, WEB, CLD, Q2, QW, P1, P2, ME, AI1, AI2 } from './_dm_fixture.mjs'
import { relayEntry } from './_relay_entry.mjs'

closeAtEnd()
const BASE = '20261226010000_pair_compat.sql', IDX = '20261226010100_room_messages_reply_legacy_idx.sql', HOOKS = '20261226010200_pair_compat_hooks.sql'
const downOf = f => readMigration(`../rollback/${f.replace('.sql', '_down.sql')}`)
const { open, skip } = await dmFixture()
const PHONE_WIN = '手機畫面', PC_WIN = '桌機的畫面'
const uuid = () => crypto.randomUUID()

async function world({ on = true, ...opts } = {}) {
  const { db, rpc } = await open(opts)
  await db.exec(`insert into relay.asn_presence(node, window_name, version, status, kind) values
    ('${PHN}', '${PHONE_WIN}', '0.4.0', 'online', null), ('${WEB}', 'web', '0.4.0', 'online', null)`)
  const turn = v => rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: v })
  if (on) await turn(true)
  const e = relayEntry(db, rpc)
  const ok = async p => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r)); return r.body }
  const win = name => encodeURIComponent(name)
  const cli = (node, name) => ({
    send: (to_node, to_agent, body, x = {}) => e.call(node, null, 'send', { to_node, to_agent, from_agent: name, body, ...x }),
    recv: async () => (await ok(e.call(node, null, `inbox&agent=${win(name)}`))).messages,
    peek: () => ok(e.call(node, null, `inbox_peek&agent=${win(name)}`)),
    ack: ids => ok(e.call(node, null, `ack&agent=${win(name)}`, { ids })),
    status: ids => ok(e.call(node, null, 'sent_status', { ids })).then(r => r.status),
  })
  const bridge = node => ({
    pull: async (exclude = []) => (await ok(e.call(node, null, exclude.length ? `inbox&exclude=${exclude.map(win).join(',')}` : 'inbox'))).messages,
    ack: ids => ok(e.call(node, null, 'ack', { ids })),
  })
  const screen = (node, name, user = U1) => ({
    send: (to_node, to_agent, body, x = {}) => e.call(node, user, 'send', { to_node, to_agent, from_agent: name, body, as_person: true, ...x }),
    recv: async () => (await ok(e.call(node, user, name === null ? 'inbox' : `inbox&agent=${win(name)}`))).messages.filter(m => name === null || m.to_agent === name),
    ack: ids => ok(e.call(node, user, name === null ? 'ack' : `ack&agent=${win(name)}`, { ids })),
    status: ids => ok(e.call(node, user, 'sent_status', { ids })).then(r => r.status),
    history: (x = {}) => ok(e.call(node, user, 'chat_history', { node: W1, agent: 'p01', partner_id: P1, ...x })).then(r => r.messages),
  })
  const w = { db, rpc, e, ok, turn, bridge, cli, screen, phone: screen(PHN, PHONE_WIN), pc: screen(PC, PC_WIN), web: screen(WEB, null), ai1: cli(W1, 'p01'), ai2: cli(W2, 'p02'), w1: bridge(W1), w2: bridge(W2) }
  w.stored = () => one(db, 'select count(*)::int from relay.messages')
  w.letters = () => all(db, 'select room_id, seq, from_identity, from_node, body, reply_to_seq, reply_to_legacy, legacy_id, client_id, voice, owner_signed, trust, expects_reply, forwarded_from from relay.room_messages order by at, seq')
  return w
}
const id = r => { assert.equal(r.status, 200, JSON.stringify(r)); return r.body.id }
const bodies = list => list.map(m => m.body)
const nap = db => db.exec('select pg_sleep(0.002)')
const LETTER_KEYS = ['about_partner_id', 'body', 'created_at', 'expects_reply', 'fanout_id', 'from_agent', 'from_node', 'from_owner', 'from_partner_id', 'id', 'kind',
  'reply_to', 'sender_device', 'sender_display', 'sender_engine', 'to_agent', 'to_node', 'to_partner_id', 'trust', 'voice']

test('#3069 人寄給夥伴：舊版橋拿到的欄位和舊信逐項相同，只收一次；處理完寄件的手機看得到，舊表沒有多寫', { skip }, async () => {
  const w = await world({ on: false })
  const shape = async () => {
    const sent = id(await w.phone.send(W1, 'p01', '你好', { expects_reply: true, client_id: uuid() }))
    const bells = w.e.takeBells()
    const [m, ...more] = await w.w1.pull(['別的視窗'])
    assert.equal(more.length, 0)
    const again = await w.w1.pull()
    assert.deepEqual(again.map(x => x.id), [m.id], '還沒處理完會再給一次')
    const mid = await w.phone.status([sent])
    assert.deepEqual(await w.w1.ack([m.id]), { acked: 1 })
    assert.deepEqual(await w.w1.ack([m.id]), { acked: 0 })
    assert.deepEqual(await w.w1.pull(), [])
    const done = await w.phone.status([sent])
    assert.equal(m.id, sent)
    return { bells, m, mid: mid.map(s => [s.id === sent, !!s.delivered_at, s.acked_at, s.replied_at]), done: done.map(s => [!!s.delivered_at, !!s.acked_at, s.replied_at]) }
  }
  const old = await shape()
  await w.turn(true)
  const stored = await w.stored()
  const now = await shape()
  assert.equal(await w.stored(), stored)
  assert.deepEqual(Object.keys(old.m).sort(), LETTER_KEYS)
  assert.deepEqual(Object.keys(now.m).sort(), [...LETTER_KEYS, 'room', 'seq'].sort())
  const same = ({ id: _i, created_at: _c, room: _r, seq: _s, ...rest }) => rest
  assert.deepEqual(same(now.m), same(old.m))
  assert.deepEqual([old.m.from_agent, old.m.trust, old.m.sender_display, old.m.to_agent, old.m.to_partner_id, old.m.expects_reply], [await one(w.db, `select public.asn_person_alias('${U1}')`), 'owner', '甲', 'p01', P1, true])
  assert.deepEqual([now.bells, now.mid, now.done], [old.bells, old.mid, old.done])
  assert.deepEqual(old.bells, ['bell-w1 mail'])
})

test('#3069 夥伴回給本人：手機、電腦、網頁各拿一次、各自處理完互不影響；回覆對得到原信，往來記錄與舊版同一則', { skip }, async () => {
  const w = await world({ on: false })
  const alias = await one(w.db, `select public.asn_person_alias('${U1}')`)
  const shape = async () => {
    const ask = id(await w.phone.send(W1, 'p01', '進度？', { expects_reply: true }))
    await w.w1.ack((await w.w1.pull()).map(m => m.id))
    w.e.takeBells()
    const back = id(await w.ai1.send(PHN, alias, '做完了', { reply_to: ask, expects_reply: false }))
    const bells = w.e.takeBells()
    const got = []
    for (const s of [w.phone, w.pc, w.web]) {
      const list = await s.recv()
      assert.deepEqual(bodies(list), ['做完了'])
      assert.deepEqual([list[0].reply_to, list[0].fanout_id, list[0].from_partner_id], [ask, back, P1])
      got.push(list[0])
      assert.equal((await s.ack([list[0].id])).acked, 1)
      assert.deepEqual(await s.recv(), [])
    }
    const replied = (await w.phone.status([ask]))[0].replied_at
    const hist = (await w.phone.history()).slice(-2)
    assert.deepEqual(hist.map(h => [h.dir, h.body, h.reply_to]), [['me', '進度？', null], ['them', '做完了', ask]])
    assert.ok(hist[1].ids.includes(back) && hist[1].fanout_id === back && hist[0].id === ask && hist[0].fanout_id === null)
    assert.ok(replied && hist[0].acked_at && hist[1].delivered_at)
    const { id: _a, ids: _b, created_at: _c, delivered_at: _d, acked_at: _e, fanout_id: _f, reply_to: _g, ...row } = hist[1]
    return { bells, desk: got.map(m => [m.to_node, m.to_agent, m.sender_device, m.sender_engine, m.trust, m.from_node, m.from_agent, m.from_owner]), row, keys: Object.keys(hist[1]).sort() }
  }
  const old = await shape()
  await w.turn(true)
  const now = await shape()
  assert.deepEqual(now, old)
  assert.deepEqual(old.bells, ['bell-pc mail', 'bell-phn mail', 'bell-web mail'])
  assert.deepEqual(bodies(await w.phone.history()), ['進度？', '做完了', '進度？', '做完了'])
  assert.deepEqual(bodies(await w.phone.history({ limit: 1 })), ['做完了'])
})

test('#3069 亂序確認：先確認後面的，前面的照樣還在；同一批夾到別人的信不會被一起確認', { skip }, async () => {
  const w = await world()
  for (const n of [1, 2, 3, 4, 5]) { id(await w.phone.send(W1, 'p01', `第 ${n} 封`)); await nap(w.db) }
  const other = id(await w.phone.send(W2, 'p02', '給別人'))
  const list = await w.ai1.recv()
  assert.deepEqual(bodies(list), ['第 1 封', '第 2 封', '第 3 封', '第 4 封', '第 5 封'])
  const at = n => list[n - 1].id
  assert.deepEqual(await w.ai1.ack([at(5), at(3), other, uuid()]), { acked: 2 })
  assert.deepEqual(bodies(await w.ai1.recv()), ['第 1 封', '第 2 封', '第 4 封'])
  assert.deepEqual(await w.w1.ack([at(1), at(2)]), { acked: 2 })
  assert.deepEqual(bodies(await w.w1.pull()), ['第 4 封'])
  assert.equal(await one(w.db, `select read_seq::int from relay.room_members where identity = '${AI1}'`), 3, '夥伴讀到哪跟著水位走')
  assert.deepEqual(bodies(await w.ai2.recv()), ['給別人'])
  assert.deepEqual((await w.phone.status([at(3), at(4)])).map(s => [s.id, !!s.acked_at]).sort(), [[at(3), true], [at(4), false]].sort())
})

test('#3069 新舊版同時收：新版處理完的舊版不再給，舊版處理完的新版不再列；兩邊寄的都進同一個對話', { skip }, async () => {
  const w = await world()
  const { room } = await w.ok(w.e.call(PHN, U1, 'pair_open', { partner_id: P1 }))
  id(await w.phone.send(W1, 'p01', '舊版寄的'))
  await w.ok(w.e.call(PC, U1, 'room_post', { room, body: '新版寄的' }))
  const list = await w.w1.pull()
  assert.deepEqual(bodies(list), ['舊版寄的', '新版寄的'])
  assert.deepEqual(list.map(m => [m.room, m.seq]), [[room, 1], [room, 2]])
  await w.ok(w.e.call(W1, null, 'room_ack', { room, as_agent: 'p01', seqs: [1] }))
  assert.deepEqual(bodies(await w.w1.pull()), ['新版寄的'])
  await w.w1.ack([list[1].id])
  const now = await w.ok(w.e.call(W1, null, 'room_read', { room, as_agent: 'p01', pending: true }))
  assert.deepEqual([now.messages, now.cursor.acked_seq], [[], 2])
  await w.ok(w.e.call(W1, null, 'room_post', { room, as_agent: 'p01', body: '新版夥伴回', reply_to_seq: 1 }))
  const got = await w.phone.recv()
  assert.deepEqual(got.map(m => [m.body, m.reply_to]), [['新版夥伴回', list[0].id]])
  await w.ok(w.e.call(PC, U1, 'room_ack', { room, upto: 3 }))
  assert.deepEqual(await w.pc.recv(), [], '電腦已用新版處理完')
  assert.equal((await w.web.recv()).length, 1, '別台設備不受影響')
  assert.equal(await one(w.db, `select count(*)::int from relay.rooms where kind = 'pair'`), 1)
})

test('#3069 有回報同步鈴的本人設備：舊版手機寄出後，新版電腦收得到同步鈴；推播照舊只推一次', { skip }, async () => {
  const w = await world()
  await w.rpc('asn_relay_set_node_caps', { p_node: PC, p_caps: { dm_sync: 1 } })
  w.e.takeBells()
  id(await w.phone.send(W1, 'p01', '一'))
  assert.deepEqual(w.e.takeBells(), ['bell-pc sync', 'bell-w1 mail'])
  const back = id(await w.ai1.send(PHN, await one(w.db, `select public.asn_person_alias('${U1}')`), '二'))
  assert.deepEqual(await w.rpc('asn_relay_push_recipient_mail', { p_node: W1, p_message_id: back }), { user: U1 })
  assert.deepEqual(await w.rpc('asn_relay_push_recipient_mail', { p_node: W2, p_message_id: back }), { user: null })
  assert.deepEqual(await w.rpc('asn_relay_pair_take_push', { p_node: W1 }), { users: [] })
})

test('#3069 切換開關當下：拿了還沒確認的、還沒拿的舊信都不掉不重；回舊信、重送同一封都對得回來', { skip }, async () => {
  const w = await world({ on: false })
  const taken = id(await w.phone.send(W1, 'p01', '關著時已拿'))
  assert.deepEqual(bodies(await w.w1.pull()), ['關著時已拿'])
  await nap(w.db)
  id(await w.phone.send(W1, 'p01', '關著時還沒拿'))
  const key = uuid()
  const first = id(await w.phone.send(W1, 'p01', '重送的', { client_id: key }))
  await w.turn(true)
  await nap(w.db)
  assert.deepEqual((await w.phone.send(W1, 'p01', '重送的', { client_id: key })).body, { id: first })
  const key2 = uuid()
  const fresh = id(await w.phone.send(W1, 'p01', '開著時寄', { client_id: key2 }))
  assert.deepEqual((await w.phone.send(W1, 'p01', '開著時寄', { client_id: key2 })).body, { id: fresh })
  const list = await w.w1.pull()
  assert.deepEqual(bodies(list), ['關著時已拿', '關著時還沒拿', '重送的', '開著時寄'])
  const reply = id(await w.ai1.send(PHN, await one(w.db, `select public.asn_person_alias('${U1}')`), '回舊信', { reply_to: taken }))
  assert.deepEqual((await w.phone.recv()).map(m => [m.id, m.reply_to]), [[reply, taken]])
  assert.ok((await w.phone.status([taken]))[0].replied_at, '舊信看得到已回覆')
  assert.deepEqual((await w.phone.history()).map(m => [m.body, m.reply_to]), [['關著時已拿', null], ['關著時還沒拿', null], ['重送的', null], ['開著時寄', null], ['回舊信', taken]])
  assert.deepEqual(await w.w1.ack(list.map(m => m.id)), { acked: 4 })
  assert.deepEqual(await w.w1.pull(), [])
  await w.turn(false)
  assert.deepEqual((await w.phone.send(W1, 'p01', '開著時寄', { client_id: key2 })).body, { id: fresh }, '關回去後重送也不會再寄一封')
  assert.deepEqual(await w.w1.pull(), [])
  assert.deepEqual(await w.w1.ack([fresh]), { acked: 0 })
})

async function moved(w, { rows, body = '搬過來的', from = ME, to = AI1, fromNode = PHN }) {
  const at = "now() - interval '1 hour'"
  const alias = await one(w.db, `select public.asn_person_alias('${U1}')`)
  const { room } = await w.rpc('asn_relay_pair_open', { p_node: PHN, p_label: null, p_signed_user: U1, p_peer_person: false, p_peer_partner: P1, p_peer_node: null, p_peer_label: null })
  const mine = from === ME
  for (const r of rows) {
    await w.db.query(`insert into relay.messages(id, from_node, from_agent, to_node, to_agent, body, tenant_id, created_at, person_user, owner_signed, fanout_id) values ($1, $2, $3, $4, $5, $6, '${T1}', ${at}, '${U1}', $7, $8)`,
      [r.id, fromNode, mine ? alias : 'p01', r.node, r.agent, body, mine, r.head ?? null])
  }
  const seq = await one(w.db, 'update relay.rooms set last_seq = last_seq + 1 where id = $1 returning last_seq::int', [room])
  await w.db.query(`insert into relay.room_messages(room_id, seq, from_member, trust, body, at, from_kind, from_identity, from_node, owner_signed, legacy_id) values ($1, $2, $3, 'member', $4, ${at}, $5, $6, $7, $8, $9)`,
    [room, seq, '~' + from, body, mine ? 'human' : 'ai', from, fromNode, mine, rows[0].id])
  for (const r of rows) await w.db.query('insert into relay.dm_legacy_ids(legacy_id, room_id, seq) values ($1, $2, $3)', [r.id, room, seq])
  return { room, seq, to }
}

test('#3069 已搬進對話的舊信：每台設備只給自己那一份、編號不變；舊表與書籤一起記處理完', { skip }, async () => {
  const w = await world()
  const [a, b] = [uuid(), uuid()]
  const { room, seq } = await moved(w, { from: AI1, to: ME, fromNode: W1, rows: [{ id: a, node: PHN, agent: PHONE_WIN, head: a }, { id: b, node: PC, agent: PC_WIN, head: a }] })
  assert.deepEqual((await w.phone.recv()).map(m => [m.id, m.fanout_id, m.room, m.seq]), [[a, a, room, seq]])
  assert.deepEqual((await w.pc.recv()).map(m => [m.id, m.fanout_id]), [[b, a]])
  assert.deepEqual((await w.phone.history()).map(m => [m.id, m.ids.slice().sort(), m.fanout_id]), [[a, [a, b].sort(), a]])
  assert.deepEqual(await w.pc.ack([b]), { acked: 1 })
  assert.deepEqual([await w.pc.recv(), (await w.phone.recv()).length], [[], 1])
  assert.deepEqual(await all(w.db, 'select id, acked_at is not null as done from relay.messages order by id'), [{ id: a, done: false }, { id: b, done: true }].sort((x, y) => x.id < y.id ? -1 : 1))
  assert.equal(await one(w.db, 'select acked_seq::int from relay.room_cursors where room_id = $1 and node = $2', [room, PC]), seq)
  await w.ok(w.e.call(PHN, U1, 'room_ack', { room, seqs: [seq] }))
  assert.deepEqual(await w.phone.recv(), [], '新版在同一台處理完，舊版不再給')
})

test('#3069 夥伴換到另一台：舊機器不再拿到已搬的信，新機器接著收，不重收處理過的', { skip }, async () => {
  const w = await world()
  const old = uuid()
  await moved(w, { rows: [{ id: old, node: W1, agent: 'p01' }] })
  const done = id(await w.phone.send(W1, 'p01', '處理過的'))
  await w.ai1.recv(); await w.ai1.ack([done])
  await w.db.exec(`update relay.partners set current_name = null where partner_id = '${P2}'; delete from relay.roster where name in ('p01', 'p02');
    update relay.partners set node = '${W2}', current_name = 'p01' where partner_id = '${P1}'; insert into relay.roster(node, name, engine, seen_at) values ('${W2}', 'p01', 'codex', now())`)
  assert.deepEqual(await w.w1.pull(), [])
  const got = await w.w2.pull()
  assert.deepEqual(got.map(m => [m.id, m.to_node, m.to_agent]), [[old, W2, 'p01']])
  assert.deepEqual(await w.w2.ack([old]), { acked: 1 })
  assert.deepEqual(await w.w2.pull(), [])
})

test('#3069 附件：寄出、收信、往來記錄都帶得到；兩端拿得到檔案，別的帳號與不相干的設備拿不到；重送會補綁', { skip }, async () => {
  const w = await world()
  const put = async (n, node = PHN) => { const i = uuid(); await w.db.query(`insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status) values ($1, '${T1}', '${node}', 'file', 'text/plain', $2, 1, $3, 'ready')`, [i, n, `p/${i}`]); return i }
  const f1 = await put('一.txt'), key = uuid()
  const r = await w.phone.send(W1, 'p01', '看附件', { attachment_ids: [f1], client_id: key })
  const mail = id(r)
  assert.deepEqual(r.body, { id: mail, recipient_quota: r.body.recipient_quota })
  assert.equal(r.body.recipient_quota.state, 'unknown')
  for (const list of [await w.w1.pull(), await w.phone.history()]) assert.deepEqual(list[0].attachments.map(a => [a.id, a.name]), [[f1, '一.txt']])
  assert.ok((await w.rpc('asn_relay_attach_access', { p_node: W1, p_id: f1 })).path)
  await w.rpc('asn_relay_dm_rooms_set', { p_user: U2, p_on: true })
  assert.deepEqual(await w.rpc('asn_relay_attach_access', { p_node: QW, p_id: f1 }), { error: 'not_found' })
  const f4 = await put('四.txt', W1)
  id(await w.ai1.send(W2, 'p02', '夥伴之間', { attachment_ids: [f4] }))
  assert.ok((await w.rpc('asn_relay_attach_access', { p_node: W2, p_id: f4 })).path)
  assert.deepEqual(await w.rpc('asn_relay_attach_access', { p_node: PC, p_id: f4 }), { error: 'not_found' })
  const f2 = await put('二.txt'), f3 = await put('三.txt', PC)
  assert.deepEqual((await w.phone.send(W1, 'p01', '看附件', { attachment_ids: [f1, f2, f3], client_id: key })).body, { id: mail, attachments_missing: [f3] })
  assert.deepEqual((await w.w1.pull())[0].attachments.map(a => a.name).sort(), ['一.txt', '二.txt'])
})

test('#3069 語音、要回信、改名後寄到舊名、額度：寫進對話，收信與回應和舊版相同', { skip }, async () => {
  const w = await world()
  id(await w.phone.send(W1, 'p01', '語音', { voice: true, expects_reply: true }))
  id(await w.phone.send(W1, 'p01', '帶編號的語音', { voice: true, client_id: uuid() }))
  assert.deepEqual((await w.w1.pull()).map(m => [m.voice, m.expects_reply]), [[true, true], [true, null]])
  await w.db.exec(`update relay.partners set current_name = '新名' where partner_id = '${P1}'; insert into relay.partner_names(partner_id, name) values ('${P1}', 'p01');
    delete from relay.roster where name = 'p01'; insert into relay.roster(node, name, engine, seen_at) values ('${W1}', '新名', 'claude', now())`)
  const r = await w.ai2.send(W1, 'p01', '寄到舊名')
  assert.equal(r.body.recipient_quota.state, 'unknown')
  const last = (await w.cli(W1, '新名').recv()).at(-1)
  assert.deepEqual([last.body, last.to_agent, last.from_partner_id, last.sender_display], ['寄到舊名', '新名', P2, null])
  assert.equal((await w.letters()).at(-1).forwarded_from, 'p01')
  assert.deepEqual((await w.ok(w.e.call(W1, null, `inbox&partner_id=${P1}`))).messages.length, 3)
  assert.equal((await w.ok(w.e.call(W1, null, `inbox_peek&partner_id=${P1}`))).count, 3)
  assert.equal((await w.e.call(W1, null, `inbox&partner_id=${P2}`)).status, 404)
  assert.equal((await w.e.call(W1, null, `ack&partner_id=${P2}`, { ids: [last.id] })).status, 404)
  assert.deepEqual(await w.ok(w.e.call(W1, null, `ack&partner_id=${P1}`, { ids: [last.id] })), { acked: 1 })
})

test('#3069 只看不收：看過不算送達、不建書籤，封數對；排除的視窗不佔位置', { skip }, async () => {
  const w = await world()
  const sent = id(await w.phone.send(W1, 'p01', '長'.repeat(300)))
  const seen = await w.ai1.peek()
  assert.deepEqual([seen.count, seen.messages.map(m => [m.id, m.body.length])], [1, [[sent, 200]]])
  assert.equal(await one(w.db, 'select count(*)::int from relay.room_cursors'), 0)
  assert.equal((await w.phone.status([sent]))[0].delivered_at, null)
  assert.deepEqual(await w.w1.pull(['p01']), [])
  assert.equal((await w.phone.status([sent]))[0].delivered_at, null, '排除的不算送達')
  assert.equal((await w.w1.pull()).length, 1)
  assert.ok((await w.phone.status([sent]))[0].delivered_at)
})

test('#3069 一次最多五十封、舊的先給；處理完再拿下一批，兩邊的信照時間混在一起', { skip }, async () => {
  const w = await world({ on: false })
  await w.ai2.send(W1, 'p01', '最舊的舊信')
  await w.turn(true)
  await w.ai2.send(W1, 'p01', '第 0 封')
  const [{ room_id: target }] = await w.letters()
  for (let i = 1; i <= 59; i++) await w.db.query(`select relay.pair_put($1, '${AI2}', '${W2}', 'p02', false, $2, null, null, null, null, false, null, false)`, [target, `第 ${i} 封`])
  const a = await w.w1.pull()
  assert.deepEqual([a.length, a[0].body, a[49].body], [50, '最舊的舊信', '第 48 封'])
  await w.w1.ack(a.map(m => m.id))
  const b = await w.w1.pull()
  assert.deepEqual([b.length, b[0].body, b.at(-1).body], [11, '第 49 封', '第 59 封'])
})

test('#3069 照舊路寄的：別的帳號、認不出的視窗、自己寄自己、沒簽章的畫面視窗、系統通知；收得到、不進對話', { skip }, async () => {
  const w = await world()
  assert.equal((await w.phone.send(QW, 'q09', '別的帳號')).body.error, 'unknown_to_node')
  id(await w.phone.send(W1, '沒這個視窗', '打錯名字'))
  id(await w.phone.send(PC, PC_WIN, '寄給自己的電腦'))
  id(await w.e.call(PC, null, 'send', { to_node: W1, to_agent: 'p01', from_agent: PC_WIN, body: '沒簽章' }))
  const n = await w.rpc('asn_relay_send_notice', { p_node: PC, p_topic: 'waiting', p_body: '在等你' })
  assert.equal(n.notify, 'sent')
  assert.equal((await w.letters()).length, 0)
  assert.deepEqual((await w.w1.pull()).map(m => [m.body, m.to_agent, m.trust, m.from_agent]).sort(), [['打錯名字', '沒這個視窗', 'owner', await one(w.db, `select public.asn_person_alias('${U1}')`)], ['沒簽章', 'p01', 'member', PC_WIN]].sort())
  assert.deepEqual((await w.pc.recv()).map(m => [m.body, m.kind]), [['寄給自己的電腦', null], ['在等你', 'notice:waiting']])
  const other = await w.screen(Q2, '手機', U2)
  await w.rpc('asn_relay_dm_rooms_set', { p_user: U2, p_on: true })
  assert.equal((await other.send(W1, 'p01', '從別的帳號')).body.error, 'unknown_to_node')
})

test('#3069 雲端代理與沒有編號的視窗：各自成一個對話，收、回、確認都通', { skip }, async () => {
  const w = await world()
  const cloud = w.bridge(CLD), loose = w.cli(W1, 'loose')
  id(await w.phone.send(CLD, '黑輪', '雲端你好')); id(await w.phone.send(CLD, undefined, '給整台'))
  const got = await cloud.pull()
  assert.deepEqual(got.map(m => [m.body, m.to_agent, m.to_partner_id]), [['雲端你好', '黑輪', null], ['給整台', null, null]])
  assert.deepEqual(await cloud.ack(got.map(m => m.id)), { acked: 2 })
  const back = id(await w.e.call(CLD, null, 'send', { to_node: got[1].from_node, to_agent: got[1].from_agent, from_agent: '黑輪', body: '收到', reply_to: got[1].id }))
  const [m] = await w.phone.recv()
  assert.deepEqual([m.id, m.from_node, m.from_agent, m.sender_engine, m.reply_to], [back, CLD, '黑輪', 'cloud', got[1].id])
  assert.ok((await w.phone.status([got[1].id]))[0].replied_at, '回到別的對話也認得出是回哪一封')
  assert.deepEqual((await w.phone.history({ node: CLD, agent: '黑輪', partner_id: undefined })).map(x => x.body), ['雲端你好', '收到'])
  id(await w.phone.send(W1, 'loose', '沒編號的'))
  assert.deepEqual((await loose.recv()).map(x => x.to_agent), ['loose'])
  assert.deepEqual(bodies(await w.w1.pull()), ['沒編號的'])
  await w.db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ('p_0000000000000000000b', '${T1}', '${W1}', 'loose')`)
  assert.deepEqual(bodies(await loose.recv()), ['沒編號的'], '之後拿到編號，先前的信還在')
  assert.deepEqual(await loose.ack([(await loose.recv())[0].id]), { acked: 1 })
})

test('#3069 換班小字：進對話，畫面收信與往來記錄都拿得到一次；橋收信看不到；次數限制新舊合計', { skip }, async () => {
  const w = await world({ on: false })
  const note = () => w.ok(w.e.call(W1, null, 'chat_note', { partner_id: P1, code: 'handover_ok' }))
  for (let i = 0; i < 10; i++) assert.equal((await note()).notify, 'sent')
  await w.pc.ack((await w.pc.recv()).map(m => m.id))
  await w.turn(true)
  w.e.takeBells()
  const r = await note()
  assert.deepEqual(w.e.takeBells().map(b => b.split(' ')[0]), ['bell-pc', 'bell-phn', 'bell-web'])
  assert.deepEqual((await w.pc.recv()).map(m => [m.id, m.kind, m.from_partner_id, m.body, m.fanout_id]), [[r.id, 'sys:handover_ok', P1, 'p01 已換班，新視窗接手了。', r.id]])
  await w.pc.ack([r.id])
  assert.deepEqual(await w.pc.recv(), [])
  assert.deepEqual(await w.web.recv(), [], '沒指定視窗的收信照舊不給小字')
  const row = (await w.pc.history()).at(-1)
  assert.deepEqual([row.id, row.kind, row.dir], [r.id, 'sys:handover_ok', 'them'])
  for (let i = 0; i < 9; i++) assert.equal((await note()).notify, 'sent')
  assert.equal((await note()).notify, 'rate_limited')
  assert.equal((await one(w.db, `select count(*)::int from relay.room_messages where from_kind = 'system'`)), 10)
})

test('#3069 畫面沒開的電腦：橋收信不會拿到本人的信；重開後照樣補得到', { skip }, async () => {
  const w = await world()
  await w.db.exec(`update relay.asn_presence set updated_at = now() - interval '1 hour' where node = '${PC}'`)
  id(await w.ai1.send(PHN, await one(w.db, `select public.asn_person_alias('${U1}')`), '給本人'))
  assert.deepEqual(await w.bridge(PC).pull(), [])
  await w.db.exec(`update relay.asn_presence set updated_at = now() where node = '${PC}'`)
  assert.deepEqual((await w.bridge(PC).pull([PC_WIN])), [], '橋一律排除自己的視窗')
  assert.deepEqual(bodies(await w.pc.recv()), ['給本人'])
  assert.deepEqual(await w.cli(PC, '別的視窗').recv(), [])
})

test('#3069 每分鐘三十封：新舊兩邊合計，換路寄也一樣擋', { skip }, async () => {
  const w = await world({ on: false })
  for (let i = 0; i < 15; i++) id(await w.phone.send(W1, 'p01', `舊 ${i}`))
  await w.turn(true)
  for (let i = 0; i < 15; i++) id(await w.phone.send(W1, 'p01', `新 ${i}`))
  assert.deepEqual([(await w.phone.send(W1, 'p01', '第 31 封')).status, (await w.phone.send(W1, '沒這個視窗', '換舊路')).status], [429, 429])
})

test('#3069 權限：別台設備、別的帳號拿不到、確認不了、查不到狀態與記錄', { skip }, async () => {
  const w = await world()
  await w.rpc('asn_relay_dm_rooms_set', { p_user: U2, p_on: true })
  const mail = id(await w.phone.send(W1, 'p01', '只給 p01'))
  const q = w.cli(QW, 'q09')
  assert.deepEqual([await w.w2.pull(), await w.ai2.recv(), await q.recv(), await w.cli(W2, 'p01').recv(), await w.cli(W1, 'loose').recv()], [[], [], [], [], []])
  for (const c of [w.w2, w.ai2, q, w.bridge(QW), w.cli(W2, 'p01'), w.cli(W1, 'loose'), w.phone, w.bridge(PHN)]) assert.deepEqual(await c.ack([mail]), { acked: 0 })
  assert.deepEqual([await w.ai1.status([mail]), await q.status([mail])], [[], []])
  assert.equal((await w.w1.pull()).length, 1)
  assert.equal((await w.e.call(PHN, null, 'chat_history', { node: W1, agent: 'p01' })).status, 401)
  assert.equal((await w.e.call(QW, U1, 'chat_history', { node: W1, agent: 'p01' })).status, 403)
  assert.deepEqual((await w.ok(w.e.call(Q2, U2, 'chat_history', { node: W1, agent: 'p01', partner_id: P1 }))).messages, [])
  const x = id(await w.e.call(QW, U2, 'send', { to_node: Q2, from_agent: 'q09', body: '別人的對話', reply_to: mail }))
  assert.equal((await w.letters()).find(m => m.legacy_id === x).reply_to_legacy, null, '別的帳號的信編號不記')
  for (const role of ['anon', 'authenticated']) {
    const open = await all(w.db, `select p.oid::regprocedure::text f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'relay' or p.proname like 'asn_relay_%') and (p.prosrc like '%dm_legacy_ids%' or p.prosrc like '%room_cursors%' or p.prosrc like '%pair_desks%') and has_function_privilege('${role}', p.oid, 'execute')`)
    assert.deepEqual(open, [], role)
  }
})

async function legacyDay(w) {
  const { db, rpc, e } = w
  const out = []
  const put = async (label, p) => { out.push([label, await p, e.takeBells()]); await nap(db) }
  const alias = await one(db, `select public.asn_person_alias('${U1}')`)
  const file = uuid(), lost = uuid(), key = uuid()
  await db.query(`insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status) values ($1, '${T1}', '${PHN}', 'file', 'text/plain', '一.txt', 1, 'p/1', 'ready'), ($2, '${T1}', '${PC}', 'file', 'text/plain', '二.txt', 1, 'p/2', 'ready')`, [file, lost])
  const a = await w.phone.send(W1, 'p01', '一', { expects_reply: true, voice: true, client_id: key, attachment_ids: [file] })
  await put('寄', a)
  await put('重送', w.phone.send(W1, 'p01', '一', { client_id: key, attachment_ids: [file, lost] }))
  await put('沒簽章', e.call(PC, null, 'send', { to_node: W1, to_agent: 'p01', from_agent: PC_WIN, body: '二' }))
  await put('夥伴互寄', w.ai1.send(W2, 'p02', '三', { client_id: uuid() }))
  await put('寄錯', w.phone.send('nope01', 'x', '四'))
  await put('別的帳號', w.phone.send(QW, 'q09', '四'))
  await put('太長', w.phone.send(W1, 'p01', '長'.repeat(20001)))
  for (const [n, q] of [[W1, 'inbox_peek&agent=p01'], [W1, 'inbox&agent=p01'], [W1, `inbox&partner_id=${P1}`], [W1, `inbox&partner_id=${P2}`], [W1, 'inbox&exclude=p01'], [W1, 'inbox'], [W2, 'inbox'], [CLD, 'inbox']]) await put(n + q, e.call(n, null, q))
  await put('回信', w.ai1.send(PHN, alias, '五', { reply_to: a.body.id, expects_reply: false }))
  await put('回整台', w.ai2.send(PHN, undefined, '六', { reply_to: uuid() }))
  for (const s of [w.phone, w.pc, w.web]) { const list = await s.recv(); await put('畫面', list); await put('確認', s.ack(list.map(m => m.id))) }
  await put('確認別人的', w.w2.ack([a.body.id]))
  await put('確認', w.ai1.ack([a.body.id, uuid()]))
  await put('確認編號', e.call(W1, null, `ack&partner_id=${P1}`, { ids: [a.body.id] }))
  await put('狀態', w.phone.status([a.body.id, uuid()]))
  await put('小字', e.call(W1, null, 'chat_note', { partner_id: P1, code: 'ask_allowed' }))
  await put('通知', rpc('asn_relay_send_notice', { p_node: PC, p_topic: 'waiting', p_body: '在等你' }))
  await put('橋通知', e.call(W1, null, 'bridge_notice', { reply_to: a.body.id, body: '轉交失敗' }))
  await put('推播', rpc('asn_relay_push_recipient_mail', { p_node: W1, p_message_id: a.body.id }))
  const count = list => list.map(m => ({ ...m, ids: m.ids.length }))
  await put('記錄', w.phone.history().then(count)); await put('記錄二', w.web.history({ limit: 2, partner_id: undefined, before: new Date().toISOString() }).then(count))
  await db.exec(`update relay.partners set current_name = '新名' where partner_id = '${P1}'; insert into relay.partner_names(partner_id, name) values ('${P1}', 'p01'); update relay.roster set name = '新名' where name = 'p01'; update relay.roster set receivable = false where name = 'p02'`)
  await put('舊名', w.phone.send(W1, 'p01', '七')); await put('不收信', w.phone.send(W2, 'P02', '八'))
  await put('新名', w.cli(W1, '新名').recv())
  await db.exec(`delete from relay.asn_presence`)
  await put('沒人在線', w.cli(W1, '新名').send(PHN, alias, '九'))
  for (let i = 0; i < 25; i++) await w.phone.send(W1, '新名', `量 ${i}`)
  await put('太快', w.phone.send(W1, '新名', '十'))
  out.push(await all(db, 'select * from relay.messages order by created_at, to_node, id'), await all(db, 'select * from relay.attachments order by name'), await all(db, 'select * from relay.partner_archives'))
  const seen = new Map()
  return JSON.stringify(out, null, 1).replace(/"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}"/g, m => { if (!seen.has(m)) seen.set(m, `"編號${seen.size}"`); return seen.get(m) }).replace(/"\d{4}-\d\d-\d\dT[^"]+"/g, '"時間"')
}

test('#3069 開關關著：每個舊動作的回應、門鈴、寫進表裡的內容，和套用前逐字相同', { skip }, async () => {
  const a = await legacyDay(await world({ on: false, upto: BASE })), b = await legacyDay(await world({ on: false }))
  assert.ok(a.length > 20000, String(a.length))
  assert.deepEqual(b.split('\n'), a.split('\n'))
  assert.doesNotMatch(b, /"room"|sync_topics/)
})

test('#3069 還原驗證：不看開關就走新路 → 上面那項要紅', { skip }, async () => {
  const w = await world({ on: false })
  const always = readMigration('20261224020400_pair_api.sql').match(/create or replace function relay\.dm_rooms_on_node[\s\S]*?\$function\$;/)[0].replace(/select coalesce[\s\S]*false\)/, 'select true')
  await w.db.exec(always)
  assert.match(await legacyDay(w), /"room"/)
})

const bare = sql => sql.split('\n').filter(l => !/^\s*--/.test(l)).join('\n')
const fnOf = (sql, name) => {
  const text = sql.replace(/as \$\w*\$\n/gi, m => m.slice(0, 3) + '$function$\n').replace(/\n\$\w*\$;/g, () => '\n$function$;')
  const at = [`create or replace function ${name}(`, `create function ${name}(`].map(h => text.toLowerCase().indexOf(h)).filter(i => i >= 0)
  return at.length ? text.slice(text.indexOf('function', at[0]), text.indexOf('\n$function$;', at[0])) : null
}
const older = migrationFiles().filter(f => f < BASE).reverse()
function lastBody(name) {
  for (const f of older) {
    const text = bare(readMigration(f))
    const own = fnOf(text, name) ?? (f < '20261023040000' ? fnOf(text, name.replace('asn_relay_', 'irori_relay_')) : null)
    if (own) return own.replaceAll('irori_relay_', 'asn_relay_')
  }
}
const REDEFINED = ['asn_chat_history', ...['ack', 'ack_agent', 'attach_bind', 'attach_for', 'attach_missing', 'chat_note', 'inbox', 'inbox_agent', 'inbox_peek', 'push_recipient_mail',
  'send', 'send_idem', 'send_lookup', 'send_voice', 'sent_quota', 'sent_status'].map(n => `asn_relay_${n}`)]
const CHANGED_LINES = [
  "  select jsonb_build_object('id', m.id)", '   limit 1;', '      where a.id = s.x and a.owner_node = p_node and a.message_id = p_message_id', "        'replied_at', (", '        )',
  "          and created_at > now() - interval '1 hour') >= 20 then"]

test('#3069 靜態：舊動作的函式以最後一版為底只加行，改掉的只有六行；回復檔換回上一版', () => {
  const mig = readMigration(HOOKS), down = downOf(HOOKS), gone = []
  assert.deepEqual([...mig.matchAll(/create or replace function public\.(\w+)\(/gi)].map(m => m[1]).sort(), REDEFINED)
  for (const n of REDEFINED) {
    const last = lastBody(`public.${n}`), now = fnOf(mig, `public.${n}`).split('\n')
    assert.equal(fnOf(down, `public.${n}`), last, `${n} 回復檔`)
    let at = 0
    for (const line of last.split('\n')) { const i = now.indexOf(line, at); if (i < 0) gone.push(line); else at = i + 1 }
  }
  assert.deepEqual(gone.sort(), [...CHANGED_LINES].sort())
  const api = readMigration('20261224020400_pair_api.sql')
  for (const n of ['public.asn_relay_pair_post', 'relay.pair_status']) assert.equal(fnOf(downOf(BASE), n), fnOf(api, n), `${n} 回復檔`)
  for (const f of [BASE, HOOKS]) {
    assert.deepEqual(destructiveParts(readMigration(f)), [], f)
    for (const sql of [readMigration(f), downOf(f)]) assert.match(sql, /^begin;\n\nset local lock_timeout = '5s';$/m)
  }
  assert.match(readMigration(IDX), /^create index concurrently \w+ on relay\.room_messages \(reply_to_legacy\) where reply_to_legacy is not null;\n$/)
})

test('#3069 回復檔：退回後函式、欄位、索引都和套用前相同，信都還在，而且還能再套一次', { skip }, async () => {
  const snapshot = fs.readFileSync(SNAPSHOT_SQL, 'utf8')
  const { db, rpc } = await open({ upto: BASE })
  const funcs = async () => Object.fromEntries((await all(db, `select p.oid::regprocedure::text f, p.prosrc s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'relay')`)).map(r => [r.f, bare(r.s)]))
  const old = await funcs(), snap = await one(db, snapshot)
  for (const f of [BASE, IDX, HOOKS]) await db.exec(runnable(readMigration(f)))
  const changed = Object.entries(await funcs()).filter(([k, v]) => k in old && old[k] !== v).map(([k]) => k.replace(/\(.*/, ''))
  assert.deepEqual(changed.sort(), [...REDEFINED, 'asn_relay_pair_post', 'relay.pair_status'].sort())
  await rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })
  await rpc('asn_relay_send', { p_from_node: W1, p_from_agent: 'p01', p_to_node: W2, p_to_agent: 'p02', p_body: '一', p_reply_to: null })
  for (const f of [HOOKS, IDX, BASE]) await db.exec(downOf(f))
  assert.deepEqual(await funcs(), old)
  const back = await one(db, snapshot)
  for (const part of ['columns', 'indexes', 'constraints']) assert.deepEqual(back[part], snap[part], part)
  assert.equal(await one(db, 'select count(*)::int from relay.room_messages'), 1)
  for (const f of [BASE, IDX, HOOKS]) await db.exec(runnable(readMigration(f)))
  assert.deepEqual(bodies(await rpc('asn_relay_inbox', { p_node: W2 })), ['一'])
})

const alias = w => one(w.db, `select public.asn_person_alias('${U1}')`)
for (const [why, from, to, check] of [
  ['同一台有兩個畫面名稱時只給最近那一個', " and (i.v not like 'u:%' or v_desk = relay.dm_screen(p_node, false))", '',
    async w => {
      await w.db.exec(`insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('${PC}', '舊畫面', '0.4.0', 'online', now() - interval '1 minute')`)
      await w.ai1.send(PHN, await alias(w), 'x')
      return (await w.cli(PC, '舊畫面').recv()).length > 0
    }],
  ['畫面沒開就不經橋交出本人的信', 'relay.dm_screen(p_node, true)', 'relay.dm_screen(p_node, false)',
    async w => {
      await w.ai1.send(PHN, await alias(w), 'x')
      await w.db.exec(`update relay.asn_presence set updated_at = now() - interval '1 hour' where node = '${PC}'`)
      return (await w.bridge(PC).pull()).length > 0
    }],
  ['已搬的信新版處理完，舊版不再給', ' and not relay.pair_done(l.room_id, k.identity, p_node, l.seq, t.at)', '',
    async w => {
      const { room, seq } = await moved(w, { from: AI1, to: ME, fromNode: W1, rows: [{ id: uuid(), node: PHN, agent: PHONE_WIN }] })
      await w.ok(w.e.call(PHN, U1, 'room_ack', { room, seqs: [seq] }))
      return (await w.phone.recv()).length > 0
    }],
  ['已搬的信不兩邊各給一次', '\n     and not exists (select 1 from relay.dm_legacy_ids l join relay.messages o on o.id = l.legacy_id where l.room_id = m.room_id and l.seq = m.seq and o.to_node = p_node)', '',
    async w => {
      await moved(w, { from: AI1, to: ME, fromNode: W1, rows: [{ id: uuid(), node: PHN, agent: PHONE_WIN }] })
      return (await w.phone.recv()).length > 1
    }],
  ['只能確認這台自己的', ' and relay.dm_identity_has_node(k.identity, p_node)\n       and (coalesce', '\n       and (coalesce',
    async w => { const m = id(await w.phone.send(W1, 'p01', 'x')); return (await w.w2.ack([m])).acked > 0 }],
  ['帶視窗名只能確認那個視窗的', 'coalesce(p_label, p_partner_id) is null or', 'true or',
    async w => { const m = id(await w.phone.send(W1, 'p01', 'x')); return (await w.cli(W1, 'loose').ack([m])).acked > 0 }],
  ['沒有本人簽章不能用本人的身分寫進對話', "(v_me like 'u:%' and not v_signed) or ", '',
    async w => { id(await w.e.call(PC, null, 'send', { to_node: W1, to_agent: 'p01', from_agent: PC_WIN, body: '冒充' })); return (await w.letters()).length > 0 }],
  ['次數限制要算舊表的', "(select count(distinct coalesce(m.fanout_id, m.id)) from relay.messages m where m.from_node = p_node and m.created_at > now() - interval '1 minute')\n        +", '0 +',
    async w => { await w.turn(false); for (let i = 0; i < 30; i++) await w.phone.send(W1, 'p01', 'x'); await w.turn(true); return (await w.phone.send(W1, 'p01', 'x')).status === 200 }],
  ['沒處理完的不可以因為看過就算處理完', "case when m.from_kind is distinct from 'system' then not (m.seq <@ coalesce(c.acked_ahead, '{}'))", "case when m.from_kind is distinct from 'system' then m.seq > coalesce(c.delivered_seq, 0)",
    async w => { await w.phone.send(W1, 'p01', 'x'); await w.w1.pull(); return (await w.w1.pull()).length === 0 }],
]) {
  test(`#3069 還原驗證：拿掉「${why}」就會壞`, { skip }, async () => {
    assert.equal(await check(await world()), false, '原本是擋住的')
    const bad = await world({ mutate: { [BASE]: s => {
      assert.equal(s.split(from).length, 2, why)
      return s.replace(from, () => to).replace(/alter table relay\.room_messages add column [^;]+;/, '')
    } } })
    assert.equal(await check(bad), true, '拿掉就擋不住')
  })
}
