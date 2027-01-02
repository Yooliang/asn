import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { readMigration, runnable } from '../tools/schema-lib.mjs'
import { dmFixture, one, all, U1, U2, T1, PHN, PC, W1, W2, WEB, CLD, Q2, QW, P1, P2, P9, ME, AI1, AI2 } from './_dm_fixture.mjs'

closeAtEnd()
const API = '20261227500600_pair_api.sql'
const INDEXES = ['20261227500300_room_messages_push_due_idx.sql', '20261227500400_room_messages_node_at_idx.sql', '20261227500500_rooms_pair_b_idx.sql']
const downOf = f => readMigration(`../rollback/${f.replace('.sql', '_down.sql')}`)
const { open, skip } = await dmFixture()

const as = (node, label = null, user = null) => ({ p_node: node, p_label: label, p_signed_user: user })
const me = as(PHN, null, U1), ai1 = as(W1, 'p01'), ai2 = as(W2, 'p02')

async function start(opts = {}) {
  const { db, rpc } = await open(opts)
  await rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })
  return { db, rpc, ...api(rpc) }
}
function api(rpc) {
  const openWith = (who, peer) => rpc('asn_relay_pair_open', { ...who, p_peer_person: false, p_peer_partner: null, p_peer_node: null, p_peer_label: null, ...peer })
  return {
    openWith,
    post: (who, room, body, x = {}) => rpc('asn_relay_pair_post', { ...who, p_room: room, p_body: body, ...x }),
    read: (who, room, x = {}) => rpc('asn_relay_pair_read', { ...who, p_room: room, p_since: null, p_limit: null, p_tail: false, p_mark: null, p_pending: false, ...x }),
    ack: (who, room, seqs, upto = null) => rpc('asn_relay_room_ack', { ...who, p_room: room, p_seqs: seqs, p_upto: upto }),
    delivered: (who, room, upto) => rpc('asn_relay_room_delivered', { ...who, p_room: room, p_upto: upto }),
  }
}
async function talk(s, n = 0) {
  const { room } = await s.openWith(me, { p_peer_partner: P1 })
  for (let i = 1; i <= n; i++) await s.db.query(`select relay.room_append($1, '~u:${U1}', 'owner', $2, '{}', 'human', false, '${U1}')`, [room, `第 ${i} 則`])
  await s.db.query(`update relay.room_messages set from_identity = '${ME}', from_node = '${PHN}' where room_id = $1`, [room])
  return room
}
const state = r => ({ acked: r.acked_seq, ahead: r.acked_ahead, delivered: r.delivered_seq })
const pendingSeqs = async (s, who, room) => (await s.read(who, room, { p_pending: true })).messages.map(m => m.seq)

test('#3069 開對話：同一對不管誰先開、從哪支設備開都是同一個；自己對自己、不存在的、別的帳號的都開不起來', { skip }, async () => {
  const s = await start()
  const a = await s.openWith(me, { p_peer_partner: P1 })
  assert.match(a.room, /^dm-[0-9a-f]{20}$/)
  assert.equal(a.key, ME)
  assert.deepEqual([a.peer.key, a.peer.partner_id, a.peer.node], [AI1, P1, W1])
  for (const [who, peer] of [
    [as(PC, null, U1), { p_peer_node: W1, p_peer_label: 'p01' }], [as(WEB, null, U1), { p_peer_partner: P1 }],
    [ai1, { p_peer_person: true }], [ai1, { p_peer_node: await one(s.db, `select public.asn_person_alias('${U1}')`) }], [ai1, { p_peer_node: PHN }],
  ]) assert.equal((await s.openWith(who, peer)).room, a.room, JSON.stringify([who, peer]))
  const b = await s.openWith(ai1, { p_peer_partner: P2 })
  assert.equal((await s.openWith(ai2, { p_peer_partner: P1 })).room, b.room)
  assert.notEqual(b.room, a.room)
  assert.equal((await s.openWith(ai1, { p_peer_partner: P1 })).error, 'same_identity')
  assert.equal((await s.openWith(me, { p_peer_person: true })).error, 'same_identity')
  await s.rpc('asn_relay_dm_rooms_set', { p_user: U2, p_on: true })
  for (const peer of [{ p_peer_partner: P9 }, { p_peer_node: QW, p_peer_label: 'q09' }, { p_peer_node: Q2 }, { p_peer_node: 'nope01' }, { p_peer_node: W1, p_peer_label: '沒這個視窗' }, {}]) {
    assert.deepEqual(await s.openWith(me, peer), { error: 'not_found' }, JSON.stringify(peer))
  }
  assert.equal(await one(s.db, `select count(*)::int from relay.rooms where kind = 'pair'`), 2)
  assert.deepEqual((await all(s.db, `select identity, member, user_id, partner_id from relay.room_members where room_id = $1 order by identity`, [a.room])), [
    { identity: AI1, member: `~${AI1}`, user_id: null, partner_id: P1 }, { identity: ME, member: `~${ME}`, user_id: U1, partner_id: null }])
})

