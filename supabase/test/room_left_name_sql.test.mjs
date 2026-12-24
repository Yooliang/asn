import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222000000_room_left_name.sql'
const PREV = '20261221950000_group_list_left.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const fnOf = sql => {
  const i = sql.indexOf('create or replace function public.asn_relay_group_list(')
  assert.ok(i >= 0)
  return code(sql.slice(i, sql.indexOf('$function$;', sql.indexOf('$function$', i) + 10) + '$function$;'.length))
}

test('#5910 靜態：群組清單以上一版為底，只把已離開群組的名稱改成離開時記下的；回復檔換回同一份', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(files.filter(f => f < F && /create or replace function\s+public\.asn_relay_group_list\s*\(/i.test(readMigration(f))).at(-1), PREV)
  const before = fnOf(readMigration(PREV))
  const a = '        select r.id, r.name, rm.left_at\n'
  assert.equal(before.split(a).length, 2)
  assert.equal(fnOf(mig), before.replace(a, '        select r.id, coalesce(rm.left_name, r.name) as name, rm.left_at\n'))
  assert.equal(fnOf(down), before)
  assert.match(mig, /create trigger room_members_left_name before insert or update of left_at on relay\.room_members/)
  assert.match(down, /drop trigger if exists room_members_left_name on relay\.room_members;/)
  assert.match(down, /alter table relay\.room_members drop column if exists left_name;/)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/)
    assert.match(sql, /grant execute on function public\.asn_relay_group_list\(text, boolean, uuid\) to service_role;/)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const PHN = 'phn7a1', W1 = 'wrk9b2', WEB = 'webu2a'
const hash = s => createHash('sha256').update(s).digest('hex')

async function world(apply = true) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
  if (apply) await db.exec(mig)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '主持人'), ('${T2}', '${U2}', 'LINE 會員');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機');
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', 'p01', 'claude', now());
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via)
      values ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const invite = async (room, c) => {
    await rpc('asn_relay_group_invite_create', { p_user: U1, p_node: PHN, p_kind: 'room', p_room: room, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c), p_invitee: 'line', p_perm: null, p_ai_note: null, p_consent_version: null })
    assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash(c) })).room_id, room)
  }
  const join = async name => {
    const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: name, p_ai: [`${W1}~p01`] })
    await invite(g.id, name)
    return g.id
  }
  const leave = room => rpc('asn_relay_group_leave', { p_user: U2, p_node: WEB, p_room: room })
  const list = (node = WEB, user = U2) => rpc('asn_relay_group_list', { p_node: node, p_owner: false, p_signed_user: user })
  const rename = (room, title) => rpc('asn_relay_group_rename', { p_user: U1, p_node: PHN, p_room: room, p_title: title })
  return { db, rpc, invite, join, leave, list, rename }
}

const names = async w => (await w.list()).left_rooms.map(x => x.name)
const stored = async (w, room) => (await w.db.query(`select left_name from relay.room_members where room_id = $1 and member = '~u:${U2}'`, [room])).rows[0].left_name

const scenarios = {
  '離開後主持人改名：已離開清單照舊是離開時的名字': async w => {
    const a = await w.join('網站改版')
    await w.leave(a)
    await w.rename(a, '2027 官網')
    assert.deepEqual(await names(w), ['網站改版'])
  },
  '重新加入、改名後再離開：記第二次離開時的名字，之後再改名也不變': async w => {
    const a = await w.join('網站改版')
    await w.leave(a)
    await w.invite(a, '再邀一次')
    assert.equal(await stored(w, a), null)
    await w.rename(a, '2027 官網')
    await w.leave(a)
    await w.rename(a, '2028 官網')
    await w.db.query(`update relay.room_members set left_at = left_at + interval '1 hour' where room_id = $1 and member = '~u:${U2}'`, [a])
    assert.deepEqual(await names(w), ['2027 官網'])
  },
  '還在群組裡的人照舊看到新名字': async w => {
    const a = await w.join('網站改版')
    await w.rename(a, '2027 官網')
    const r = await w.list()
    assert.deepEqual([r.rooms.map(x => x.name), r.left_rooms], [['2027 官網'], []])
  },
}

test('#5910 實跑：已離開的群組顯示離開時的名字', { skip }, async () => {
  for (const [name, fn] of Object.entries(scenarios)) await (await openWorld(() => world()))(fn).catch(e => { e.message = `${name}：${e.message}`; throw e })
})

test('#5910 套用前就離開的：補成套用當下的名字，之後改名不再跟著變', { skip }, async () => {
  const w = await world(false)
  const a = await w.join('網站改版')
  await w.leave(a)
  await w.rename(a, '改版二期')
  await w.db.exec(mig)
  await w.rename(a, '2027 官網')
  assert.deepEqual(await names(w), ['改版二期'])
})

test('#5910 還原驗證：只拿掉觸發器時前兩條會紅', { skip }, async () => {
  for (const [i, [name, fn]] of Object.entries(scenarios).entries()) {
    const w = await world()
    await w.db.exec('drop trigger room_members_left_name on relay.room_members')
    assert.equal(await fn(w).then(() => 'green', () => 'red'), i < 2 ? 'red' : 'green', name)
  }
})

test('#5910 回復檔實跑：欄位與觸發器拿掉，清單照常、再離開不出錯', { skip }, async () => {
  const w = await world()
  const a = await w.join('網站改版')
  await w.db.exec(down)
  const cols = await w.db.query("select 1 from information_schema.columns where table_schema = 'relay' and table_name = 'room_members' and column_name = 'left_name'")
  assert.equal(cols.rows.length, 0)
  const trg = await w.db.query("select tgname from pg_trigger where tgrelid = 'relay.room_members'::regclass and not tgisinternal order by tgname")
  assert.deepEqual(trg.rows.map(r => r.tgname), ['room_members_fill_partner'])
  await w.leave(a)
  await w.rename(a, '2027 官網')
  assert.deepEqual(await names(w), ['2027 官網'])
})

test('#5910 還原驗證：沒套本 migration 時前兩條會紅', { skip }, async () => {
  for (const [i, [name, fn]] of Object.entries(scenarios).entries()) {
    const outcome = await (await openWorld(() => world(false)))(fn).then(() => 'green', () => 'red')
    assert.equal(outcome, i < 2 ? 'red' : 'green', name)
  }
})
