// #3073 帶夥伴進群組：超過人數上限時整批都不寫入（20261208234500_group_ai_add_all_or_none.sql）。
// 舊本體邊加邊數，加到上限才回 member_limit：函式正常返回不回滾，前幾位已經加入、寫了系統訊息，呼叫端卻收到失敗、沒拿到 bell_topics。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止；上限用資料表預設的 30，成員用真的建群組／帶進來動作塞進去。
// 拿掉修正會紅：函式換回舊本體 → 「整批不寫入」紅。同時兩次加人只能靜態守（pglite 只有一條連線）。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261208234500_group_ai_add_all_or_none.sql'
const PREV = '20261023170200_groups_p1a_actions.sql' // 本張之前唯一定義這支函式的檔
const FN = 'asn_relay_group_ai_add'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const body = sql => {
  const s = sql.toLowerCase().indexOf(`create or replace function public.${FN}(`)
  assert.ok(s >= 0)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')

test('靜態：回復檔逐字＝套用前的定義；底稿是最後一個覆寫它的 migration；先鎖群組列再數人數', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 15))).length, 1, '版本號沒撞')
  const defines = files.filter(f => f < F && new RegExp(`function\\s+public\\.${FN}\\s*\\(`, 'i').test(read(f)))
  assert.equal(defines.at(-1), PREV)
  assert.equal(body(down), body(read(PREV)))
  const c = code(body(mig))
  const lock = c.indexOf('for update;'), count = c.indexOf('relay.group_counts(p_room)'), write = c.indexOf('relay.group_add_ai(')
  assert.ok(lock > 0 && lock < count && count < write, '鎖 → 數 → 寫')
  assert.equal(c.match(/member_limit/g).length, 1, '寫入迴圈裡不再中途回失敗')
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(code(sql), /\bgrant\b|\brevoke\b|drop |truncate|alter table|create table|delete from/i)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PHN = 'phn7a1', W1 = 'wrk9b2'
// 成員鍵（節點~視窗名）：固定字串；名單裡的視窗是 p01～p34
const KEYS = `
  wrk9b2~p01 wrk9b2~p02 wrk9b2~p03 wrk9b2~p04 wrk9b2~p05 wrk9b2~p06 wrk9b2~p07
  wrk9b2~p08 wrk9b2~p09 wrk9b2~p10 wrk9b2~p11 wrk9b2~p12 wrk9b2~p13 wrk9b2~p14
  wrk9b2~p15 wrk9b2~p16 wrk9b2~p17 wrk9b2~p18 wrk9b2~p19 wrk9b2~p20 wrk9b2~p21
  wrk9b2~p22 wrk9b2~p23 wrk9b2~p24 wrk9b2~p25 wrk9b2~p26 wrk9b2~p27 wrk9b2~p28
  wrk9b2~p29 wrk9b2~p30 wrk9b2~p31 wrk9b2~p32 wrk9b2~p33 wrk9b2~p34`.trim().split(/\s+/)

async function boot() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`)
  for (const f of files.filter(f => f <= F)) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '擁有者的手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機');
    insert into relay.roster(node, name, engine, seen_at) select '${W1}', 'p' || lpad(i::text, 2, '0'), 'claude', now() from generate_series(1, 34) i;`)
  return db
}
const rpc = async (db, fn, args) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}
const add = (db, room, keys) => rpc(db, FN, { p_user: U1, p_node: PHN, p_room: room, p_keys: keys })
// 建一個目前 n 個成員的群組（本人＋前 n-1 位夥伴）
async function roomOf(db, n) {
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '快滿的群組', p_ai: KEYS.slice(0, Math.min(n - 1, 20)) })
  assert.ok(g.id, JSON.stringify(g))
  for (let i = 20; i < n - 1; i += 10) assert.ok((await add(db, g.id, KEYS.slice(i, Math.min(i + 10, n - 1)))).added > 0)
  return g.id
}
const state = async (db, room) => (await db.query(`select
  (select count(*)::int from relay.room_members where room_id = $1 and left_at is null) members,
  (select count(*)::int from relay.room_messages where room_id = $1) messages,
  (select last_seq::int from relay.rooms where id = $1) seq,
  (select member_cap from relay.rooms where id = $1) cap`, [room])).rows[0]

test('#3073 實跑：只剩 2 個名額帶 3 位 → member_limit，一位都不寫入、沒有系統訊息', { skip }, async () => {
  const db = await boot()
  const room = await roomOf(db, 28)
  const before = await state(db, room)
  assert.deepEqual([before.members, before.cap], [28, 30])
  assert.deepEqual(await add(db, room, KEYS.slice(27, 30)), { error: 'member_limit' })
  assert.deepEqual(await state(db, room), before)
})

test('#3073 實跑：剛好放得下就全部加入並回門鈴；重複的鍵、已經在群裡的不占名額；滿了只帶已在的人不算失敗', { skip }, async () => {
  const db = await boot()
  const room = await roomOf(db, 28)
  const res = await add(db, room, [KEYS[0], KEYS[27], KEYS[27], KEYS[1], KEYS[28]])
  assert.equal(res.added, 2, JSON.stringify(res))
  assert.deepEqual([...res.bell_topics].sort(), ['bell-p1', 'bell-w1'])
  assert.equal((await state(db, room)).members, 30)
  const again = await add(db, room, [KEYS[0], KEYS[28]])
  assert.equal(again.added, 0, JSON.stringify(again))
  const full = await state(db, room)
  assert.deepEqual(await add(db, room, [KEYS[0], KEYS[29]]), { error: 'member_limit' })
  assert.deepEqual(await state(db, room), full)
})

test('#3073 實跑：離開過的夥伴帶回來要占名額', { skip }, async () => {
  const db = await boot()
  const room = await roomOf(db, 30)
  assert.equal((await rpc(db, 'asn_relay_group_ai_remove', { p_user: U1, p_node: PHN, p_room: room, p_key: KEYS[0] })).ok, true)
  const before = await state(db, room)
  assert.equal(before.members, 29)
  assert.deepEqual(await add(db, room, [KEYS[0], KEYS[30]]), { error: 'member_limit' })
  assert.deepEqual(await state(db, room), before)
  assert.equal((await add(db, room, [KEYS[0]])).added, 1)
})

test('#3073 實跑：回復檔套得回去（回到舊行為），再套一次本張又是整批不寫', { skip }, async () => {
  const db = await boot()
  const room = await roomOf(db, 29)
  await db.exec(down)
  assert.deepEqual(await add(db, room, KEYS.slice(28, 30)), { error: 'member_limit' })
  assert.equal((await state(db, room)).members, 30, '舊本體：回失敗卻已經加了一位')
  await db.exec(mig)
  assert.equal((await add(db, room, [KEYS[28]])).added, 0)
})