test('#3069 開關關著：開不了、列表與在線回報沒有多欄位；開過再關，寄讀收下處理完、附件都當作不是成員', { skip }, async () => {
  const s = await start()
  const room = await talk(s, 2)
  await s.db.query(`insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status, room_id, room_seq) values
    ('${T1}', '${T1}', '${PHN}', 'file', 'text/plain', 'a.txt', 1, 'p/a', 'ready', $1, 1)`, [room])
  const list = () => s.rpc('asn_relay_group_list', { p_node: PHN, p_owner: false, p_signed_user: U1 })
  const seen = async () => (({ bell_topics, bell_due_ms, ...rest }) => rest)(await s.rpc('asn_relay_asn_presence_set', { p_node: PC, p_window: '桌機的畫面', p_version: '0.4.1', p_status: 'online', p_psm: null }))
  assert.deepEqual(await seen(), { ok: true, dm_rooms: true })
  assert.deepEqual((await list()).pairs.map(p => p.room), [room])
  await s.rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: false })
  assert.deepEqual(await seen(), { ok: true })
  assert.deepEqual(await list(), { rooms: [], left_rooms: [] })
  assert.deepEqual(await s.openWith(me, { p_peer_partner: P1 }), { error: 'dm_rooms_off' })
  const no = { error: 'not_member' }
  assert.deepEqual([await s.post(me, room, 'x'), await s.read(ai1, room), await s.ack(ai1, room, [1]), await s.delivered(ai1, room, 1)], [no, no, no, no])
  assert.deepEqual(await s.rpc('asn_relay_attach_access', { p_node: W1, p_id: T1 }), { error: 'not_found' })
  assert.deepEqual(await s.rpc('asn_relay_sent_status', { p_node: PHN, p_ids: await one(s.db, `select array_agg(legacy_id) from relay.dm_legacy_ids`) }), [])
})

test('#3069 寄信：叫醒鈴只響對方那端，同步鈴只響寄件人自己有回報支援的其他設備；對方是人才排推播', { skip }, async () => {
  const s = await start()
  const { room } = await s.openWith(me, { p_peer_partner: P1 })
  await s.db.exec(`insert into relay.asn_presence(node, window_name, version, status) values ('${PHN}', '手機畫面', '0.4.0', 'online'), ('${WEB}', 'Chrome', '0.4.0', 'online'), ('${W2}', '辦公機畫面', '0.4.0', 'online')`)
  const first = await s.post(me, room, '在嗎', { p_expects_reply: true })
  assert.deepEqual(first.bell_topics, ['bell-w1'])
  assert.deepEqual(first.sync_topics, [], '沒有設備回報支援就不敲')
  assert.equal(first.push, false)
  for (const n of [PC, PHN]) assert.deepEqual(await s.rpc('asn_relay_set_node_caps', { p_node: n, p_caps: { dm_sync: 1 } }), { ok: true })
  assert.deepEqual((await s.post(me, room, '第二則')).sync_topics, ['bell-pc'], '寄出的那台不敲')
  const back = await s.post(ai1, room, '在', { p_reply_to_seq: 1 })
  assert.deepEqual([...back.bell_topics].sort(), ['bell-pc', 'bell-phn', 'bell-w2', 'bell-web'])
  assert.deepEqual([back.sync_topics, back.push], [[], true], '夥伴寄的沒有同步鈴')
  assert.deepEqual(await s.rpc('asn_relay_pair_take_push', { p_node: W1 }), { users: [U1] })
  assert.deepEqual(await s.rpc('asn_relay_pair_take_push', { p_node: W1 }), { users: [] }, '同一則只推一次')
  await s.post(ai1, room, '太久以前')
  await s.db.exec(`update relay.room_messages set push_due = now() - interval '3 minutes' where push_due is not null`)
  assert.deepEqual(await s.rpc('asn_relay_pair_take_push', { p_node: W1 }), { users: [] })
  assert.equal(await one(s.db, 'select count(*)::int from relay.room_messages where push_due is not null'), 0)
  const m = (await all(s.db, 'select * from relay.room_messages where seq = 1'))[0]
  assert.deepEqual([m.from_identity, m.from_node, m.owner_signed, m.trust, m.expects_reply, m.from_kind], [ME, PHN, true, 'owner', true, 'human'])
  assert.deepEqual(await one(s.db, `select jsonb_agg(jsonb_build_array(seq, legacy_id) order by seq) from relay.dm_legacy_ids`), await one(s.db, `select jsonb_agg(jsonb_build_array(seq, legacy_id) order by seq) from relay.room_messages`))
})

test('#3069 讀信：待處理照編號給、每批最多五十則；自己寄的與系統說明不用處理；四段狀態照設計算', { skip }, async () => {
  const s = await start()
  const { room } = await s.openWith(me, { p_peer_partner: P1 })
  const q = await s.post(me, room, '問題')
  const st = async () => (await s.rpc('asn_relay_sent_status', { p_node: PHN, p_ids: [q.id] }))[0]
  const has = x => [!!x.delivered_at, !!x.acked_at, !!x.replied_at]
  assert.deepEqual(has(await st()), [false, false, false])
  await s.delivered(ai1, room, 1)
  assert.deepEqual(has(await st()), [true, false, false])
  await s.ack(ai1, room, [1])
  assert.deepEqual(has(await st()), [true, true, false])
  await s.post(ai1, room, '順便說別的')
  assert.deepEqual(has(await st()), [true, true, false], '沒指明回哪一則不算回覆')
  await s.post(me, room, '自己補充', { p_reply_to_seq: 1 })
  assert.deepEqual(has(await st()), [true, true, false], '自己回自己不算')
  await s.post(ai1, room, '答案', { p_reply_to_seq: 1 })
  assert.deepEqual(has(await st()), [true, true, true])
  assert.deepEqual((await s.read(me, room)).reads.map(r => r.seq), [1, 3])

  await s.db.query(`select relay.room_append($1, '~sys', 'member', '說明', '{}', 'system', false, null)`, [room])
  const r = await s.read(ai1, room, { p_since: 0 })
  assert.deepEqual(r.messages.map(m => [m.seq, m.for_me, m.pending]), [[1, true, false], [2, false, false], [3, true, true], [4, false, false], [5, false, false]])
  assert.deepEqual(await pendingSeqs(s, ai1, room), [3])
  assert.deepEqual(state(await s.ack(ai1, room, [3])), { acked: 5, ahead: [], delivered: 5 }, '後面只剩自己寄的與系統說明，水位直接到底')
  await s.db.query(`select relay.room_append($1, 'x', 'owner', 'n' || g, '{}', 'human', false, null) from generate_series(1, 60) g`, [room])
  assert.equal((await pendingSeqs(s, ai1, room)).length, 50)
  assert.equal((await s.read(ai1, room, { p_tail: true, p_limit: 2 })).messages.at(-1).seq, 65)
})

