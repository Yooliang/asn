import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { itemProblems } from '../../app/ui/lib/explore/explore-content.mjs'

closeAtEnd()
const F = '20261225163000_explore_images.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const OWNER = '11111111-1111-4111-8111-111111111111', OPS = '22222222-2222-4222-8222-222222222222'
const name = c => c.repeat(40) + '.webp'
const path = c => '/explore/img/' + name(c)
const rows = async (db, sql, args) => (await db.query(sql, args)).rows
const act = async (db, user, args) => (await rows(db, 'select public.asn_relay_console($1, $2, $3) as r', [user, 'explore_image_add', args]))[0].r
const unused = async (db, limit = 50) => (await rows(db, 'select public.asn_relay_explore_images_unused($1) as r', [limit]))[0].r
const store = (db, n, age = '8 days', bucket = 'explore') => db.query(`insert into storage.objects(id, bucket_id, name, created_at, updated_at) values (gen_random_uuid(), $1, $2, now() - $3::interval, now() - $3::interval)`, [bucket, n, age])

async function boot() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  await db.exec('alter table storage.objects add column if not exists created_at timestamptz default now(), add column if not exists updated_at timestamptz default now()')
  for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${OWNER}', 'a@x.y'), ('${OPS}', 'b@x.y'); insert into relay.console_roles(user_id, role) values ('${OWNER}', 'owner'), ('${OPS}', 'ops')`)
  return db
}

test('#7398 圖真的存進去才記一筆，回的網址內容檔收得下；沒存、檔名不對、角色不夠都不記', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await act(db, OWNER, { name: name('a') }), { error: 'image_missing' })
  await store(db, name('a'), '0 days', 'attachments')
  assert.deepEqual(await act(db, OWNER, { name: name('a') }), { error: 'image_missing' })
  for (const bad of [undefined, '', 'photo.webp', '../' + name('a'), name('a') + '\n', 'A'.repeat(40) + '.webp']) assert.deepEqual(await act(db, OWNER, { name: bad }), { error: 'bad_request' }, String(bad))
  await store(db, name('a'), '0 days')
  assert.deepEqual(await act(db, OPS, { name: name('a') }), { error: 'no_permission' })
  assert.deepEqual(await rows(db, 'select 1 from relay.console_log'), [])
  assert.deepEqual(await act(db, OWNER, { name: name('a') }), { ok: true, result: { image: path('a') } })
  assert.deepEqual(await rows(db, 'select user_id, action, target, before, after from relay.console_log'), [{ user_id: OWNER, action: 'explore_image_add', target: name('a'), before: null, after: { image: path('a') } }])
  assert.deepEqual(itemProblems('ads', { key: 'k', image: path('a') }).filter(p => p.includes('image')), [])
})

test('#7398 任何一版發佈過的、草稿在用的、七天內上傳的、人手放的圖都不清；剩下的才算沒人用', { skip }, async () => {
  const db = await boot()
  for (const c of ['0', '1', '2', '3', '4', '5', '6']) await store(db, name(c))
  await store(db, name('7'), '6 days')
  await store(db, 'banner.webp')
  await store(db, name('8'), '8 days', 'attachments')
  await db.query('update storage.objects set updated_at = now() where name = $1', [name('6')])
  const doc = (rev, ads, products = []) => JSON.stringify({ version: 1, rev, ads, news: [], products })
  await db.query('insert into relay.explore_releases(rev, doc) values (2, $1), (3, $2)', [doc(2, [{ image: path('0') }]), doc(3, [{ image: '' }], [{ title: '沒圖' }, { image: path('1') }])])
  await db.query(`insert into relay.explore_news(key, image) values ('n1', $1)`, [path('2')])
  await db.query(`insert into relay.explore_products(key, image) values ('p1', $1), ('p2', null)`, [path('3')])
  await db.query(`insert into relay.explore_ads(key, image, status) values ('a1', $1, 'unlisted')`, [path('4')])
  assert.deepEqual(await unused(db), [name('5')])
  await db.exec(`delete from relay.explore_news`)
  assert.deepEqual(await unused(db), [name('2'), name('5')])
  assert.deepEqual([await unused(db, 1), await unused(db, 0), await unused(db, null)], [[name('2')], [], []])
})

test('#7398 找沒人用的圖只有後台函式能叫；退回後兩支都不見，再套一次照常', { skip }, async () => {
  const db = await boot()
  for (const [role, x] of [['anon', false], ['authenticated', false], ['service_role', true]])
    assert.equal((await rows(db, `select has_function_privilege('${role}', 'public.asn_relay_explore_images_unused(integer)', 'execute') as x`))[0].x, x, role)
  await db.exec(down)
  assert.deepEqual(await act(db, OWNER, { name: name('a') }), { error: 'no_permission' })
  await assert.rejects(unused(db), /does not exist/)
  await db.exec(mig)
  await store(db, name('a'))
  assert.equal((await act(db, OWNER, { name: name('a') })).ok, true)
})
