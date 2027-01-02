import { track, keepUntilEnd, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const DIR = new URL('../migrations/', import.meta.url)
const F = '20270102031000_acct_switch_minimax.sql'
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(`../migrations/${F}`)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)

test('#9272 靜態：版本號沒撞；只改能切換的廠商，不動權限；在交易內', () => {
  assert.equal(files.filter(f => f.startsWith(F.split('_')[0] + '_')).length, 1)
  for (const s of [mig, down]) {
    assert.match(s, /^begin;$/m)
    assert.match(s, /^commit;$/m)
    assert.doesNotMatch(s, /grant |revoke |create table|drop (table|function|column)/i)
  }
  assert.doesNotMatch(down, /alter table/i, '退回時不收緊表的限制：收緊會讓已經有的 MiniMax 指令退不回去')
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

test('#9272 實跑：別台回報過的 MiniMax 帳號可以要它切過去；沒回報的、別家的信箱、其他廠牌照舊擋；重套不壞；退得回去', { skip }, async () => {
  const db = keepUntilEnd(track(new PGlite()))
  await db.exec(SETUP)
  const before = await applyUpTo(db, 'asn_relay_acct_switch')
  assert.equal(before.after, before.was.replace("not in ('claude', 'grok', 'codex') then", "not in ('claude', 'grok', 'codex', 'minimax') then"), '主線後來加的部分要原樣留著，只多一家')
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');`)
  for (const [id, role] of [['H', 'owner'], ['W', 'member']]) {
    await db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, tenant_id, owner_user, status, machine, last_seen_at)
      values ($1, $1, $2, $3, 'other', $6, $4, $5, 'active', 'm', now())`, [id, 'k-' + id, 'bell-' + id, T1, U1, role])
  }
  await db.exec(`insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('W', 'W-ASN', '0.4.0', 'online', now())`)
  const q = async (t, a) => (await db.query(t, a)).rows
  const report = [['minimax', 'a@x.test', true], ['minimax', 'b@x.test', false], ['codex', 'o@x.test', false], ['claude', 'c@x.test', true], ['gemini', 'g@x.test', true], ['grok', 'k@x.test', false]]
  await q('insert into relay.asn_accounts(node, accounts) values ($1, $2::jsonb)', ['W', JSON.stringify(report.map(([vendor, email, current]) => ({ vendor, email, plan: '', current })))])
  const go = async (vendor, email) => {
    await db.exec('delete from relay.account_switches')
    return (await q('select public.asn_relay_acct_switch($1,$2,$3,$4) r', ['H', 'W', vendor, email]))[0].r
  }
  const r = await go('minimax', 'b@x.test')
  assert.ok(r.id, JSON.stringify(r))
  assert.deepEqual((await q('select vendor, email from relay.account_switches'))[0], { vendor: 'minimax', email: 'b@x.test' })
  const press = '0b8c8c1e-5f0a-4c55-9d0e-7a3f1f2d6c10'
  const again = async () => (await q('select public.asn_relay_acct_switch($1,$2,$3,$4,null,$5::uuid) r', ['H', 'W', 'minimax', 'b@x.test', press]))[0].r.id
  await db.exec('delete from relay.account_switches')
  assert.equal(await again(), await again(), '同一次按下重送，MiniMax 也只有一筆')
  assert.equal((await go('minimax', 'c@x.test')).error, 'unknown_account')
  assert.equal((await go('gemini', 'g@x.test')).error, 'bad_vendor')
  assert.ok((await go('claude', 'c@x.test')).id)
  for (const [vendor, email] of [['grok', 'k@x.test'], ['codex', 'o@x.test']]) assert.ok((await go(vendor, email)).id, vendor)
  await db.exec(mig)
  assert.ok((await go('minimax', 'b@x.test')).id)
  await db.exec(down)
  assert.equal((await go('minimax', 'b@x.test')).error, 'bad_vendor')
  assert.ok((await go('codex', 'o@x.test')).id, '退回只少 MiniMax')
  await db.exec(mig)
  assert.ok((await go('minimax', 'b@x.test')).id)
})

closeAtEnd()