test('#3069 跳號處理完：只算那一則，補齊了水位才前進；重複、水位以內、不存在的都當成功', { skip }, async () => {
  const s = await start()
  const room = await talk(s, 5)
  assert.deepEqual(state(await s.ack(ai1, room, [5])), { acked: 0, ahead: [[5, 5]], delivered: 5 })
  assert.deepEqual(await pendingSeqs(s, ai1, room), [1, 2, 3, 4], '第 1～4 則不可以消失')
  assert.deepEqual(state(await s.ack(ai1, room, [2, 1])), { acked: 2, ahead: [[5, 5]], delivered: 5 })
  assert.deepEqual(state(await s.ack(ai1, room, [1, 5, 99])), { acked: 2, ahead: [[5, 5]], delivered: 5 })
  assert.deepEqual(state(await s.ack(ai1, room, [3, 4])), { acked: 5, ahead: [], delivered: 5 })
  assert.deepEqual(await pendingSeqs(s, ai1, room), [])
  assert.deepEqual((await s.ack(ai1, room, null)), { error: 'bad_request' })
  assert.deepEqual((await s.ack(ai1, room, Array.from({ length: 101 }, (_, i) => i + 1))), { error: 'bad_request' })
})

test('#3069 中間一則失敗：後面照樣記完、只重送失敗那則；帶到這一則為止不超過最後一則；舊水位晚到不倒退', { skip }, async () => {
  const s = await start()
  const room = await talk(s, 6)
  await s.ack(ai1, room, [1, 3, 4, 5, 6])
  assert.deepEqual(await pendingSeqs(s, ai1, room), [2])
  assert.deepEqual(state(await s.ack(ai1, room, null, 999)), { acked: 6, ahead: [], delivered: 6 })
  assert.deepEqual(state(await s.ack(ai1, room, null, 1)), { acked: 6, ahead: [], delivered: 6 })
  assert.deepEqual(state(await s.delivered(ai1, room, 2)), { acked: 6, ahead: [], delivered: 6 })
  await s.read(me, room, { p_since: 0, p_mark: true })
  await s.read(me, room, { p_since: 0, p_limit: 2, p_mark: true })
  assert.equal(await one(s.db, `select read_seq::int from relay.room_members where identity = '${ME}'`), 6)
})

test('#3069 九十天清理留洞：水位自己跨過去，編號不重用，沒處理的被清掉就不再待處理', { skip }, async () => {
  const s = await start()
  const room = await talk(s, 5)
  await s.ack(ai1, room, [1, 4])
  await s.db.exec(`delete from relay.room_messages where seq in (2, 3)`)
  assert.deepEqual(await pendingSeqs(s, ai1, room), [5])
  assert.deepEqual(state(await s.ack(ai1, room, [4])), { acked: 4, ahead: [], delivered: 4 })
  await s.db.exec(`delete from relay.room_messages`)
  assert.equal((await s.post(me, room, '新的')).seq, 6)
  assert.deepEqual(await pendingSeqs(s, ai1, room), [6])
})

test('#3069 收下的水位：先收到 3 再送 1，留在 3；這時還沒處理完的照樣待處理', { skip }, async () => {
  const s = await start()
  const room = await talk(s, 4)
  assert.deepEqual(state(await s.delivered(ai1, room, 3)), { acked: 0, ahead: [], delivered: 3 })
  assert.deepEqual(state(await s.delivered(ai1, room, 1)), { acked: 0, ahead: [], delivered: 3 })
  assert.deepEqual(await pendingSeqs(s, ai1, room), [1, 2, 3, 4])
})

const JOINED_LATE = room => `update relay.room_members set visible_from_seq = 2 where room_id = '${room}' and identity = '${AI1}'`
test('#3069 看得到的起點之前的訊息：待處理清單不給、水位也不停在它前面，未讀與待處理的數目一致', { skip }, async () => {
  const s = await start()
  const room = await talk(s, 5)
  await s.db.exec(JOINED_LATE(room))
  const row = async () => (await s.rpc('asn_relay_group_list', { p_node: W1, p_owner: false, p_signed_user: null })).pairs[0]
  assert.equal((await row()).unread, 3)
  assert.deepEqual(await pendingSeqs(s, ai1, room), [3, 4, 5])
  assert.deepEqual([(await row()).pending, (await row()).cursor.acked_seq], [3, 2])
  await s.db.exec(`update relay.room_cursors set acked_seq = 0, delivered_seq = 0`)
  assert.equal((await row()).pending, 3, '書籤還沒往後走時數目也不算看不到的')
  assert.deepEqual(state(await s.ack(ai1, room, [3, 4, 5])), { acked: 5, ahead: [], delivered: 5 })
  assert.deepEqual([await pendingSeqs(s, ai1, room), (await row()).pending], [[], 0])
})

