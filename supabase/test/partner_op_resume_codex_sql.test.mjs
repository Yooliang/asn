import { track, keepUntilEnd, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const DIR = new URL('../migrations/', import.meta.url)
const F = '20261228801000_partner_op_resume_codex.sql'
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(`../migrations/${F}`)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)

test('#1917 靜態：版本號沒撞；只改喚醒的引擎判斷，不動權限與資料表；在交易內', () => {
  assert.equal(files.filter(f => f.startsWith(F.split('_')[0] + '_')).length, 1)
  for (const s of [mig, down]) {
    assert.match(s, /^begin;$/m)
    assert.match(s, /^commit;$/m)
    assert.doesNotMatch(s, /grant |revoke |alter table|create table|drop /i)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const SETUP = `create role service_role; create role anon; create role authenticated; create schema auth;
  create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
  create schema storage;
  create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
  create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
  create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
async function applyUpTo(db, fn) {
  const def = async () => (await db.query(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`, [fn])).rows[0].d
  const run = async f => db.exec(read(`../migrations/${f}`).replace(/create extension if not exists \w+[^;]*;/g, ''))
  for (const f of files.filter(f => f < F)) await run(f)
  const was = await def()
  await run(F)
  return { was, after: await def() }
}
const SID = '01a2b5d4-c0c5-7192-893f-f8e5443265ff'

test('#1917 實跑：關掉的 Codex 夥伴也收喚醒並帶對話編號；Claude 照常；其他引擎照舊擋；重套不壞；退得回去', { skip }, async () => {
  const db = keepUntilEnd(track(new PGlite()))
  await db.exec(SETUP)
  const before = await applyUpTo(db, 'asn_relay_partner_op')
  assert.equal(before.after, before.was.replace("not in ('claude', 'pi') then", "not in ('claude', 'pi', 'codex') then"), '主線後來加的部分要原樣留著，只多一家')
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');`)
  for (const [id, launcher] of [['P', null], ['H', '{"profiles":[{"id":"codex"}]}']]) {
    await db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, tenant_id, owner_user, status, machine, last_seen_at, launcher)
      values ($1, $1, $2, $3, 'other', 'member', $4, $5, 'active', 'm', now(), $6::jsonb)`, [id, 'k-' + id, 'bell-' + id, T1, U1, launcher])
  }
  const q = async (t, a) => (await db.query(t, a)).rows
  await q('select public.asn_relay_partner_sync($1, $2::jsonb) r', ['H', JSON.stringify([{ name: '小寇', session_id: SID, engine: 'codex' }, { name: '小文', session_id: 'sess-claude-0001', engine: 'claude' }, { name: '阿基', session_id: 'sess-gemini-0001', engine: 'gemini' }])])
  const wake = async name => {
    await db.exec('delete from relay.partner_ops')
    return (await q('select public.asn_relay_partner_op($1,$2,$3,$4,$5,$6,$7,$8) r', ['P', U1, 'H', name, 'resume', null, null, null]))[0].r
  }
  const r = await wake('小寇')
  assert.ok(r.id, JSON.stringify(r))
  assert.equal((await q('select session_id from relay.partner_ops where id = $1', [r.id]))[0].session_id, SID)
  assert.ok((await wake('小文')).id)
  assert.equal((await wake('阿基')).error, 'not_claude')
  await db.exec(mig)
  assert.ok((await wake('小寇')).id)
  await db.exec(down)
  assert.equal((await wake('小寇')).error, 'not_claude')
  await db.exec(mig)
  assert.ok((await wake('小寇')).id)
})

closeAtEnd()
