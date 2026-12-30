import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261225080000_invite_already_in.sql'
const NAME = 'asn_relay_group_invite_preview'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles().filter(f => f < F)
const fnOf = sql => {
  const i = sql.indexOf(`create or replace function public.${NAME}(`)
  assert.ok(i >= 0, NAME)
  return sql.slice(i, sql.indexOf('$function$;', i) + '$function$;'.length)
}
const ADDED = `  if i.kind = 'room' and i.created_by_user <> p_user and relay.room_human_member(i.room_id, p_user) is not null then
    return jsonb_build_object('joined', true, 'room_id', i.room_id, 'kind', i.kind, 'room_name', (select r.name from relay.rooms r where r.id = i.room_id));
  end if;
`

test('看邀請以前一版為底，只多「已經在群組裡」那一段；回復檔換回前一版', () => {
  const prev = files.filter(f => readMigration(f).includes(`function public.${NAME}(`)).at(-1)
  const before = fnOf(readMigration(prev))
  assert.equal(fnOf(mig).split(ADDED).length, 2)
  assert.equal(fnOf(mig).replace(ADDED, ''), before)
  assert.equal(fnOf(down), before)
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const HOST = '11111111-1111-1111-1111-111111111111', GUEST = '22222222-2222-2222-2222-222222222222', OTHER = '33333333-3333-3333-3333-333333333333'
const NODE = { [HOST]: 'phn7a1', [GUEST]: 'webu2a', [OTHER]: 'thr5d6' }
const hash = s => createHash('sha256').update(s).digest('hex')

async function world(sqls) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files) await db.exec(runnable(readMigration(f)))
  for (const sql of sqls) await db.exec(runnable(sql))
  for (const [i, u] of [HOST, GUEST, OTHER].entries()) {
    const t = `aaaaaaaa-0000-0000-0000-00000000000${i + 1}`
    await db.exec(`
      insert into auth.users(id, email) values ('${u}', 'u${i}@x.y');
      insert into relay.tenants(id, owner_user, owner_name) values ('${t}', '${u}', '第${i}位');
      insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values ('${NODE[u]}', '手機', 'k${i}', 'bell-${i}', 'member', '${t}', '${u}', 'active', '手機');`)
  }
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const room = (await rpc('asn_relay_group_create', { p_user: HOST, p_node: NODE[HOST], p_name: '案子', p_ai: [] })).id
  const w = {
    db, room, rpc,
    invite: c => rpc('asn_relay_group_invite_create', {
      p_user: HOST, p_node: NODE[HOST], p_kind: 'room', p_room: room, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
      p_invitee: 'line', p_perm: null, p_ai_note: null, p_consent_version: null, p_ask_cards: null, p_exec_cards: null,
    }),
    look: (u, c) => rpc(NAME, { p_user: u, p_node: NODE[u], p_code_hash: hash(c) }),
    join: (u, c) => rpc('asn_relay_group_invite_accept', { p_user: u, p_node: NODE[u], p_code_hash: hash(c) }),
  }
  await w.invite('c1')
  assert.equal((await w.join(GUEST, 'c1')).room_id, room)
  await w.invite('c2')
  return w
}

test('已經在群組裡的人點另一條邀請：直接給群組，邀請沒用掉，別人照樣能用', { skip }, async () => {
  const w = await world([mig])
  assert.deepEqual(await w.look(GUEST, 'c2'), { joined: true, room_id: w.room, kind: 'room', room_name: '案子' })
  assert.equal((await w.look(OTHER, 'c2')).room_name, '案子')
  assert.equal((await w.look(OTHER, 'c2')).room_id, undefined)
  assert.equal((await w.join(OTHER, 'c2')).room_id, w.room)
  assert.equal((await w.look(GUEST, 'c2')).room_id, w.room, '別人用掉之後，已經在群組裡的人照樣進得去')
})

test('不在群組裡、退出、群組封存、邀請人自己看：都跟原本一樣', { skip }, async () => {
  const w = await world([mig])
  assert.equal((await w.look(HOST, 'c2')).joined, undefined)
  assert.deepEqual(await w.look(OTHER, 'c1'), { error: 'invite_used' })
  await w.rpc('asn_relay_group_leave', { p_user: GUEST, p_node: NODE[GUEST], p_room: w.room })
  assert.equal((await w.look(GUEST, 'c2')).joined, undefined)
  await w.join(GUEST, 'c2')
  await w.invite('c3')
  await w.db.query('update relay.rooms set archived_at = now() where id = $1', [w.room])
  assert.equal((await w.look(GUEST, 'c3')).room_id, undefined)
})

test('退回後：已經在群組裡的人點另一條邀請，又只看得到邀請內容', { skip }, async () => {
  const w = await world([mig, down])
  assert.equal((await w.look(GUEST, 'c2')).joined, undefined)
  assert.equal((await w.join(GUEST, 'c2')).error, 'already_member')
})
