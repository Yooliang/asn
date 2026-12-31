// 夥伴名字上限放寬到 60（#2479 T05）：20261130810000_partner_name_60.sql
// 靜態：只改兩道限制、不刪列不轉資料。實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261130810000_partner_name_60.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')

test('靜態：兩邊都在交易內；不刪列、不轉資料、不改權限', () => {
  assert.equal(files.filter(f => f.startsWith('20261130810000_')).length, 1, '版本號沒撞')
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(code(sql), /drop table|drop column|drop function|truncate|delete from|update relay|insert into|grant |revoke /i)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const apply = (db, f) => db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
async function boot() {
  const steps = [`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`, ...files.filter(f => f < F).map(f => read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))]
  const db = track(await PGlite.after(steps))
  return db
}

const ok = async (db, name) => (await db.query('select public.asn_relay_launch_name_ok($1) r', [name])).rows[0].r
const oldOk = async (db, name) => (await db.query('select public.irori_relay_launch_name_ok($1) r', [name])).rows[0].r
const checks = async db => (await db.query(`select conname, pg_get_constraintdef(oid) def from pg_constraint
  where conrelid = 'relay.partner_ops'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%new_name%'`)).rows
const acl = async db => (await db.query(`select proacl::text a, prosecdef, provolatile, proconfig::text c from pg_proc where oid = 'public.asn_relay_launch_name_ok(text)'::regprocedure`)).rows[0]

test('實跑：套用前 41 字被擋；套用後剛好 60 字通過、61 字被擋（中文照字元數）；欄位限制換成 60；權限與屬性沒變；回復改回 40', { skip }, async () => {
  const db = await boot()
  assert.equal(await ok(db, '長'.repeat(40)), true)
  assert.equal(await ok(db, '長'.repeat(41)), false, '套用前')
  const before = await acl(db)
  await apply(db, F)
  for (const c of ['長', 'a']) {
    assert.equal(await ok(db, c.repeat(60)), true, c)
    assert.equal(await ok(db, c.repeat(61)), false, c)
    assert.equal(await oldOk(db, c.repeat(60)), true, '舊名包裝一起放寬')
  }
  for (const bad of ['', '-x', 'a b', 'a_b', null]) assert.equal(await ok(db, bad), false, String(bad))
  assert.deepEqual(await acl(db), before)
  const after = await checks(db)
  assert.equal(after.length, 1, '舊限制換掉、沒有留兩道')
  assert.equal(after[0].conname, 'partner_ops_new_name_check')
  assert.match(after[0].def, /<= 60/)
  await db.exec(down.replace(/\r+\n/g, '\n'))
  assert.equal(await ok(db, '長'.repeat(41)), false, '回復後')
  assert.match((await checks(db))[0].def, /<= 40/)
})
