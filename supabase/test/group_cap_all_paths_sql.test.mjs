// #3077 群組人數上限：其他加入路徑（20261208235500_group_cap_all_paths.sql）。
// 1. 沒有入口的舊函式（建群組、加成員、設自動加入開頭）收掉；回復檔建回來的定義與授權和套用前一模一樣。
// 2. 名稱開頭自動加入：滿了就略過、不回錯。3. 接受邀請：先鎖群組列再數人數。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止。拿掉修正會紅。
// 併發只能靜態守（pglite 只有一條連線）。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261208235500_group_cap_all_paths.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const AUTO = 'asn_relay_room_auto_apply', ACCEPT = 'asn_relay_group_invite_accept'
const DROPPED = ['room_create', 'room_add', 'room_set_prefixes'].flatMap(n => [`asn_relay_${n}`, `irori_relay_${n}`]).sort()

const fnOf = (sql, name) => {
  const i = sql.toLowerCase().indexOf(`create or replace function public.${name}(`)
  assert.ok(i >= 0, name)
  const open = sql.indexOf('$function$', i)
  return sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const lastDefiner = name => files.filter(f => f < F && new RegExp(`create or replace function\\s+public\\.${name}\\s*\\(`, 'i').test(readMigration(f))).at(-1)

test('靜態：兩支的底稿是最後一個覆寫它的 migration，回復檔逐字相同；不改表、不動資料', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 15))).length, 1, '版本號沒撞')
  for (const [name, prev] of [[AUTO, '20261129100000_auto_apply_skip_leave.sql'], [ACCEPT, '20261023170200_groups_p1a_actions.sql']]) {
    assert.equal(lastDefiner(name), prev)
    assert.equal(fnOf(down, name), fnOf(readMigration(prev), name))
  }
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(code(sql), /truncate|alter table|create table|drop table|delete from/i)
  }
  assert.doesNotMatch(code(mig), /\bgrant\b|\brevoke\b|room_remove|room_pin_set/i)
})