test('#3069 起點：夥伴第一次是全部待處理；人的新設備只有配對之後的才待處理；換機器接續舊機器做過的並清掉舊書籤', { skip }, async () => {
  const s = await start()
  const room = await talk(s, 4)
  await s.db.exec(`update relay.room_messages set at = now() - interval '2 days' where seq <= 2; update relay.nodes set created_at = now() - interval '1 day' where id = '${PC}'`)
  await s.post(ai1, room, '回一則')
  await s.db.exec(`update relay.room_messages set from_identity = '${AI1}'`)
  assert.deepEqual((await s.read(as(PC, null, U1), room, { p_since: 0, p_mark: false })).messages.map(m => m.pending), [false, false, true, true, true])
  assert.deepEqual((await s.read(as(PHN, null, U1), room, { p_since: 0, p_mark: false })).messages.map(m => m.pending), [true, true, true, true, true])
  await s.db.exec(`update relay.room_messages set from_identity = '${ME}'`)
  assert.deepEqual(await pendingSeqs(s, ai1, room), [1, 2, 3, 4, 5])
  await s.ack(ai1, room, [1, 3])
  await s.delivered(ai1, room, 4)
  await s.db.exec(`update relay.partners set node = '${W2}' where partner_id = '${P1}'; insert into relay.roster(node, name, seen_at) values ('${W2}', 'p01', now())`)
  assert.deepEqual(await s.read(ai1, room), { error: 'not_member' }, '搬走之後舊機器讀不到')
  assert.deepEqual(await pendingSeqs(s, as(W2, 'p01'), room), [2, 4, 5])
  assert.deepEqual(await all(s.db, `select node, acked_seq::int a, delivered_seq::int d, delivered_at is not null t from relay.room_cursors where identity = '${AI1}'`), [{ node: W2, a: 1, d: 4, t: true }])
})

test('#3069 書籤清除：設備撤銷清掉人的書籤、夥伴的留著給接班接續；夥伴刪除清掉他的全部書籤', { skip }, async () => {
  const s = await start()
  const room = await talk(s, 2)
  await s.read(me, room); await s.read(as(PC, null, U1), room); await s.ack(ai1, room, [1])
  const left = () => all(s.db, 'select identity, node from relay.room_cursors order by identity, node')
  assert.equal((await left()).length, 3)
  await s.rpc('asn_relay_leave', { p_node: PC })
  await s.rpc('asn_relay_leave', { p_node: W1 })
  assert.deepEqual(await left(), [{ identity: AI1, node: W1 }, { identity: ME, node: PHN }])
  await s.db.exec(`update relay.partners set node = '${W2}' where partner_id = '${P1}'; insert into relay.roster(node, name, seen_at) values ('${W2}', 'p01', now())`)
  assert.deepEqual(await pendingSeqs(s, as(W2, 'p01'), room), [2], '舊機器撤銷後才接班，做過的也不重收')
  await s.db.exec(`delete from relay.partners where partner_id = '${P1}'`)
  assert.deepEqual(await left(), [{ identity: ME, node: PHN }])
})

const DENIED = [
  ['同帳號別的夥伴', ai2], ['同帳號別的視窗', as(W1, 'loose')], ['同一台電腦沒說是誰', as(W1)], ['本人的手機但沒有本人簽章', as(PHN)],
  ['拿別人的簽章', as(PHN, null, U2)], ['拿本人的簽章但設備不是本人的', as(QW, null, U1)], ['別的帳號本人', as(Q2, null, U2)], ['別的帳號的夥伴', as(QW, 'q09')],
  ['冒用本人代稱沒簽章', 'alias'], ['名字夾帶分隔字元', as(W1, 'p01~x')],
]
test('#3069 權限：不是兩端的人與夥伴讀不到、寄不進、收下與處理完都動不了，附件也拿不到', { skip }, async () => {
  const s = await start()
  await s.rpc('asn_relay_dm_rooms_set', { p_user: U2, p_on: true })
  const room = await talk(s, 1)
  const alias = await one(s.db, `select public.asn_person_alias('${U1}')`)
  const no = { error: 'not_member' }
  for (const [why, w] of DENIED) {
    const who = w === 'alias' ? as(W1, alias) : w
    assert.deepEqual([await s.read(who, room), await s.post(who, room, 'x'), await s.ack(who, room, [1]), await s.delivered(who, room, 1)], [no, no, no, no], why)
  }
  assert.equal(await one(s.db, 'select count(*)::int from relay.room_messages'), 1)
  assert.equal(await one(s.db, 'select count(*)::int from relay.room_cursors'), 0, '被拒的不可以留下書籤')
  for (const [n, u] of [[PHN, U1], [W1, null], [W2, null], [Q2, U2]]) {
    const l = await s.rpc('asn_relay_group_list', { p_node: n, p_owner: false, p_signed_user: u })
    assert.equal((l.pairs ?? []).length, [PHN, W1].includes(n) ? 1 : 0, n)
  }
  assert.deepEqual((await s.rpc('asn_relay_group_list', { p_node: PHN, p_owner: false, p_signed_user: null })).pairs, [], '沒有本人簽章不列出本人的對話')
})

const GUEST = 'gst5f6'
const LEND = `insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, kind, created_at, last_seen_at)
  values ('${GUEST}', '借放的電腦', 'k9', 'bell-gst', 'member', '${T1}', '${U2}', 'active', '借放', 'linux', 'host', now(), now())`
