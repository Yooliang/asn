import { track, fastPGlite } from './_pglite_close.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const DIR = new URL('../migrations/', import.meta.url)
export const readMigration = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
export const readBack = f => readMigration(`../rollback/${f.replace('.sql', '_down.sql')}`)
export const PGlite = await fastPGlite()
export const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
export const OWNER = 'aaaaaaaa-0000-0000-0000-00000000000a'

const bodyOf = (sql, name) => sql.match(new RegExp(`create or replace function ${name.replace('.', '\\.')}\\s*\\([\\s\\S]*?\\n\\$function\\$;`, 'i'))[0]
  .split('\n').filter(l => !l.trim().startsWith('--')).map(l => l.replace(/\s+-- .*$/, '')).join('\n')

export function assertOnlyCodeAdded(file, name, prev, changed = []) {
  const old = bodyOf(readMigration(prev), name).split('\n'), now = bodyOf(readMigration(file), name).split('\n')
  assert.equal(bodyOf(readBack(file), name), old.join('\n'), `${name} 回復`)
  let at = 0
  for (const line of old) {
    if (changed.some(t => line.includes(t))) continue
    const i = now.findIndex((l, n) => n >= at && (l === line || (/\);$/.test(line) && l.startsWith(line.replace(/\);$/, ',')))))
    assert.ok(i >= 0, `${name} 不見了或順序變了：${line}`)
    at = i + 1
  }
}

export async function bootNotices(sql, extra = '') {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, name text, status text default 'active', owner_user uuid);
    create table relay.sent(id serial, topic text, body text, code text, params jsonb);
    create function relay.device_label(n text) returns text language sql as $$ select '電腦（' || n || '）' $$;
    create function public.asn_user_owns_node(u uuid, n text) returns boolean language sql as $$ select u is not null $$;
    create function public.asn_relay_send_notice(p_node text, p_topic text, p_body text, p_max integer, p_win interval, p_code text default null, p_params jsonb default null) returns jsonb language plpgsql as $$
      begin insert into relay.sent(topic, body, code, params) values (p_topic, p_body, p_code, p_params); return jsonb_build_object('notify', 'sent', 'bell_topics', '[]'::jsonb, 'message_id', gen_random_uuid()); end $$;
    insert into relay.nodes(id, name, owner_user) values ('H', '30家用', '${OWNER}'), ('X', '', '${OWNER}');
    ${extra}`)
  await db.exec(sql)
  return db
}

export const lastSent = async db => (await db.query('select topic, body, code, params from relay.sent order by id desc limit 1')).rows[0]
export async function sendNotice(db, fn, args) {
  await db.exec('delete from relay.sent')
  await db.query(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args)
  return lastSent(db)
}

export function codesUsed({ code, params }) {
  return [code, ...Object.values(params).flatMap(v => String(v).split('\n'))
    .flatMap(v => v.split('\t').map((x, i) => (i ? x.slice(x.indexOf('=') + 1) : x))).filter(v => v.startsWith('@')).map(v => v.slice(1))]
}

const USER = '11111111-1111-1111-1111-111111111111'
const TENANT = 'aaaaaaaa-0000-0000-0000-000000000001'
export async function bootAll(after = '') {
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
  for (const f of fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()) await db.exec(readMigration(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`insert into auth.users(id, email) values ('${USER}', 'a@x.y'); insert into relay.tenants(id, owner_user, owner_name) values ('${TENANT}', '${USER}', '擁有者');`)
  for (const [id, name, platform] of [['wrk9b2', '30家用', 'windows'], ['phn1a1', '手機', 'android']]) {
    await db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, last_seen_at, created_at)
      values ($1, $2, 'k-' || $1, 'bell-' || $1, 'member', '${TENANT}', '${USER}', 'active', '電腦', $3, now(), now() - interval '30 days')`, [id, name, platform])
  }
  if (after) await db.exec(after)
  return db
}

export async function sentAll(db) {
  const rows = (await db.query('select distinct on (body) kind, body, notice_code code, notice_params params from relay.messages order by body')).rows
  await db.exec('delete from relay.messages')
  return rows.map(({ kind, ...r }) => ({ topic: String(kind).replace(/^notice:/, ''), ...r }))
}
