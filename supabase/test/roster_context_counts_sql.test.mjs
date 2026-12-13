import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261215020000_roster_context_counts.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)

test('靜態：遷移只加兩欄、回復刪欄', () => {
  assert.equal(files.filter(f => f.startsWith('20261215020000_')).length, 1, '版本號沒撞')
  assert.match(mig, /add column if not exists context_used bigint/)
  assert.match(mig, /add column if not exists context_limit bigint/)
  assert.match(down, /drop column if exists context_used/)
  assert.match(down, /drop column if exists context_limit/)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2'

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
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster) values
      ('${PC}', '30家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true);`)
  return db
}
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const rows = async (db, sql, args) => (await db.query(sql, args)).rows
const roster = (db, agents) => one(db, `public.asn_relay_roster($1, $2::jsonb)`, [PC, JSON.stringify(agents)])
const countsOf = async db => Object.fromEntries((await rows(db, `select name, context_used::int used, context_limit::int lim from relay.roster where node = $1`, [PC])).map(r => [r.name, [r.used, r.lim]]))
const listedOf = async db => {
  const m = (await one(db, `public.asn_relay_list($1::uuid)`, [T1])).find(x => x.id === PC)
  return Object.fromEntries(m.agents.map(a => [a.name, [a.context_used, a.context_limit]]))
}

test('實跑（pglite）：已用與上限兩個不同數字寫入後讀回不對調，名單也帶出同樣兩數', { skip }, async () => {
  const db = await boot()
  const r = await roster(db, [
    { name: '甲', status: 'idle', engine: 'claude', context_pct: 28, context_used: 112000, context_limit: 400000 },
    { name: '乙', status: 'idle', engine: 'claude', context_pct: 91, context_used: 364000, context_limit: 400000 },
  ])
  assert.equal(r.count, 2)
  assert.deepEqual(await countsOf(db), { 甲: [112000, 400000], 乙: [364000, 400000] })
  assert.deepEqual(await listedOf(db), { 甲: [112000, 400000], 乙: [364000, 400000] })
})

test('實跑（pglite）：沒送這兩欄的舊電腦讀回 null，不放 0', { skip }, async () => {
  const db = await boot()
  const r = await roster(db, [{ name: '甲', status: 'idle', engine: 'claude', context_pct: 28 }])
  assert.equal(r.count, 1)
  assert.deepEqual(await countsOf(db), { 甲: [null, null] })
  assert.deepEqual(await listedOf(db), { 甲: [null, null] })
})
