import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { destructiveParts } from '../../release/migration_risk.mjs'

closeAtEnd()
const F = '20261229824500_term_secret_sweep.sql'
const JOB = 'asn-term-secret-sweep'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const DOWN = fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, DIR), 'utf8')

test('靜態：每分鐘一次、只跑現成的兩支清理函式、不被判成要人工的 migration', () => {
  const mig = read(F)
  assert.deepEqual(destructiveParts(mig), [])
  assert.match(mig, /cron\.schedule\('asn-term-secret-sweep', '\* \* \* \* \*', \$\$ select public\.asn_relay_term_req_expire\(\); select public\.asn_relay_secret_purge\(\); \$\$\)/)
  assert.doesNotMatch(mig, /create or replace function/i)
  for (const fn of ['asn_relay_term_req_expire', 'asn_relay_secret_purge']) {
    assert.ok(files.some(f => f < F && read(f).includes(`create or replace function public.${fn}()`)), `${fn} 要是現成的`)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const CIPHER = 'A'.repeat(120)

async function boot(upTo = F) {
  const db = track(await PGlite.after([`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`, ...files.filter(f => f <= upTo).map(f => read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))]))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '甲');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster, last_seen_at) values
      ('pc1', '家用', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true, now());
    insert into relay.term_requests(tenant_id, node, kind, term_id, preview, options, body_hash, status, expires_at) values
      ('${T1}', 'pc1', 'answer', 't-old', '舊的預覽', '[1]', '${'a'.repeat(64)}', 'pending', now() - interval '1 minute'),
      ('${T1}', 'pc1', 'answer', 't-new', '新的預覽', '[1]', '${'b'.repeat(64)}', 'pending', now() + interval '2 minutes');
    insert into relay.secret_requests(owner_user, requester_node, program, purpose, pub, status, cipher, expires_at) values
      ('${U1}', 'pc1', '程式', '用途', '${'p'.repeat(43)}', 'answered', '${CIPHER}', now() - interval '1 minute'),
      ('${U1}', 'pc1', '程式', '用途', '${'q'.repeat(43)}', 'answered', '${CIPHER}', now() + interval '5 minutes');`)
  return db
}
const runJob = async db => {
  const { rows } = await db.query('select command from cron.job where jobname = $1', [JOB])
  assert.equal(rows.length, 1, '排程要在')
  await db.exec(rows[0].command)
}
const left = async db => ({
  term: (await db.query(`select term_id, status, preview from relay.term_requests order by term_id`)).rows,
  secret: (await db.query(`select pub, cipher is not null as has from relay.secret_requests order by pub`)).rows,
})

test('實跑（pglite）：沒人來問，排程跑一次就把過期的預覽與密文清掉，沒過期的不動', { skip }, async () => {
  const db = await boot()
  await runJob(db)
  const r = await left(db)
  assert.deepEqual(r.term, [{ term_id: 't-new', status: 'pending', preview: '新的預覽' }, { term_id: 't-old', status: 'expired', preview: null }])
  assert.deepEqual(r.secret, [{ pub: 'p'.repeat(43), has: false }, { pub: 'q'.repeat(43), has: true }])
})

test('還原驗證：沒套這支，就沒有排程、過期的預覽與密文留著；回復檔拿掉排程', { skip }, async () => {
  const before = files.filter(f => f < F).at(-1)
  const db = await boot(before)
  const { rows } = await db.query('select 1 from cron.job where jobname = $1', [JOB])
  assert.equal(rows.length, 0)
  const r = await left(db)
  assert.equal(r.term.find(t => t.term_id === 't-old').preview, '舊的預覽')
  assert.ok(r.secret.every(s => s.has))
  const db2 = await boot()
  await db2.exec(DOWN)
  assert.equal((await db2.query('select 1 from cron.job where jobname = $1', [JOB])).rows.length, 0)
})