test('#3069 權限：同一個帳號底下、但不屬於帳號主人的設備，帶誰的簽章都不算本人', { skip }, async () => {
  const s = await start()
  const room = await talk(s, 1)
  await s.db.exec(LEND)
  const no = { error: 'not_member' }
  for (const user of [U1, U2, null]) {
    const who = as(GUEST, null, user)
    assert.deepEqual([await s.read(who, room), await s.post(who, room, 'x'), await s.ack(who, room, [1]), await s.delivered(who, room, 1)], [no, no, no, no], String(user))
    assert.notEqual(await one(s.db, 'select relay.dm_actor($1, null, $2)', [GUEST, user]), ME, String(user))
  }
  assert.equal((await s.rpc('asn_relay_attach_access', { p_node: GUEST, p_id: T1 })).error, 'not_found')
})

test('#3069 寄信的本人簽章旗標：簽章的人不是這台設備的主人就不算，信照寄但不當成本人授權的', { skip }, async () => {
  const s = await start()
  const room = await talk(s, 0)
  const flag = async user => {
    const { seq } = await s.post(as(W1, 'p01', user), room, 'x')
    return (await all(s.db, 'select owner_signed, trust from relay.room_messages where room_id = $1 and seq = $2', [room, seq]))[0]
  }
  assert.deepEqual(await flag(U1), { owner_signed: true, trust: 'owner' })
  for (const user of [U2, null]) assert.deepEqual(await flag(user), { owner_signed: false, trust: 'member' }, String(user))
})

const RAW_ROOM = id => `insert into relay.rooms (id, name, created_by, tenant_id, created_by_user, kind, pair_a, pair_b, member_cap)
  values ('${id}', '兩人對話', '~${ME}', '${T1}', '${U1}', 'pair', '${AI1}', '${ME}', 2)`
test('#3069 對話編號：直接寫進資料庫也只收 dm- 加二十個十六進位字；拿掉這條約束就擋不住', { skip }, async () => {
  const { db } = await open()
  for (const id of ['g000000000001', 'dm-0123456789abcdef012', 'dm-0123456789abcdef01234', 'dm-0123456789ABCDEF0123', 'dm-0123456789abcdef012z', 'adm-0123456789abcdef0123']) {
    await assert.rejects(db.exec(RAW_ROOM(id)), /rooms_pair_id_check/, id)
  }
  await db.exec(`begin; ${RAW_ROOM('dm-0123456789abcdef0123')}; rollback`)
  await db.exec('alter table relay.rooms drop constraint rooms_pair_id_check')
  await db.exec(RAW_ROOM('g000000000001'))
})

test('#3069 權限：被移出的成員、撤銷的設備、封存的對話都讀不到寫不進', { skip }, async () => {
  const no = { error: 'not_member' }
  for (const [why, sql, who] of [
    ['移出', `update relay.room_members set left_at = now() where identity = '${AI1}'`, ai1],
    ['撤銷', `update relay.nodes set status = 'left' where id = '${W1}'`, ai1],
    ['撤銷手機', `update relay.nodes set status = 'left' where id = '${PHN}'`, me],
    ['封存', `update relay.rooms set archived_at = now()`, me],
  ]) {
    const s = await start()
    const room = await talk(s, 1)
    assert.ok((await s.read(who, room)).messages, why)
    await s.db.exec(sql)
    assert.deepEqual([await s.read(who, room), await s.post(who, room, 'x'), await s.ack(who, room, [1]), await s.delivered(who, room, 1)], [no, no, no, no], why)
    assert.equal((await s.rpc('asn_relay_group_list', { p_node: who.p_node, p_owner: false, p_signed_user: who.p_signed_user })).pairs?.length ?? 0, 0, why)
  }
})

test('#3069 附件：只給上傳的那台與兩端身分的設備；兩位夥伴的對話，同帳號其他設備拿不到；升級的群組成員拿不到', { skip }, async () => {
  const s = await start()
  const { room } = await s.openWith(ai1, { p_peer_partner: P2 })
  const g = await s.rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  await s.post(ai1, room, '附件')
  await s.db.query(`insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status, room_id, room_seq) values
    ('${T1}', '${T1}', '${W1}', 'file', 'text/plain', 'a.txt', 1, 'p/a', 'ready', $1, 1), ('${U1}', '${T1}', '${W1}', 'file', 'text/plain', 'b.txt', 1, 'p/b', 'ready', $2, 1)`, [room, g.id])
  const get = async (n, id = T1) => { const r = await s.rpc('asn_relay_attach_access', { p_node: n, p_id: id }); return r.path ?? r.error }
  assert.deepEqual([await get(W1), await get(W2)], ['p/a', 'p/a'])
  for (const n of [PHN, PC, WEB, CLD, Q2, QW]) assert.equal(await get(n), 'not_found', n)
  assert.equal(await get(PHN, U1), 'p/b', '群組附件照舊')
  await s.db.exec(`update relay.room_members set left_at = now() where identity = '${AI2}'`)
  assert.equal(await get(W2), 'not_found')
  await s.db.exec(`update relay.room_members set left_at = null; update relay.partners set node = '${PC}' where partner_id = '${P2}'`)
  assert.deepEqual([await get(W2), await get(PC)], ['not_found', 'p/a'], '夥伴換機器之後跟著人走')
})

