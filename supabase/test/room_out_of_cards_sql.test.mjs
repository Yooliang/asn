import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224489100_room_out_of_cards.sql'
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const P1 = 'p_00000000000000000001'
const hash = s => createHash('sha256').update(s).digest('hex')
const SIG = 'public.asn_relay_room_out_of_cards(text, text[])'

async function world(ask) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '甲'), ('${T2}', '${U2}', '乙');
    update relay.tenants set card_ask_default = ${ask}, card_exec_default = 0 where id = '${T1}';
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('wrk1', '甲電腦', 'k1', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('phn2', '乙手機', 'k2', 'bell-p2', 'member', '${T2}', '${U2}', 'active', '手機');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${P1}', '${T1}', 'wrk1', 'p01');
    insert into relay.roster(node, name, status, partner_id, seen_at) values ('wrk1', 'p01', 'idle', '${P1}', now());`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const { id: room } = await rpc('asn_relay_group_create', { p_user: U1, p_node: 'wrk1', p_name: '小組', p_ai: ['wrk1~p01'] })
  await rpc('asn_relay_group_invite_create', { p_user: U1, p_node: 'wrk1', p_kind: 'room', p_room: room, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('c') })
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: 'phn2', p_code_hash: hash('c') })).room_id, room)
  const post = () => rpc('asn_relay_room_post', { p_node: 'phn2', p_agent: null, p_room: room, p_body: '@p01 問題', p_mentions: ['wrk1~p01'], p_owner: false, p_signed_user: U2, p_ask_default: ask, p_exec_default: 0 })
  const refs = async list => (await rpc('asn_relay_room_out_of_cards', { p_room: room, p_members: list })).refs
  const seen = async () => (await rpc('asn_relay_group_members', { p_node: 'phn2', p_agent: null, p_room: room, p_owner: false, p_signed_user: U2 })).members.find(m => m.member_kind === 'ai')
  return { db, room, post, refs, seen }
}

test('#7204 額度用完沒叫醒的 AI，換成發話的人看得到的那個成員鍵', { skip }, async () => {
  const w = await world(1)
  assert.deepEqual((await w.post()).suppressed, [])
  const second = await w.post()
  assert.deepEqual([second.from, second.suppressed], [`~u:${U2}`, ['wrk1~p01']])
  const key = (await w.seen()).key
  assert.match(key, /^x:/)
  assert.deepEqual(await w.refs(second.suppressed), [key])
})

test('#7204 別的群組、不在的成員、空清單、已經離開的：都回空的', { skip }, async () => {
  const w = await world(0)
  assert.deepEqual([await w.refs([]), await w.refs(['wrk1~nobody'])], [[], []])
  assert.deepEqual((await w.db.query(`select public.asn_relay_room_out_of_cards('nope', array['wrk1~p01']) r`)).rows[0].r, { refs: [] })
  await w.db.exec(`update relay.room_members set left_at = now() where member = 'wrk1~p01'`)
  assert.deepEqual(await w.refs(['wrk1~p01']), [])
})

test('#7204 回復檔拿掉、再套兩次也行；只給後台呼叫', { skip }, async () => {
  const { db } = await world(0)
  await db.exec(down)
  assert.equal((await db.query(`select to_regprocedure('${SIG}') r`)).rows[0].r, null)
  await db.exec(readMigration(F))
  await db.exec(readMigration(F))
  for (const [who, ok] of [['anon', false], ['authenticated', false], ['service_role', true]]) {
    assert.equal((await db.query(`select has_function_privilege('${who}', '${SIG}', 'execute') ok`)).rows[0].ok, ok, who)
  }
})
