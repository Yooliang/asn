import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261223200000_group_member_remove.sql'
const SIG = 'public.asn_relay_group_member_remove(uuid, text, text, uuid)'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()

test('#4403 靜態：新增移出成員的資料庫函式，只給後台呼叫；回復檔把它拿掉', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(files.filter(f => f < F && /asn_relay_group_member_remove/.test(readMigration(f))).length, 0)
  assert.match(mig, /create or replace function public\.asn_relay_group_member_remove\(p_user uuid, p_node text, p_room text, p_ref uuid\)/)
  assert.ok(mig.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function ${SIG} to service_role;`))
  assert.ok(down.includes(`drop function if exists ${SIG};`))
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const PHN = 'phn7a1', W1 = 'wrk9b2', P2 = 'phn2c3', W2 = 'wrk2d4', P3 = 'phn3e5'
const hash = s => createHash('sha256').update(s).digest('hex')

async function world(apply = mig) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
  if (apply) await db.exec(apply)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '主持人'), ('${T2}', '${U2}', '小乙'), ('${T3}', '${U3}', '小丙');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${P2}', '乙手機', 'k3', 'bell-p2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('${W2}', '乙電腦', 'k4', 'bell-w2', 'member', '${T2}', '${U2}', 'active', '工作機'),
      ('${P3}', '丙手機', 'k5', 'bell-p3', 'member', '${T3}', '${U3}', 'active', '手機');
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', 'p01', 'claude', now()), ('${W2}', 'p02', 'claude', now());`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '專案群', p_ai: [`${W1}~p01`] })
  const room = g.id
  for (const [u, node, c] of [[U2, P2, 'inv-2'], [U3, P3, 'inv-3']]) {
    const inv = await rpc('asn_relay_group_invite_create', { p_user: U1, p_node: PHN, p_kind: 'room', p_room: room, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c) })
    assert.ok(inv.id, JSON.stringify(inv))
    assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: u, p_node: node, p_code_hash: hash(c) })).room_id, room)
  }
  await db.query(`insert into relay.room_members (room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')`, [room, `${W2}~p02`])
  const ref = async member => (await db.query('select member_ref from relay.room_members where room_id = $1 and member = $2', [room, member])).rows[0].member_ref
  const active = async () => (await db.query('select member from relay.room_members where room_id = $1 and left_at is null order by member', [room])).rows.map(r => r.member)
  const remove = async (user, node, member) => rpc('asn_relay_group_member_remove', { p_user: user, p_node: node, p_room: room, p_ref: await ref(member) })
  const lastMsg = async () => (await db.query('select body, from_kind from relay.room_messages where room_id = $1 order by seq desc limit 1', [room])).rows[0]
  const bells = async () => (await db.query('select relay.room_bells($1) b', [room])).rows[0].b
  return { db, rpc, room, ref, active, remove, lastMsg, bells }
}

const sorted = list => [...list].sort()

test('#4403 主持人移出真人：他和他名下的 AI 一起離開、群組裡留一句、之後不再敲他的門鈴', { skip }, async () => {
  const w = await world()
  assert.ok((await w.active()).includes(`~u:${U2}`) && (await w.active()).includes(`${W2}~p02`))
  assert.ok((await w.bells()).includes('bell-p2'))
  const r = await w.remove(U1, PHN, `~u:${U2}`)
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.ok(r.bell_topics.includes('bell-p2'), '這一次也敲被移出的人，讓他的畫面更新')
  assert.deepEqual(await w.active(), sorted([`~u:${U1}`, `~u:${U3}`, `${W1}~p01`]))
  assert.deepEqual(await w.lastMsg(), { body: '小乙 已移出群組。', from_kind: 'system' })
  const after = await w.bells()
  assert.ok(!after.includes('bell-p2') && !after.includes('bell-w2'), JSON.stringify(after))
  assert.ok(after.includes('bell-p3') && after.includes('bell-w1'))
  const kept = (await w.db.query('select count(*)::int n from relay.room_members where room_id = $1 and member in ($2, $3)', [w.room, `~u:${U2}`, `${W2}~p02`])).rows[0].n
  assert.equal(kept, 2, '寫 left_at 不刪列')
  assert.equal((await w.rpc('asn_relay_group_leave', { p_user: U2, p_node: P2, p_room: w.room })).error, 'not_member')
})