test('#3069 重送同一個 client_id：不多一則、回第一次那則；舊信件表寄過的也認得；別台可以相同', { skip }, async () => {
  const s = await start()
  const { room } = await s.openWith(me, { p_peer_partner: P1 })
  const C = 'cccccccc-0000-0000-0000-000000000001', C2 = 'cccccccc-0000-0000-0000-000000000002'
  const a = await s.post(me, room, '一', { p_client_id: C })
  assert.deepEqual(await s.post(me, room, '一', { p_client_id: C }), { room, seq: 1, id: a.id, duplicate: true })
  assert.equal((await s.post(ai1, room, '二', { p_client_id: C })).seq, 2)
  const old = await s.rpc('asn_relay_send_idem', { p_client_id: C2, p_from_node: PHN, p_from_agent: null, p_to_node: W1, p_to_agent: 'p01', p_body: '舊路徑', p_reply_to: null })
  assert.deepEqual(await s.post(me, room, '舊路徑', { p_client_id: C2 }), { id: old.id, duplicate: true })
  assert.equal(await one(s.db, 'select last_seq::int from relay.rooms'), 2)
  await s.db.query(`insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status, room_id, room_seq) values ('${T1}', '${T1}', '${PHN}', 'file', 'text/plain', 'a.txt', 1, 'p/a', 'ready', $1, 1)`, [room])
  const sent = x => s.rpc('asn_relay_pair_sent', { p_node: PHN, p_client_id: C, p_room: null, p_seq: null, p_attachments: [T1, U1], ...x })
  assert.deepEqual(await sent(), { room, seq: 1, id: a.id, missing: [U1] })
  assert.deepEqual(await sent({ p_client_id: null, p_room: room, p_seq: 1, p_attachments: null }), { room, seq: 1, id: a.id, missing: [] })
  assert.equal(await sent({ p_client_id: null, p_room: room, p_seq: 2 }), null, '別台寄的查不到')
})

test('#3069 寄信的檢查和現在一對一相同：內文長度、不在名單的視窗、只報狀態的收件人、一分鐘三十則', { skip }, async () => {
  const s = await start()
  const { room } = await s.openWith(me, { p_peer_partner: P1 })
  assert.deepEqual([await s.post(me, room, ''), await s.post(me, room, 'x'.repeat(20001))], [{ error: 'bad_body' }, { error: 'bad_body' }])
  await s.db.exec(`insert into relay.partner_archives(tenant_id, key, node, name, was_offline) values ('${T1}', '${P1}', '${W1}', 'p01', true), ('${T1}', '${P2}', '${W2}', 'p02', true)`)
  await s.post(ai1, room, '我回來了')
  assert.deepEqual(await all(s.db, 'select key from relay.partner_archives'), [{ key: P2 }], '自己寄信就解除自己的封存')
  await s.db.exec(`update relay.roster set receivable = false where name = 'p01'`)
  assert.deepEqual(await s.post(me, room, 'x'), { error: 'not_receivable' })
  await s.db.exec(`delete from relay.roster where name = 'p01'`)
  assert.deepEqual(await s.post(ai1, room, 'x'), { error: 'unknown_agent' })
  await s.rpc('asn_relay_send', { p_from_node: PHN, p_from_agent: null, p_to_node: W1, p_to_agent: 'p01', p_body: '舊路徑也算', p_reply_to: null })
  for (let i = 0; i < 29; i++) assert.ok((await s.post(me, room, `t${i}`)).seq)
  assert.deepEqual(await s.post(me, room, '太多'), { error: 'rate_limited' })
  assert.equal((await s.post(me, room, '晚點', { p_reply_to_seq: 999 })).error, 'rate_limited')
  await s.db.exec(`update relay.room_messages set at = now() - interval '2 minutes'`)
  await s.post(me, room, '回一則不存在的', { p_reply_to_seq: 999 })
  assert.equal(await one(s.db, 'select reply_to_seq from relay.room_messages order by seq desc limit 1'), null, '查不到就留空，信照寄')
})

test('#3069 已讀與處理完會通知對方支援的畫面；沒有前進就不敲', { skip }, async () => {
  const s = await start()
  const room = await talk(s, 2)
  await s.db.exec(`insert into relay.asn_presence(node, window_name, version, status) values ('${PHN}', '手機畫面', '0.4.0', 'online')`)
  for (const n of [PC, PHN]) await s.rpc('asn_relay_set_node_caps', { p_node: n, p_caps: { dm_sync: 1 } })
  assert.deepEqual([...(await s.ack(ai1, room, [1])).sync_topics].sort(), ['bell-pc', 'bell-phn'])
  assert.deepEqual((await s.ack(ai1, room, [1])).sync_topics, [])
  await s.post(ai1, room, '回')
  assert.deepEqual((await s.read(me, room)).sync_topics, ['bell-pc'], '自己別台的未讀跟著清掉')
  assert.deepEqual((await s.read(me, room)).sync_topics, [])
  assert.deepEqual((await s.ack(me, room, [3])).sync_topics, [], '人的設備處理完只管自己那台')
})

