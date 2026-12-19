import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261220180000_group_list_members_quota.sql'
const PREV = '20261208220000_group_list_last_from_kind.sql'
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

test('靜態：清單函式只多包一層額度；回復檔逐字等於上一版並拿掉輔助函式；版本號沒撞；只開給 service_role', () => {
  assert.equal(files.filter((f) => f.startsWith('20261220180000_')).length, 1)
  const defines = files.filter((f) => f < F && read(f).includes(`create or replace function ${NAME}(`))
  assert.equal(defines.at(-1), PREV)
  const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
  assert.equal(body(down), body(read(PREV)))
  assert.match(down, /drop function if exists relay\.rooms_members_with_quota\(text, jsonb\);/)
  assert.equal(body(read(F)).replace('relay.rooms_members_with_quota(p_node, v_out)', 'v_out'), body(read(PREV)))
  assert.ok(read(F).includes(`revoke all on function ${NAME}(text, boolean, uuid) from public, anon, authenticated;`))
  assert.ok(read(F).includes('revoke all on function relay.rooms_members_with_quota(text, jsonb) from public, anon, authenticated;'))
  assert.doesNotMatch(read(F), /grant execute[^;]*to (anon|authenticated|public)/)
  assert.doesNotMatch(read(F), /alter table|create table|insert into|update relay|delete from/i)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PHN = 'phn7a1', W1 = 'wrk9b2'
const P_OUT = 'p_' + 'a'.repeat(20), P_OK = 'p_' + 'b'.repeat(20)
const HOUR = 3600_000
const iso = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d+Z$/, 'Z')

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
  const now = Date.now()
  const win = JSON.stringify([{ name: 'weekly', left_pct: 0, read_at: iso(now - 60_000), read_node: W1, resets_at: iso(now + 5 * HOUR) }])
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '甲');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機');
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', '乙', 'claude', now()), ('${W1}', '丙', 'claude', now());
    insert into relay.partners(partner_id, node, current_name, current_session, engine) values
      ('${P_OUT}', '${W1}', '乙', 'sess0000out1', 'claude'), ('${P_OK}', '${W1}', '丙', 'sess0000ok01', 'claude');
    insert into relay.partner_sessions(partner_id, session_id, usage_custom_config) values ('${P_OK}', 'sess0000ok01', true);
    insert into relay.asn_accounts values ('${W1}', '[{"vendor":"claude","email":"out@x.tw","current":true}]'::jsonb, now());
    insert into relay.asn_user_accounts(user_id, vendor, account, windows) values ('${U1}', 'claude', 'out@x.tw', '${win}'::jsonb);`)
  return db
}
const rpc = async (db, fn, args) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map((k) => args[k]))).rows[0].r
}
const who = { p_user: U1, p_node: PHN }
const list = async (db) => (await rpc(db, 'asn_relay_group_list', { p_node: PHN, p_owner: false, p_signed_user: U1 })).rooms

test('實跑（畫面那條路）：群組清單的成員帶 quota_out，額度用完的夥伴有、正常的沒有；兩個群組都有同一位夥伴都帶', { skip }, async () => {
  const db = await boot()
  const g1 = await rpc(db, 'asn_relay_group_create', { ...who, p_name: '甲群', p_ai: [] })
  const g2 = await rpc(db, 'asn_relay_group_create', { ...who, p_name: '乙群', p_ai: [] })
  for (const g of [g1, g2]) await rpc(db, 'asn_relay_group_ai_add', { ...who, p_room: g.id, p_keys: [`${W1}~乙`, `${W1}~丙`] })
  const rooms = await list(db)
  assert.equal(rooms.length, 2)
  for (const r of rooms) {
    const ai = r.members.filter((m) => m.partner_id)
    assert.deepEqual(ai.map((m) => [m.partner_id, m.quota_out === true]).sort(), [[P_OK, false], [P_OUT, true]].sort(), JSON.stringify(r.members))
  }
})

test('實跑：同一位夥伴出現在多個群組，一次呼叫只查一次額度；空值回空陣列', { skip }, async () => {
  const db = await boot()
  await db.exec(`create sequence public.qcalls;
    alter function public.asn_relay_partner_quota_for(text, text) rename to quota_for_real;
    create function public.asn_relay_partner_quota_for(p_from_node text, p_partner text) returns jsonb language plpgsql volatile security definer set search_path to '' as $$
    begin perform nextval('public.qcalls'); return public.quota_for_real(p_from_node, p_partner); end $$;`)
  for (const n of ['一', '二', '三']) {
    const g = await rpc(db, 'asn_relay_group_create', { ...who, p_name: n + '群', p_ai: [] })
    await rpc(db, 'asn_relay_group_ai_add', { ...who, p_room: g.id, p_keys: [`${W1}~乙`] })
  }
  await db.query(`select setval('public.qcalls', 1, false)`)
  const rooms = await list(db)
  assert.equal(rooms.length, 3)
  assert.equal(rooms.every((r) => r.members.some((m) => m.partner_id === P_OUT && m.quota_out === true)), true)
  assert.equal(Number((await db.query(`select nextval('public.qcalls') n`)).rows[0].n), 2)
  assert.deepEqual((await db.query(`select relay.rooms_members_with_quota('x', null) r`)).rows[0].r, [])
})

closeAtEnd()
