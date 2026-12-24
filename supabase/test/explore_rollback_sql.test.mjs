import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261225172000_explore_rollback.sql'
const mig = readMigration(F), down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const OWNER = '11111111-1111-4111-8111-111111111111', OPS = '22222222-2222-4222-8222-222222222222'
const good = key => ({ title: `標題 ${key}`, url: `https://a.test.tw/${key}`, lang: 'zh-Hant', start: '2026-12-24', category: 'sweet', shop: '小店', price: 5, currency: 'TWD', affiliate: false })

async function boot() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(x => x <= F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${OWNER}', 'a@x.y'), ('${OPS}', 'b@x.y'); insert into relay.console_roles(user_id, role) values ('${OWNER}', 'owner'), ('${OPS}', 'ops')`)
  const act = async (action, args = {}, user = OWNER) => (await db.query('select public.asn_relay_console($1, $2, $3) r', [user, action, JSON.stringify(args)])).rows[0].r
  const rows = async sql => (await db.query(sql)).rows
  const live = async () => (await rows('select public.asn_relay_explore_content() r'))[0].r.doc
  const seen = async key => (await act('explore_get', { kind: 'products', key })).result.entries[0].updated_at
  const mark = async (key, status = 'listed') => act('explore_mark', { kind: 'products', status, items: [{ key, updated_at: await seen(key) }] })
  const add = async key => { await act('explore_create', { kind: 'products', key, item: good(key) }); return mark(key) }
  const price = async (key, n) => act('explore_update', { kind: 'products', key, updated_at: await seen(key), item: { price: n } })
  const publish = async () => { const c = (await act('explore_check')).result; return act('explore_publish', { live_rev: c.live_rev, digest: c.digest, checked: c.digest }) }
  const check = async rev => (await act('explore_rollback_check', { rev })).result
  return { db, act, rows, live, mark, add, price, publish, check }
}

test('#7407 退回：線上跟那一版一樣，編號往上加，紀錄寫明退回哪一版；計次的編號跟著換', { skip }, async () => {
  const { act, rows, live, add, price, publish, check } = await boot()
  await add('p1'); await publish()
  const v2 = await live()
  await price('p1', 99); await add('p2'); await publish()
  const c = await check(2)
  assert.deepEqual([c.live_rev, c.rev, c.same, c.back, c.doc], [3, 2, false, [], v2])
  assert.deepEqual(c.changes.products, { added: [], changed: [{ key: 'p1', title: '標題 p1' }], removed: [{ key: 'p2', title: '標題 p2' }] })
  const r = await act('explore_rollback', { rev: 2, live_rev: 3 })
  assert.deepEqual([r.result.rev, r.result.from_rev], [4, 2])
  assert.deepEqual(await live(), { ...v2, rev: 4, published_at: r.result.published_at })
  assert.deepEqual(await rows('select key from relay.explore_items'), [{ key: 'p1' }])
  const [log] = await rows(`select user_id, target, before, after from relay.console_log where action = 'explore_rollback'`)
  assert.deepEqual([log.user_id, ...log.target.split('/'), log.before, log.after.rev, log.after.from_rev, log.after.changes], [OWNER, 'release', '4', { rev: 3 }, 4, 2, c.changes])
})

test('#7407 那一版裡有後來下架的東西：先列出來，沒有一件一件確認就不退', { skip }, async () => {
  const { act, live, add, mark, publish, check } = await boot()
  for (const k of ['p1', 'p2', 'p3', 'p4']) await add(k)
  await publish()
  await act('explore_pull', { kind: 'products', key: 'p1' })
  await mark('p2', 'unlisted'); await publish()
  const c = await check(2)
  assert.deepEqual(c.back, [{ target: 'products/p1', title: '標題 p1', pulled: true }, { target: 'products/p2', title: '標題 p2', pulled: false }])
  for (const back of [undefined, [], ['products/p1'], 'products/p1', { a: 1 }, null]) assert.deepEqual(await act('explore_rollback', { rev: 2, live_rev: 4, back }), { error: 'needs_confirm' }, JSON.stringify(back))
  assert.equal((await live()).rev, 4)
  assert.equal((await act('explore_rollback', { rev: 2, live_rev: 4, back: ['products/p2', 'products/p1'] })).result.rev, 5)
  assert.deepEqual((await live()).products.map(x => x.key).sort(), ['p1', 'p2', 'p3', 'p4'])
})