test('#3069 接班：前任沒有這個對話就換身分，編號不動；前任已經有了就接在最後，處理過的與舊編號一起帶過去', { skip }, async () => {
  const s = await start()
  const T = 'p_0000000000000000000a', NEW = `p:${T}`
  await s.db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${T}', '${T1}', '${W2}', '新窗'); insert into relay.roster(node, name, seen_at) values ('${W2}', '新窗', now())`)
  const w = as(W2, '新窗')
  const old = (await s.openWith(me, { p_peer_partner: P1 })).room
  for (const b of ['舊一', '舊二', '舊三']) await s.post(me, old, b)
  await s.ack(ai1, old, [1, 3])
  await s.read(me, old, { p_since: 0, p_mark: true })
  const tmp = (await s.openWith(me, { p_peer_partner: T })).room
  const ids = []
  for (const b of ['新一', '新二', '新三']) ids.push((await s.post(me, tmp, b)).id)
  await s.ack(w, tmp, [2])
  await s.post(w, tmp, '答', { p_reply_to_seq: 2 })
  await s.read(me, tmp, { p_since: 0, p_mark: true })
  const alone = (await s.openWith(w, { p_peer_partner: P2 })).room
  await s.post(ai2, alone, '只跟臨時的講過')
  const self = (await s.openWith(w, { p_peer_partner: P1 })).room
  await s.db.query(`insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status, room_id, room_seq) values ('${T1}', '${T1}', '${PHN}', 'file', 'text/plain', 'a.txt', 1, 'p/a', 'ready', $1, 2)`, [tmp])
  await s.db.exec(`delete from relay.roster where name = 'p01'`)
  assert.deepEqual(await s.rpc('asn_relay_partner_succeed', { p_user: U1, p_caller: PHN, p_predecessor: P1, p_node: W2, p_name: '新窗' }), { ok: true, partner_id: P1 })

  const r = await s.read(w, old, { p_since: 0 })
  assert.equal(r.key, AI1)
  assert.deepEqual(r.messages.map(m => [m.seq, m.body, m.pending]), [[1, '舊一', false], [2, '舊二', true], [3, '舊三', false], [4, '新一', true], [5, '新二', false], [6, '新三', true], [7, '答', false]])
  assert.deepEqual(r.messages.map(m => m.reply_to_seq), [null, null, null, null, null, null, 5])
  assert.deepEqual(r.messages.slice(3, 6).map(m => m.legacy_id), ids)
  assert.deepEqual(await one(s.db, `select jsonb_agg(jsonb_build_array(room_id, seq) order by seq) from relay.dm_legacy_ids where legacy_id = any($1)`, [ids]), [[old, 4], [old, 5], [old, 6]])
  assert.equal(await one(s.db, `select room_seq::int from relay.attachments`), 5)
  assert.equal(await one(s.db, `select read_seq::int from relay.room_members where room_id = $1 and identity = '${ME}'`, [old]), 7)
  assert.equal(await one(s.db, 'select count(*)::int from relay.rooms where id = $1', [tmp]), 0)
  assert.equal((await s.post(w, old, '接著講')).seq, 8)
  assert.deepEqual((await all(s.db, 'select pair_a, pair_b from relay.rooms where id = $1', [alone]))[0], { pair_a: AI1, pair_b: AI2 })
  assert.deepEqual((await s.read(w, alone, { p_since: 0 })).messages.map(m => m.body), ['只跟臨時的講過'])
  assert.equal(await one(s.db, 'select archived_at is not null from relay.rooms where id = $1', [self]), true, '自己跟自己的那個封存')
  assert.equal(await one(s.db, `select count(*)::int from relay.room_cursors where identity = '${NEW}'`), 0)
})