test('#3077 靜態：先鎖群組列、再數人數、最後寫入；自動加入照群組代號順序上鎖', () => {
  for (const [name, write] of [[AUTO, 'insert into relay.room_members'], [ACCEPT, 'relay.group_add_human(i.room_id']]) {
    const c = code(fnOf(mig, name))
    const lock = c.search(/from relay\.rooms[^;]*for update;/), count = c.indexOf('relay.group_counts('), add = c.indexOf(write)
    assert.ok(lock > 0 && lock < count && count < add, `${name}：鎖 → 數 → 寫`)
  }
  assert.match(code(fnOf(mig, AUTO)), /order by e\.v->>'room', e\.n loop/)
  const a = code(fnOf(mig, ACCEPT))
  assert.ok(a.indexOf('person_invites where code_hash = p_code_hash for update') < a.search(/from relay\.rooms[^;]*for update;/), '邀請列 → 群組列')
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const PHN = 'phn7a1', W1 = 'wrk9b2', Q2 = 'oth3c4'
const win = i => 'p' + String(i).padStart(2, '0')
// 手動帶進群組用的成員鍵：固定字串（和 group_ai_add_all_or_none 同一套名單視窗 p01 起）
const KEYS = `
  wrk9b2~p01 wrk9b2~p02 wrk9b2~p03 wrk9b2~p04 wrk9b2~p05 wrk9b2~p06 wrk9b2~p07
  wrk9b2~p08 wrk9b2~p09 wrk9b2~p10 wrk9b2~p11 wrk9b2~p12 wrk9b2~p13 wrk9b2~p14
  wrk9b2~p15 wrk9b2~p16 wrk9b2~p17 wrk9b2~p18 wrk9b2~p19 wrk9b2~p20 wrk9b2~p21
  wrk9b2~p22 wrk9b2~p23 wrk9b2~p24 wrk9b2~p25 wrk9b2~p26 wrk9b2~p27 wrk9b2~p28
  wrk9b2~p29`.trim().split(/\s+/)

async function boot({ apply = true } = {}) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
  if (apply) await db.exec(mig)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '朋友');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${Q2}', '朋友的手機', 'k3', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '手機');
    insert into relay.roster(node, name, engine, seen_at) select '${W1}', 'p' || lpad(i::text, 2, '0'), 'claude', now() from generate_series(1, 40) i;`)
  return db
}
const rpc = async (db, fn, args) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}
// 建一個帶自動加入開頭「p」的群組：本人＋n-1 位手動帶進來的夥伴（p01 起）
async function roomOf(db, n, id) {
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '快滿的群組', ...(id && { p_id: id }) })
  assert.ok(g.id, JSON.stringify(g))
  const keys = KEYS.slice(0, n - 1)
  for (let i = 0; i < keys.length; i += 10) assert.ok((await rpc(db, 'asn_relay_group_ai_add', { p_user: U1, p_node: PHN, p_room: g.id, p_keys: keys.slice(i, i + 10) })).added > 0)
  await db.query(`update relay.rooms set auto_prefixes = array['p'] where id = $1`, [g.id])
  return g.id
}
const apply = (db, joins) => rpc(db, AUTO, { p_node: W1, p_joins: JSON.stringify(joins) })
const join = (room, ...is) => is.map(i => ({ room, name: win(i) }))
const members = async (db, room) => (await db.query(`select member, joined_via from relay.room_members where room_id = $1 and left_at is null order by member`, [room])).rows

test('#3077 實跑：自動加入只加到上限，滿了略過不回錯；其他群組照加', { skip }, async () => {
  const db = await boot()
  const room = await roomOf(db, 28), other = await roomOf(db, 2)
  const res = await apply(db, [...join(room, 30, 31, 32, 33), ...join(other, 30)])
  assert.deepEqual(res, { added: 3, left: 0 })
  assert.equal((await members(db, room)).length, 30)
  assert.deepEqual((await members(db, room)).filter(m => m.joined_via === 'auto').map(m => m.member), [`${W1}~p30`, `${W1}~p31`], '同一群照名單順序')
  assert.equal((await members(db, other)).length, 3)
})

test('#3077 實跑：滿員時已經在群裡的自動成員不會被標離開；視窗不見的照常離開，空出的名額下一輪補上；離開過的回來也要有名額', { skip }, async () => {
  const db = await boot()
  const room = await roomOf(db, 28)
  await apply(db, join(room, 30, 31))
  assert.deepEqual(await apply(db, join(room, 30, 31, 32)), { added: 0, left: 0 })
  // p31 不見了：這一輪滿著（先加入、後離開），下一輪才補得進 p32
  assert.deepEqual(await apply(db, join(room, 30, 32)), { added: 0, left: 1 })
  assert.deepEqual(await apply(db, join(room, 30, 32)), { added: 1, left: 0 })
  assert.deepEqual(await apply(db, join(room, 30, 31, 32)), { added: 0, left: 0 }, 'p31 回來時已經滿了')
  assert.equal((await members(db, room)).length, 30)
})

const invite = async (db, room) => {
  const code = createHash('sha256').update(room).digest('hex')
  assert.ok((await rpc(db, 'asn_relay_group_invite_create', { p_user: U1, p_node: PHN, p_kind: 'room', p_room: room, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: code })).id)
  return () => rpc(db, ACCEPT, { p_user: U2, p_node: Q2, p_code_hash: code })
}

test('#3077 實跑：接受邀請的錯誤碼不變（滿員、封存），有名額照常加入', { skip }, async () => {
  const db = await boot()
  const full = await roomOf(db, 30), open = await roomOf(db, 29), gone = await roomOf(db, 2)
  assert.deepEqual(await (await invite(db, full))(), { error: 'member_limit' })
  assert.equal((await (await invite(db, open))()).room_id, open)
  assert.equal((await members(db, open)).length, 30)
  const accept = await invite(db, gone)
  await db.query('update relay.rooms set archived_at = now() where id = $1', [gone])
  assert.deepEqual(await accept(), { error: 'invalid_invite' })
})

const catalog = async db => (await db.query(`select p.oid::regprocedure::text sig, p.proname name, pg_get_functiondef(p.oid) def,
    p.proacl::text acl, pg_get_userbyid(p.proowner) owner, obj_description(p.oid, 'pg_proc') note
  from pg_proc p where p.pronamespace in ('public'::regnamespace, 'relay'::regnamespace) and p.prokind = 'f' order by 1`)).rows

test('#3077 實跑：只拿掉那六支；回復檔建回來的定義、授權、擁有者與套用前一模一樣；再套一次也行', { skip }, async () => {
  const db = await boot({ apply: false })
  const before = await catalog(db)
  assert.deepEqual(before.filter(f => DROPPED.includes(f.name)).map(f => f.name).sort(), DROPPED)
  await db.exec(mig)
  const after = await catalog(db)
  assert.deepEqual(before.filter(f => !after.some(g => g.sig === f.sig)).map(f => f.name).sort(), DROPPED)
  assert.deepEqual(after.filter(g => before.find(f => f.sig === g.sig)?.def !== g.def).map(g => g.name).sort(), [ACCEPT, AUTO].sort())
  for (const g of after) assert.equal(g.acl, before.find(f => f.sig === g.sig).acl, g.sig)
  await db.exec(down)
  assert.deepEqual(await catalog(db), before)
  await db.exec(mig)
  assert.deepEqual(await catalog(db), after)
})
