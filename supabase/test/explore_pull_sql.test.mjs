import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261225171000_explore_pull.sql'
const mig = readMigration(F), down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const OWNER = '11111111-1111-4111-8111-111111111111', OPS = '22222222-2222-4222-8222-222222222222'
const good = key => ({ title: `標題 ${key}`, url: `https://a.test.tw/${key}`, lang: 'zh-Hant', start: '2026-12-25T09:30+08:00', end: '2026-12-31T18:00+08:00', category: 'sweet', shop: '小店', price: 5, currency: 'TWD', affiliate: false })

async function boot() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(x => x <= F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${OWNER}', 'a@x.y'), ('${OPS}', 'b@x.y'); insert into relay.console_roles(user_id, role) values ('${OWNER}', 'owner'), ('${OPS}', 'ops')`)
  const act = async (action, args = {}, user = OWNER) => (await db.query('select public.asn_relay_console($1, $2, $3) r', [user, action, JSON.stringify(args)])).rows[0].r
  const rows = async sql => (await db.query(sql)).rows
  const live = async () => (await rows('select public.asn_relay_explore_content() r'))[0].r
  const seen = async key => (await act('explore_get', { kind: 'products', key })).result.entries[0].updated_at
  const publish = async () => { const c = (await act('explore_check')).result; return act('explore_publish', { live_rev: c.live_rev, digest: c.digest, checked: c.digest }) }
  for (const key of ['p1', 'p2', 'p3']) {
    await act('explore_create', { kind: 'products', key, item: good(key) })
    await act('explore_mark', { kind: 'products', status: 'listed', items: [{ key, updated_at: await seen(key) }] })
  }
  await publish()
  return { db, act, rows, live, seen, publish }
}

test('#7403 立即下架：線上馬上少那一件，還沒發佈的修改和新的東西不會跟著出去', { skip }, async () => {
  const { act, rows, live, seen } = await boot()
  const was = (await live()).doc
  await act('explore_update', { kind: 'products', key: 'p2', updated_at: await seen('p2'), item: { price: 999 } })
  await act('explore_create', { kind: 'products', key: 'p4', item: good('p4') })
  await act('explore_mark', { kind: 'products', status: 'listed', items: [{ key: 'p4', updated_at: await seen('p4') }] })
  const r = await act('explore_pull', { kind: 'products', key: 'p1' })
  assert.equal(r.result.rev, 3)
  const now = (await live()).doc
  assert.deepEqual(now, { ...was, rev: 3, published_at: r.result.published_at, products: was.products.filter(x => x.key !== 'p1') })
  assert.deepEqual((await rows('select key from relay.explore_items order by key')).map(x => x.key), ['p2', 'p3'])
  assert.deepEqual((await rows(`select status from relay.explore_products where key = 'p1'`))[0].status, 'unlisted')
  assert.deepEqual((await act('explore_check')).result.changes.products, { added: [{ key: 'p4', title: '標題 p4' }], changed: [{ key: 'p2', title: '標題 p2' }], removed: [] })
  const log = await rows(`select user_id, target, before, after from relay.console_log where action = 'explore_pull'`)
  assert.deepEqual([log.length, log[0].user_id, log[0].target, log[0].before.rev, log[0].before.item.key, log[0].after], [1, OWNER, 'products/p1', 2, 'p1', { rev: 3 }])
})

test('#7403 已經標了下架、還沒發佈的，也能立即下架；線上沒有的說沒有，不多發一版', { skip }, async () => {
  const { act, live, seen, rows } = await boot()
  await act('explore_mark', { kind: 'products', status: 'unlisted', items: [{ key: 'p1', updated_at: await seen('p1') }] })
  assert.equal((await act('explore_pull', { kind: 'products', key: 'p1' })).ok, true)
  for (const args of [{ kind: 'products', key: 'p1' }, { kind: 'news', key: 'p2' }, { kind: 'products' }]) assert.deepEqual(await act('explore_pull', args), { error: 'not_live' })
  assert.deepEqual(await act('explore_pull', { key: 'p2' }), { error: 'bad_request' })
  assert.equal((await live()).rev, 3)
  assert.equal((await rows(`select 1 from relay.console_log where action = 'explore_pull'`)).length, 1)
})

test('#7403 按立即下架時，別人手上那次發佈要重新看過', { skip }, async () => {
  const { act, seen } = await boot()
  await act('explore_update', { kind: 'products', key: 'p2', updated_at: await seen('p2'), item: { price: 9 } })
  const c = (await act('explore_check')).result
  await act('explore_pull', { kind: 'products', key: 'p1' })
  assert.deepEqual(await act('explore_publish', { live_rev: c.live_rev, digest: c.digest, checked: c.digest }), { error: 'changed_by_other' })
})

test('#7403 只有擁有者能按；套兩次一樣、退得回去', { skip }, async () => {
  const { db, act } = await boot()
  assert.deepEqual(await act('explore_pull', { kind: 'products', key: 'p1' }, OPS), { error: 'no_permission' })
  await db.exec(runnable(mig)); await db.exec(runnable(down))
  assert.deepEqual(await act('explore_pull', { kind: 'products', key: 'p1' }), { error: 'no_permission' })
  await db.exec(runnable(mig))
  assert.equal((await act('explore_pull', { kind: 'products', key: 'p1' })).ok, true)
})
