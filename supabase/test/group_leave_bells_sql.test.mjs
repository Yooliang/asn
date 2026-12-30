import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224485000_group_leave_bells.sql'
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const hash = s => createHash('sha256').update(s).digest('hex')
const SIG = 'public.asn_relay_group_leave(uuid, text, text)'

async function world() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '主持人'), ('${T2}', '${U2}', '小乙');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('phn1', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('phn2', '乙手機', 'k3', 'bell-p2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('wrk2', '乙電腦', 'k4', 'bell-w2', 'member', '${T2}', '${U2}', 'active', '工作機');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const { id: room } = await rpc('asn_relay_group_create', { p_user: U1, p_node: 'phn1', p_name: '專案群', p_ai: [] })
  await rpc('asn_relay_group_invite_create', { p_user: U1, p_node: 'phn1', p_kind: 'room', p_room: room, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('c') })
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: 'phn2', p_code_hash: hash('c') })).room_id, room)
  return { db, leave: (user, node) => rpc('asn_relay_group_leave', { p_user: user, p_node: node, p_room: room }) }
}

test('#7185 有人退出群組：留下的人和他自己的其他設備都要敲門鈴，馬上看得到', { skip }, async () => {
  const w = await world()
  const r = await w.leave(U2, 'phn2')
  assert.equal(r.ok, true)
  assert.deepEqual([...(r.bell_topics ?? [])].sort(), ['bell-p1', 'bell-p2', 'bell-w2'])
  const said = (await w.db.query('select body from relay.room_messages order by seq desc limit 1')).rows[0].body
  assert.equal(said, '小乙 離開了群組。')
  assert.equal((await w.leave(U1, 'phn1')).ok, true, '最後一位離開照舊封存')
  assert.deepEqual(await w.leave(U1, 'phn1'), { error: 'not_member' })
})

test('#7185 回復檔換回原本那一版，再套一次也行；只給後台呼叫', { skip }, async () => {
  const { db } = await world()
  const body = async () => (await db.query(`select prosrc s from pg_proc where oid = '${SIG}'::regprocedure`)).rows[0].s
  const now = await body()
  await db.exec(down)
  assert.doesNotMatch(await body(), /bell_topics/)
  await db.exec(readMigration(F))
  assert.equal(await body(), now)
  for (const [who, ok] of [['anon', false], ['authenticated', false], ['service_role', true]]) {
    assert.equal((await db.query(`select has_function_privilege('${who}', '${SIG}', 'execute') ok`)).rows[0].ok, ok, who)
  }
})
