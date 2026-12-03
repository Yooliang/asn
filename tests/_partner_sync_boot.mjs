// 夥伴同步（asn_relay_partner_sync）的 SQL 測試共用：開一個 pglite 資料庫、套 repo 真實的 migration 整鏈到指定那一張為止、種三個節點。
// 沒裝 pglite（fastPGlite 回 null）時 skip 有值，各測試用 { skip } 略過。
import { track, fastPGlite } from './_pglite_close.mjs'
import fs from 'node:fs'

const DIR = new URL('../supabase/migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
export const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
export const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
/** 夥伴編號改由電腦發的那張 migration（本次要測的新版同步函式） */
export const F = '20261201100000_partner_sync_client_ids.sql'

const PGlite = await fastPGlite()
export const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

export const U1 = '11111111-1111-1111-1111-111111111111'
export const U2 = '22222222-2222-2222-2222-222222222222'
export const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
export const T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
export const PC = 'wrk9b2'
export const PC2 = 'lap1a1'
export const OTHER = 'qqq3c4'
export const P = n => `p_${String(n).padStart(20, '0')}`
export const S = n => `sess-${String(n).padStart(4, '0')}-aaaa`

/** include：哪些 migration 要套（預設到本張為止；傳 f => f < F 就是上一版的資料庫） */
export async function boot(include = f => f <= F) {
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
  for (const f of files.filter(include)) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '財務員');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster) values
      ('${PC}', '工作機', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true),
      ('${PC2}', '筆電', 'k2', 'bell-lap', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true),
      ('${OTHER}', '別台', 'k4', 'bell-q', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows', true);`)
  return db
}

export const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
export const rows = async (db, sql, args) => (await db.query(sql, args)).rows
export const sync = (db, windows, node = PC) => one(db, `public.asn_relay_partner_sync($1, $2::jsonb)`, [node, JSON.stringify(windows)])
export const count = async db => (await rows(db, `select count(*)::int c from relay.partners`))[0].c
