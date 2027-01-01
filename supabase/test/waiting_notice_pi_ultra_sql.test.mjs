import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261231074500_waiting_notice_pi_ultra.sql'
const PREV = '20261230211000_waiting_notice_shared_login.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const NOTICE = 'public.asn_relay_waiting_notice'
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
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
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('${PC}', '家用機', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows');
    update relay.nodes set last_seen_at = now() where id = '${PC}';`)
  return db
}

async function said(db, tool, detail) {
  await db.query(`update relay.messages set created_at = now() - interval '2 hours'`)
  const res = (await db.query(`select ${NOTICE}($1, $2, 'login', $3, $4, null) r`, [PC, '小派', detail, tool])).rows[0].r
  assert.equal(res.notify, 'sent', JSON.stringify(res))
  return (await db.query(`select distinct body from relay.messages where from_node = $1 and created_at > now() - interval '1 hour'`, [PC])).rows.map(r => r.body)
}

test('靜態：接在上一版後面、只多這一家、回復檔就是上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1, '版本號沒撞')
  assert.equal(files.filter(f => f < F && read(f).includes(`create or replace function ${NOTICE}(`)).at(-1), PREV)
  assert.equal(down, read(PREV))
  assert.equal(read(F).replace(" when 'google-ai-ultra' then ' Google AI Ultra '", ''), read(PREV))
})

test('實跑：Google AI Ultra 登入失效寫出它的名字；Google 金鑰和別家的那句不變', { skip }, async () => {
  const db = await boot()
  const pi = name => [`家用機：「小派」在 pi 裡的 ${name} 登入失效，請到它的視窗輸入 /login 重新登入。`]
  for (const [provider, name] of Object.entries({ 'google-ai-ultra': 'Google AI Ultra', google: 'Google', anthropic: 'Anthropic', 'github-copilot': 'github-copilot' })) assert.deepEqual(await said(db, 'pi', provider), pi(name))
  assert.deepEqual(await said(db, 'gemini', '1'), ['家用機：「小派」用的 Gemini 登入失效，請到那台電腦打開終端機，執行 agy 重新登入。'])
})

closeAtEnd()
