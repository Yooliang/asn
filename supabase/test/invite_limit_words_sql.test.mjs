import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261225090000_invite_limit_words.sql'
const CREATE = 'asn_relay_group_invite_create', ACCEPT = 'asn_relay_group_invite_accept'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles().filter(f => f < F)
const fnOf = (sql, name) => {
  const i = sql.indexOf(`create or replace function public.${name}(`)
  assert.ok(i >= 0, name)
  return sql.slice(i, sql.indexOf('$function$;', i) + '$function$;'.length)
}
const ADDED = [
  '  v_c record;\n',
  `    select * into v_c from relay.group_counts(p_room);
    if v_c.total >= v_c.cap or v_c.humans >= 10 then return jsonb_build_object('error', 'member_limit'); end if;
`,
  `  if relay.group_limit_hit(p_user, true) then return jsonb_build_object('error', 'room_limit'); end if;
`,
]

test('兩支函式以前一版為底，只多先檢查與換代碼；回復檔換回前一版', () => {
  for (const name of [CREATE, ACCEPT]) {
    const before = fnOf(readMigration(files.filter(f => readMigration(f).includes(`function public.${name}(`)).at(-1)), name)
    let now = fnOf(mig, name)
    if (name === CREATE) for (const a of ADDED) { assert.equal(now.split(a).length, 2, a); now = now.replace(a, '') }
    assert.equal(now.replace("'inviter_room_limit'", "'room_limit'").replace("'invite_too_many'", "'rate_limited'"), before)
    assert.equal(fnOf(down, name), before)
  }
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const HOST = '11111111-1111-1111-1111-111111111111', GUEST = '22222222-2222-2222-2222-222222222222'
const NODE = { [HOST]: 'phn7a1', [GUEST]: 'webu2a' }
const hash = s => createHash('sha256').update(s).digest('hex')

async function world(sqls) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files) await db.exec(runnable(readMigration(f)))
  for (const sql of sqls) await db.exec(runnable(sql))
  for (const [i, u] of [HOST, GUEST].entries()) {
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
  const make = n => rpc('asn_relay_group_create', { p_user: HOST, p_node: NODE[HOST], p_name: n, p_ai: [] })
  return {
    db, make,
    fill: async () => { let r; for (let i = 0; i < 25 && !r?.error; i++) r = await make(`群${i}`); return r },
    leaveOne: async () => rpc('asn_relay_group_leave', { p_user: HOST, p_node: NODE[HOST], p_room: (await db.query('select id from relay.rooms where archived_at is null limit 1')).rows[0].id }),
    invite: (c, room = null) => rpc(CREATE, {
      p_user: HOST, p_node: NODE[HOST], p_kind: room ? 'room' : 'conversation', p_room: room, p_src_node: room ? null : NODE[HOST], p_src_agent: null, p_seed: null, p_code_hash: hash(c),
      p_invitee: 'line', p_perm: null, p_ai_note: null, p_consent_version: null, p_ask_cards: null, p_exec_cards: null,
    }),
    join: c => rpc(ACCEPT, { p_user: GUEST, p_node: NODE[GUEST], p_code_hash: hash(c) }),
  }
}

test('主人的群組滿了：發邀請當下就說；先前發出去的，客人看到的是邀請人滿了，空出一個再點就進得去', { skip }, async () => {
  const w = await world([mig])
  assert.ok((await w.invite('先發的')).id)
  assert.equal((await w.fill()).error, 'room_limit')
  assert.deepEqual(await w.invite('滿了才發'), { error: 'room_limit' })
  assert.deepEqual(await w.join('先發的'), { error: 'inviter_room_limit' })
  await w.leaveOne()
  assert.ok((await w.join('先發的')).room_id)
})

test('群組人數滿了：發邀請當下就說，不等客人點了才擋；沒滿照發', { skip }, async () => {
  const w = await world([mig])
  const { id } = await w.make('案子')
  assert.ok((await w.invite('有位子', id)).id)
  await w.db.query('update relay.rooms set member_cap = 1 where id = $1', [id])
  assert.deepEqual(await w.invite('沒位子', id), { error: 'member_limit' })
})

test('一小時發滿 10 條：說的是邀請發太多，不是籠統的太頻繁', { skip }, async () => {
  const w = await world([mig])
  const { id } = await w.make('案子')
  for (let i = 0; i < 10; i++) assert.ok((await w.invite(`第${i}條`, id)).id)
  assert.deepEqual(await w.invite('第十一條', id), { error: 'invite_too_many' })
})

test('退回後：又跟以前一樣，客人看到的是自己滿了', { skip }, async () => {
  const w = await world([mig, down])
  await w.invite('先發的')
  await w.fill()
  assert.ok((await w.invite('滿了照樣發')).id)
  assert.deepEqual(await w.join('先發的'), { error: 'room_limit' })
})