test('#7407 緊急下架之後又重新標了上架、還沒發佈：照樣先問', { skip }, async () => {
  const { act, add, mark, publish, check } = await boot()
  await add('p1'); await add('p2'); await publish()
  await act('explore_pull', { kind: 'products', key: 'p1' }); await mark('p1')
  assert.deepEqual(await act('explore_rollback', { rev: 2, live_rev: 3 }), { error: 'needs_confirm' })
  assert.deepEqual((await check(2)).back.map(b => b.target), ['products/p1'])
})

test('#7407 看過之後線上又換過、那一版不存在、跟線上一樣：都不退', { skip }, async () => {
  const { act, live, add, price, publish } = await boot()
  await add('p1'); await publish(); await price('p1', 9); await publish()
  assert.deepEqual(await act('explore_rollback', { rev: 2, live_rev: 2 }), { error: 'changed_by_other' })
  assert.deepEqual(await act('explore_rollback', { rev: 2 }), { error: 'changed_by_other' })
  assert.deepEqual(await act('explore_rollback', { rev: 3, live_rev: 3 }), { error: 'nothing_to_publish' })
  for (const a of ['explore_rollback', 'explore_rollback_check']) {
    for (const rev of [1, 9]) assert.deepEqual(await act(a, { rev, live_rev: 3 }), { error: 'not_found' })
    for (const rev of [undefined, 'x', -1, 1.5, null]) assert.deepEqual(await act(a, { rev, live_rev: 3 }), { error: 'bad_request' })
  }
  assert.equal((await live()).rev, 3)
})

test('#7407 發佈紀錄：編號、時間、誰、怎麼來的、改了哪些；一頁二十筆往前翻', { skip }, async () => {
  const { db, act, add, price, publish } = await boot()
  await db.exec(`insert into relay.tenants(owner_user, owner_name) values ('${OWNER}', '小明')`)
  await add('p1'); await add('p2'); await publish()
  await act('explore_pull', { kind: 'products', key: 'p2' })
  await act('explore_rollback', { rev: 2, live_rev: 3, back: ['products/p2'] })
  let r = (await act('explore_releases')).result
  assert.deepEqual([r.live_rev, r.has_more], [4, false])
  assert.deepEqual(r.releases.map(x => [x.rev, x.action, x.name, x.user_id, x.from_rev]), [[4, 'explore_rollback', '小明', OWNER, 2], [3, 'explore_pull', '小明', OWNER, null], [2, 'explore_publish', '小明', OWNER, null]])
  assert.deepEqual(r.releases.map(x => ['added', 'changed', 'removed'].map(k => x.changes.products[k].length)), [[1, 0, 0], [0, 0, 1], [2, 0, 0]])
  assert.ok(r.releases.every(x => !Number.isNaN(Date.parse(x.published_at))))
  for (let i = 0; i < 20; i++) { await price('p1', 100 + i); await publish() }
  r = (await act('explore_releases')).result
  assert.deepEqual([r.releases.length, r.releases[0].rev, r.releases.at(-1).rev, r.has_more], [20, 24, 5, true])
  assert.equal(r.releases.at(-1).changes.products.changed.length, 1, '一頁的最後一筆也是跟前一版比')
  r = (await act('explore_releases', { before_rev: 5 })).result
  assert.deepEqual([r.releases.map(x => x.rev), r.has_more], [[4, 3, 2], false])
  assert.deepEqual(await act('explore_releases', { before_rev: 'x' }), { error: 'bad_request' })
})

test('#7407 發佈過的版本改不了也刪不掉；只有擁有者能看、能退；套兩次一樣、退得回去', { skip }, async () => {
  const { db, act, add, publish } = await boot()
  await add('p1'); await publish()
  for (const sql of ['delete from relay.explore_releases', `update relay.explore_releases set published_at = now()`, 'truncate relay.explore_releases']) await assert.rejects(db.exec(sql), /append only/)
  for (const a of ['explore_releases', 'explore_rollback_check', 'explore_rollback']) assert.deepEqual(await act(a, { rev: 2 }, OPS), { error: 'no_permission' })
  await db.exec(runnable(mig)); await db.exec(runnable(down))
  assert.deepEqual(await act('explore_releases'), { error: 'no_permission' })
  assert.equal((await act('explore_check')).ok, true)
  await db.exec(runnable(mig))
  assert.equal((await act('explore_releases')).result.releases.length, 1)
})
