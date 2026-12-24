import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261225130000_explore_stats.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const mig = read(F), down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

async function boot() {
  const db = track(new PGlite())
  await db.exec('create role service_role; create role anon; create role authenticated; create schema relay; alter default privileges in schema public grant execute on functions to anon, authenticated;')
  await db.exec(mig)
  return db
}
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const set = (db, items) => one(db, 'public.asn_relay_explore_items_set($1::jsonb)', [JSON.stringify(items)])
const count = (db, items) => one(db, 'public.asn_relay_explore_count($1::jsonb)', [JSON.stringify(items)])
const totals = async db => (await db.query('select key, kind, shows::int, clicks::int from relay.explore_daily order by key')).rows
const LIST = [{ key: 'ad-1', kind: 'ad' }, { key: 'news-1', kind: 'news' }, { key: 'p-1', kind: 'product' }]

test('#6904 兩張表的欄位只有日期、編號、類別、次數，沒有任何認得出人的欄位', { skip }, async () => {
  const db = await boot()
  const cols = (await db.query(`select table_name t, column_name c from information_schema.columns where table_schema = 'relay' order by table_name, ordinal_position`)).rows.map(r => `${r.t}.${r.c}`)
  assert.deepEqual(cols, ['explore_daily.day', 'explore_daily.key', 'explore_daily.kind', 'explore_daily.shows', 'explore_daily.clicks', 'explore_items.key', 'explore_items.kind', 'explore_items.added_at'])
})

test('#6904 只收清單裡有的編號；同一天累加，不認得的不記', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await count(db, [{ key: 'ad-1', shows: 1, clicks: 0 }]), { ok: true, counted: 0 }, '清單是空的什麼都不收')
  assert.deepEqual(await set(db, LIST), { ok: true, items: 3 })
  assert.deepEqual(await count(db, [{ key: 'ad-1', shows: 1, clicks: 1 }, { key: 'who', shows: 5, clicks: 5 }, { key: 'p-1', shows: 2, clicks: 0 }]), { ok: true, counted: 2 })
  assert.deepEqual(await count(db, [{ key: 'ad-1', shows: 3, clicks: 0 }, { key: 'news-1', shows: 0, clicks: 0 }]), { ok: true, counted: 1 })
  assert.deepEqual(await totals(db), [{ key: 'ad-1', kind: 'ad', shows: 4, clicks: 1 }, { key: 'p-1', kind: 'product', shows: 2, clicks: 0 }])
})

test('#6904 一筆不對整批不記：次數超過、負數、不是整數、重複、空的、太多', { skip }, async () => {
  const db = await boot()
  await set(db, LIST)
  const good = { key: 'news-1', shows: 1, clicks: 0 }
  for (const bad of [[], {}, [good, { key: 'ad-1', shows: 6, clicks: 0 }], [good, { key: 'ad-1', shows: 0, clicks: 6 }], [good, { key: 'ad-1', shows: -1, clicks: 0 }], [good, { key: 'ad-1', shows: 1.5, clicks: 0 }],
    [good, { key: 'ad-1', shows: 1 }], [good, { key: 'AD', shows: 1, clicks: 0 }], [good, 'x'], [good, null], [good, good], Array.from({ length: 101 }, (_, i) => ({ key: `k${i}`, shows: 1, clicks: 0 }))]) {
    assert.deepEqual(await count(db, bad), { error: 'bad_request' }, JSON.stringify(bad).slice(0, 80))
  }
  assert.deepEqual(await one(db, 'public.asn_relay_explore_count(null)'), { error: 'bad_request' })
  assert.deepEqual(await totals(db), [])
})

test('#6904 換清單：下架的不再收、以前的次數還在；清單不對就整份不換', { skip }, async () => {
  const db = await boot()
  await set(db, LIST)
  await count(db, [{ key: 'p-1', shows: 1, clicks: 1 }])
  for (const [bad, error] of [[{}, 'bad_request'], [[{ key: 'x', kind: 'other' }], 'bad_request'], [[{ key: 'X', kind: 'ad' }], 'bad_request'], [['x'], 'bad_request'], [[LIST[0], LIST[0]], 'duplicate_key']]) assert.deepEqual(await set(db, bad), { error })
  assert.equal(await one(db, '(select count(*)::int from relay.explore_items)'), 3)
  assert.deepEqual(await set(db, [LIST[0]]), { ok: true, items: 1 })
  assert.deepEqual(await count(db, [{ key: 'p-1', shows: 1, clicks: 0 }]), { ok: true, counted: 0 })
  assert.deepEqual(await totals(db), [{ key: 'p-1', kind: 'product', shows: 1, clicks: 1 }])
  assert.deepEqual(await set(db, []), { ok: true, items: 0 })
})

test('#6904 換日照台北時間；讀次數照日期範圍', { skip }, async () => {
  const db = await boot()
  await set(db, LIST)
  await count(db, [{ key: 'ad-1', shows: 1, clicks: 0 }])
  assert.equal(await one(db, `(select day = (now() at time zone 'Asia/Taipei')::date from relay.explore_daily)`), true)
  await db.exec(`insert into relay.explore_daily values ('2026-01-01', 'ad-1', 'ad', 7, 2), ('2026-01-02', 'ad-1', 'ad', 3, 1), ('2025-12-31', 'ad-1', 'ad', 9, 9)`)
  const rows = (await db.query(`select day::text, key, kind, shows::int, clicks::int from public.asn_relay_explore_stats('2026-01-01', '2026-01-02')`)).rows
  assert.deepEqual(rows, [{ day: '2026-01-01', key: 'ad-1', kind: 'ad', shows: 7, clicks: 2 }, { day: '2026-01-02', key: 'ad-1', kind: 'ad', shows: 3, clicks: 1 }])
})

test('#6904 一般角色叫不動函式、讀不到表；退回檔清得乾淨、可以再套一次', { skip }, async () => {
  const db = await boot()
  for (const fn of ['asn_relay_explore_items_set(jsonb)', 'asn_relay_explore_count(jsonb)', 'asn_relay_explore_stats(date, date)']) {
    assert.equal(await one(db, `has_function_privilege('service_role', 'public.${fn}', 'execute')`), true, fn)
    for (const role of ['anon', 'authenticated']) assert.equal(await one(db, `has_function_privilege('${role}', 'public.${fn}', 'execute')`), false, `${role} ${fn}`)
  }
  for (const t of ['explore_items', 'explore_daily']) for (const role of ['anon', 'authenticated']) assert.equal(await one(db, `has_table_privilege('${role}', 'relay.${t}', 'select')`), false, `${role} ${t}`)
  await db.exec(down)
  assert.equal(await one(db, `(select count(*)::int from pg_proc where proname like 'asn_relay_explore%')`), 0)
  assert.equal(await one(db, `(select count(*)::int from information_schema.tables where table_schema = 'relay')`), 0)
  await db.exec(mig)
})

closeAtEnd()
