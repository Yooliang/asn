import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261225140000_explore_content.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const mig = read(F), down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

async function boot() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay; create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    grant usage on schema storage to anon, authenticated; grant all on storage.objects to anon, authenticated;
    create policy wide_open on storage.objects for all to anon, authenticated using (true) with check (true);
    alter default privileges in schema public grant execute on functions to anon, authenticated;`)
  await db.exec(mig)
  return db
}
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const put = (db, rev, doc) => db.query('insert into relay.explore_releases (rev, doc) values ($1, $2::jsonb)', [rev, JSON.stringify(doc)])

test('#7404 沒發佈過回第 1 版、沒有內容；發佈過回最新一版，舊的還留著', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await one(db, 'public.asn_relay_explore_content()'), { rev: 1, doc: null })
  for (const rev of [2, 3, 10]) await put(db, rev, { rev, news: [`第${rev}版`] })
  assert.deepEqual(await one(db, 'public.asn_relay_explore_content()'), { rev: 10, doc: { rev: 10, news: ['第10版'] } })
  assert.equal(await one(db, '(select count(*)::int from relay.explore_releases)'), 3)
})

test('#7404 存不進去的：版本跟內容寫的對不上、不是一份物件、第 1 版、重複的版本、太大', { skip }, async () => {
  const db = await boot()
  await put(db, 2, { rev: 2 })
  for (const [rev, doc] of [[3, { rev: 4 }], [3, {}], [3, [1]], [1, { rev: 1 }], [2, { rev: 2 }], [3, { rev: 3, x: 'a'.repeat(262144) }]]) await assert.rejects(put(db, rev, doc), undefined, JSON.stringify(doc).slice(0, 40))
  assert.equal(await one(db, '(select max(rev)::int from relay.explore_releases)'), 2)
})

test('#7404 一般角色讀不到表、叫不動函式、碰不到圖檔區（別的政策放寬也一樣）', { skip }, async () => {
  const db = await boot()
  assert.equal(await one(db, `has_function_privilege('service_role', 'public.asn_relay_explore_content()', 'execute')`), true)
  assert.deepEqual((await db.query(`select id, public, file_size_limit::int s, allowed_mime_types m from storage.buckets`)).rows, [{ id: 'explore', public: true, s: 307200, m: ['image/webp', 'image/png'] }])
  await db.exec(`insert into storage.objects values (gen_random_uuid(), 'explore', 'a.webp'), (gen_random_uuid(), 'other', 'b')`)
  for (const role of ['anon', 'authenticated']) {
    assert.equal(await one(db, `has_function_privilege('${role}', 'public.asn_relay_explore_content()', 'execute')`), false, role)
    assert.equal(await one(db, `has_table_privilege('${role}', 'relay.explore_releases', 'select')`), false, role)
    await db.exec(`set role ${role}`)
    assert.deepEqual((await db.query('select bucket_id from storage.objects')).rows, [{ bucket_id: 'other' }])
    await assert.rejects(db.query(`insert into storage.objects values (gen_random_uuid(), 'explore', 'x.webp')`))
    await db.exec('reset role')
  }
})

test('#7404 退回檔：表、函式、政策都拿掉，圖檔區改成不公開但不刪圖；可以再套一次', { skip }, async () => {
  const db = await boot()
  await db.exec(down)
  assert.equal(await one(db, `(select count(*)::int from pg_proc where proname = 'asn_relay_explore_content')`), 0)
  assert.equal(await one(db, `to_regclass('relay.explore_releases')`), null)
  assert.equal(await one(db, `(select count(*)::int from pg_policies where policyname = 'explore_no_client_access')`), 0)
  assert.equal(await one(db, `(select public from storage.buckets where id = 'explore')`), false)
  await db.exec(mig)
  assert.equal(await one(db, `(select public from storage.buckets where id = 'explore')`), true)
})

closeAtEnd()