test('#3069 新函式一般角色一支都叫不動，後台角色叫得動', { skip }, async () => {
  const { db } = await open()
  const names = [...readMigration(API).matchAll(/create or replace function ([\w.]+)\(/g)].map(m => m[1])
  assert.ok(names.length >= 30)
  for (const n of names) {
    const [sch, fn] = n.split('.')
    const rows = await all(db, `select p.oid::regprocedure::text f, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, has_function_privilege('service_role', p.oid, 'execute') s, p.prosecdef d, p.prorettype = 'trigger'::regtype t
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1 and p.proname = $2`, [sch, fn])
    assert.equal(rows.length, 1, n)
    assert.deepEqual([rows[0].a, rows[0].u], [false, false], n)
    assert.equal(rows[0].s, !rows[0].t, n)
  }
})

test('#3069 靜態：索引不擋寫入、一支只做一件；沒有刪資料；鎖等太久就放棄；回復檔拿得乾淨', { skip }, async () => {
  for (const f of INDEXES) {
    assert.match(readMigration(f), /^create index concurrently (\w+) on relay\.(room_messages|rooms) [^;]+;\n$/, f)
    const name = /concurrently (\w+)/.exec(readMigration(f))[1]
    assert.equal(downOf(f), `drop index concurrently if exists relay.${name};\n`)
  }
  assert.deepEqual(destructiveParts(readMigration(API)), [])
  for (const sql of [readMigration(API), downOf(API)]) assert.match(sql, /^begin;\n\nset local lock_timeout = '5s';$/m)
  const { db } = await open({ upto: '20261227500750' })
  const left = () => all(db, `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('relay', 'public') and (p.proname ~ '^(asn_relay_)?pair_' or p.proname in ('dm_actor', 'dm_state', 'dm_name', 'dm_who', 'dm_rooms_on_node', 'dm_nodes', 'dm_identity_has_node', 'asn_relay_room_ack', 'asn_relay_room_delivered'))`)
  assert.ok((await left()).length > 20)
  await db.exec(downOf('20261227500700_pair_hooks.sql'))
  await db.exec(downOf(API))
  assert.deepEqual(await left(), [])
  assert.equal(await one(db, `select count(*)::int from pg_trigger where tgname like 'room_cursors_%gone'`), 0)
  await db.exec(runnable(readMigration(API)))
  await db.exec(runnable(readMigration('20261227500700_pair_hooks.sql')))
  assert.ok((await left()).length > 20, '退回之後可以再套')
})

for (const [why, from, to, check] of [
  ['只響對方那端', "'bell_topics', to_jsonb(relay.pair_wake_bells(v_peer))", "'bell_topics', to_jsonb(relay.pair_wake_bells(v_peer) || relay.pair_wake_bells(v_me))",
    async s => (await s.post(me, await talk(s, 0), 'x')).bell_topics.length > 1],
  ['移出的成員進不來', ' and m.left_at is null\n$function$;\n\ncreate or replace function relay.dm_identity_has_node', '\n$function$;\n\ncreate or replace function relay.dm_identity_has_node',
    async s => { const room = await talk(s, 1); await s.db.exec(`update relay.room_members set left_at = now()`); return !!(await s.read(ai1, room)).messages }],
  ['撤銷的設備進不來', "  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then\n    return null;\n  end if;\n", '',
    async s => (await s.db.exec(`update relay.nodes set status = 'left' where id = '${W1}'`), await one(s.db, `select relay.dm_actor('${W1}', 'p01', null)`)) !== null],
  ['沒有本人簽章不算本人', "  if v_id like 'u:%' and v_id is distinct from 'u:' || v_user::text then\n    return null;\n  end if;\n", '',
    async s => !!(await s.read(as(PHN), await talk(s, 1))).messages],
  ['開關關著進不來', ' and relay.dm_rooms_on_node(p_node)\n     and m.identity', '\n     and m.identity',
    async s => { const room = await talk(s, 1); await s.rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: false }); return !!(await s.read(ai1, room)).messages }],
  ['跳號不可以連前面一起算', 'and not (m.seq <@ v_done)\n     and m.from_identity', 'and m.seq > upper(v_done) - 1\n     and m.from_identity',
    async s => { const room = await talk(s, 5); return (await s.ack(ai1, room, [5])).acked_seq === 5 }],
  ['帶了簽章也要核對這台是他的', 'v_user uuid := relay.signed_user(p_node, p_user);', 'v_user uuid := p_user;',
    async s => { const room = await talk(s, 1); await s.db.exec(LEND); return !!(await s.read(as(GUEST, null, U1), room)).messages }],
  ['寄信的簽章旗標要核對這台是他的', 'v_signed boolean := public.asn_user_owns_node(p_signed_user, p_node);', 'v_signed boolean := p_signed_user is not null;',
    async s => { const room = await talk(s, 0); await s.post(as(W1, 'p01', U2), room, 'x'); return one(s.db, 'select owner_signed from relay.room_messages') }],
  ['收下的水位只進不退', 'v_delivered := greatest(c.delivered_seq, case', 'v_delivered := greatest(case',
    async s => { const room = await talk(s, 4); await s.delivered(ai1, room, 3); return (await s.delivered(ai1, room, 1)).delivered_seq < 3 }],
  ['水位不停在看不到的那則前面', "\n     and m.seq > coalesce((select k.visible_from_seq from relay.room_members k where k.room_id = p_room and k.identity = p_identity), 0)", '',
    async s => { const room = await talk(s, 5); await s.db.exec(JOINED_LATE(room)); return (await s.ack(ai1, room, [3, 4, 5])).acked_seq === 0 }],
  ['寄信順手推已讀時不管看不到的那幾則', 'greatest(me.read_seq, me.visible_from_seq)', 'me.read_seq',
    async s => { const room = await talk(s, 2); await s.db.exec(JOINED_LATE(room)); await s.post(ai1, room, '回'); return await one(s.db, `select read_seq::int from relay.room_members where identity = '${AI1}'`) !== 3 }],
  ['附件只給兩端的設備', ' and relay.dm_identity_has_node(m.identity, p_node))\n$function$;', ')\n$function$;',
    async s => { const { room } = await s.openWith(ai1, { p_peer_partner: P2 }); return one(s.db, 'select relay.pair_attach_ok($1, $2)', [PC, room]) }],
  ['同步鈴只敲有回報支援的', "n.id is distinct from p_except and relay.node_cap_fresh(n.id, 'dm_sync')", 'n.id is distinct from p_except',
    async s => (await s.post(me, await talk(s, 0), 'x')).sync_topics.length > 0],
  ['撤銷時夥伴的書籤要留著', "node = new.id and identity not like 'p:%'", 'node = new.id',
    async s => { const room = await talk(s, 1); await s.ack(ai1, room, [1]); await s.rpc('asn_relay_leave', { p_node: W1 }); return await one(s.db, 'select count(*)::int from relay.room_cursors') === 0 }],
  ['別的帳號的夥伴開不起來', ' and p.tenant_id = v_tenant and n.tenant_id = v_tenant', '',
    async s => !!(await s.openWith(me, { p_peer_partner: P9 })).room],
]) {
  test(`#3069 還原驗證：拿掉「${why}」就會壞`, { skip }, async () => {
    const good = await start()
    assert.equal(await check(good), false, '原本是擋住的')
    const bad = await start({ mutate: { [API]: s => {
      assert.equal(s.split(from).length, 2, why)
      const cut = s.replace(from, () => to)
      return cut.replace(/alter table relay\.rooms add constraint rooms_pair_id_check[^;]+;/, '').replace(/create trigger (\w+) after (update of status|delete) on relay\.(\w+)/g, (all, name, ev, table) => `drop trigger ${name} on relay.${table};\n${all}`)
    } } })
    assert.equal(await check(bad), true, '拿掉就擋不住')
  })
}

test('#9409 一對一寄信認得只有在線回報的視窗：名單沒有、在線回報有就寄得出去；兩邊都沒有才回不認得', { skip }, async () => {
  const s = await start()
  const { room } = await s.openWith(me, { p_peer_partner: P1 })
  await s.db.exec(`delete from relay.roster where name = 'p01'`)
  assert.deepEqual(await s.post(ai1, room, '名單沒有也沒在線'), { error: 'unknown_agent' })
  await s.db.exec(`insert into relay.asn_presence(node, window_name, version, status, kind) values ('${W1}', 'p01', '0.4.0', 'online', null)`)
  const sent = await s.post(ai1, room, '剛開的視窗')
  assert.equal(sent.error, undefined, JSON.stringify(sent))
  assert.equal(sent.seq, 1)
  await s.db.exec(`delete from relay.asn_presence where window_name = 'p01'`)
  assert.deepEqual(await s.post(ai1, room, '又離線'), { error: 'unknown_agent' })
})