test('#4403 移出之後：被移出的人讀、寫、拿附件都被拒，其他人照常', { skip }, async () => {
  const w = await world()
  const att = '99999999-9999-9999-9999-999999999999'
  await w.db.exec(`insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status, room_id, room_seq)
    values ('${att}', '${T1}', '${W1}', 'file', 'application/pdf', 'a.pdf', 10, 'p/a.pdf', 'ready', '${w.room}', 1)`)
  const read = (user, node) => w.rpc('asn_relay_group_read', { p_node: node, p_agent: null, p_room: w.room, p_since: 0, p_limit: 50, p_owner: false, p_tail: false, p_mark: false, p_signed_user: user })
  const post = (user, node, body) => w.rpc('asn_relay_room_post', { p_node: node, p_agent: null, p_room: w.room, p_body: body, p_mentions: [], p_owner: false, p_signed_user: user })
  const attach = node => w.rpc('asn_relay_attach_access', { p_node: node, p_id: att })
  assert.ok(Array.isArray((await read(U2, P2)).messages), '移出前讀得到')
  assert.ok((await post(U2, P2, '移出前的話')).seq, '移出前寫得進去')
  assert.equal((await attach(P2)).path, 'p/a.pdf', '移出前拿得到附件')
  assert.equal((await w.remove(U1, PHN, `~u:${U2}`)).ok, true)
  assert.equal((await read(U2, P2)).error, 'not_member')
  const denied = await post(U2, P2, '移出後的話')
  assert.ok(denied.error && !denied.seq, JSON.stringify(denied))
  assert.equal((await attach(P2)).error, 'not_found')
  assert.equal((await attach(W2)).error, 'not_found', '他名下的電腦也拿不到')
  assert.ok(Array.isArray((await read(U3, P3)).messages), '其他人照常讀')
  assert.ok((await post(U3, P3, '我還在')).seq, '其他人照常寫')
  assert.equal((await attach(P3)).path, 'p/a.pdf', '其他人照常拿附件')
})

test('#4403 主持人以外的人不能移出；主持人移出自己要先交接', { skip }, async () => {
  const w = await world()
  const before = await w.active()
  assert.deepEqual(await w.remove(U3, P3, `~u:${U2}`), { error: 'not_host_remove' })
  assert.deepEqual(await w.remove(U2, P2, `~u:${U3}`), { error: 'not_host_remove' })
  assert.deepEqual(await w.remove(U1, PHN, `~u:${U1}`), { error: 'host_must_transfer' })
  assert.deepEqual(await w.active(), before)
  assert.deepEqual(await w.rpc('asn_relay_group_member_remove', { p_user: U1, p_node: P2, p_room: w.room, p_ref: await w.ref(`~u:${U2}`) }), { error: 'forbidden' }, '設備不是本人的')
})

test('#4403 只移出真人：AI、找不到的代號、已離開的人都不動', { skip }, async () => {
  const w = await world()
  const before = await w.active()
  assert.deepEqual(await w.remove(U1, PHN, `${W2}~p02`), { error: 'bad_request' })
  assert.deepEqual(await w.rpc('asn_relay_group_member_remove', { p_user: U1, p_node: PHN, p_room: w.room, p_ref: '44444444-4444-4444-4444-444444444444' }), { error: 'not_found' })
  assert.deepEqual(await w.active(), before)
  assert.equal((await w.rpc('asn_relay_group_leave', { p_user: U3, p_node: P3, p_room: w.room })).ok, true, '退出群組照常')
  assert.deepEqual(await w.remove(U1, PHN, `~u:${U3}`), { error: 'not_found' })
})

test('#4403 還原驗證：拿掉主持人檢查，別人就能移出（守門會紅）', { skip }, async () => {
  const loose = mig.replace("  if relay.room_host(p_room) is distinct from p_user then return jsonb_build_object('error', 'not_host_remove'); end if;\n", '')
  assert.notEqual(loose, mig)
  const w = await world(loose)
  assert.equal((await w.remove(U3, P3, `~u:${U2}`)).ok, true)
})
