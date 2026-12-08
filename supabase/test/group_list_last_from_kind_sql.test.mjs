// #3056 群組清單帶最後一則的類別：20261208220000_group_list_last_from_kind.sql
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止，用真的建群組／帶進／移出函式產生系統訊息。
// 拿掉修正會紅：函式換回上一版 → 沒有 last_from_kind。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261208220000_group_list_last_from_kind.sql'
const PREV = '20261204110000_room_partner_id.sql' // 本張之前最後一次定義群組清單函式的檔
const NAME = 'public.asn_relay_group_list'
const DIR = new URL('../migrations/', import.meta.url)
const rd = (s) => s.replace(/\r+\n/g, '\n')
const read = (f) => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
const body = (sql) => {
  const s = sql.indexOf(`create or replace function ${NAME}(`)
  assert.ok(s >= 0, NAME)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 5) + 11)
}

test('靜態：回復檔逐字等於上一版；本張只多取類別；版本號沒撞；只開給 service_role', () => {
  assert.equal(files.filter((f) => f.startsWith('20261208220000_')).length, 1)
  const defines = files.filter((f) => f < F && read(f).includes(`create or replace function ${NAME}(`))
  assert.equal(defines.at(-1), PREV)
  assert.equal(body(read(`../rollback/${F.replace('.sql', '_down.sql')}`)), body(read(PREV)))
  const undone = body(read(F)).replace("    'last_from_kind', lm.from_kind,\n", '').replace('m.body, m.from_kind from', 'm.body from')
  assert.equal(undone, body(read(PREV)))
  assert.ok(read(F).includes(`revoke all on function ${NAME}(text, boolean, uuid) from public, anon, authenticated;`))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PHN = 'phn7a1', W1 = 'wrk9b2'
const A = `${W1}~乙`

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
  for (const f of files.filter((f) => f <= F)) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '甲');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機');
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', '乙', 'claude', now());`)
  return db
}
const rpc = async (db, fn, args) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map((k) => args[k]))).rows[0].r
}
const who = { p_user: U1, p_node: PHN }
const last = async (db, room) => {
  const r = (await rpc(db, 'asn_relay_group_list', { p_node: PHN, p_owner: false, p_signed_user: U1 })).rooms.find((x) => x.id === room)
  return [r.last_from_kind, r.last_from_name, r.last_body]
}

test('實跑：帶進、移出之後清單的最後一則標 system；一般發言不是 system', { skip }, async () => {
  const db = await boot()
  const g = await rpc(db, 'asn_relay_group_create', { ...who, p_name: '清單測試', p_ai: [] })
  assert.ok(g.id, JSON.stringify(g))
  await rpc(db, 'asn_relay_group_ai_add', { ...who, p_room: g.id, p_keys: [A] })
  assert.deepEqual(await last(db, g.id), ['system', '甲', '甲 把夥伴 乙 帶進了群組。'])
  await rpc(db, 'asn_relay_group_ai_remove', { ...who, p_room: g.id, p_key: A })
  assert.deepEqual(await last(db, g.id), ['system', '甲', '甲 把夥伴 乙 移出了群組。'])
  await db.query(`select relay.room_append($1, $2, 'owner', '大家好', '{}'::text[], 'human', false, null)`, [g.id, `~u:${U1}`])
  assert.deepEqual(await last(db, g.id), ['human', '甲', '大家好'])
})
