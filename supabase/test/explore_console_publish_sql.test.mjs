import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { publishProblems, readExplore } from '../functions/_shared/explore_rules.mjs'

closeAtEnd()
const F = '20261225170000_explore_publish.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const OWNER = '11111111-1111-4111-8111-111111111111', OPS = '22222222-2222-4222-8222-222222222222'
const base = key => ({ title: `標題 ${key}`, url: `https://a.test.tw/${key}`, lang: 'zh-Hant', start: '2026-12-24' })
const good = key => ({ ...base(key), category: 'sweet', shop: '小店', price: 599.5, currency: 'TWD', affiliate: false })
const news = key => ({ ...base(key), category: 'ai', summary: '摘要', source: '來源', source_lang: 'zh-Hant', source_date: '' })
const ad = key => ({ ...base(key), shop: '咖啡店', sub: '說明', cta: '去看看' })
const NONE = { added: [], changed: [], removed: [] }

async function boot() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(x => x <= F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${OWNER}', 'a@x.y'), ('${OPS}', 'b@x.y');
    insert into relay.console_roles(user_id, role) values ('${OWNER}', 'owner'), ('${OPS}', 'ops');
    insert into relay.explore_categories(list, key, label, sort) values ('products', 'sweet', '甜點', 1), ('news', 'ai', 'AI 工具', 1)`)
  const act = async (action, args = {}, user = OWNER) => (await db.query('select public.asn_relay_console($1, $2, $3) r', [user, action, JSON.stringify(args)])).rows[0].r
  const rows = async sql => (await db.query(sql)).rows
  const seen = async (kind, key) => (await act('explore_get', { kind, key })).result.entries[0].updated_at
  const mark = async (kind, keys, status = 'listed') => act('explore_mark', { kind, status, items: await Promise.all([keys].flat().map(async key => ({ key, updated_at: await seen(kind, key) }))) })
  const put = async (kind, key, item) => { await act('explore_create', { kind, key, item }); return mark(kind, key) }
  const check = async () => (await act('explore_check')).result
  const publish = async (c, over = {}) => act('explore_publish', { live_rev: c.live_rev, digest: c.digest, checked: c.digest, ...over })
  const live = async () => (await rows('select public.asn_relay_explore_content() r'))[0].r
  return { db, act, rows, seen, mark, put, check, publish, live }
}

test('#7405 按發佈：只有要上架的進新的一版，App 讀得到，格式過得了嚴格檢查；計次的編號跟著換', { skip }, async () => {
  const { act, rows, put, check, publish, live } = await boot()
  await put('products', 'p1', good('p1')); await put('news', 'n1', news('n1')); await put('ads', 'a1', ad('a1'))
  await act('explore_create', { kind: 'products', key: 'p2', item: good('p2') })
  const c = await check()
  assert.deepEqual([c.live_rev, c.same, c.unmarked, publishProblems(c.doc)], [1, false, [], []])
  assert.deepEqual(c.changes, { news: { ...NONE, added: [{ key: 'n1', title: '標題 n1' }] }, products: { ...NONE, added: [{ key: 'p1', title: '標題 p1' }] }, ads: { ...NONE, added: [{ key: 'a1', title: '標題 a1' }] }, categories: true })
  assert.deepEqual((await live()).doc, null, '看改了什麼不會動到線上')
  const r = await publish(c)
  assert.equal(r.result.rev, 2)
  const v = await live()
  assert.equal(v.rev, 2)
  assert.deepEqual(v.doc.products, [{ ...good('p1'), key: 'p1' }])
  const app = readExplore(JSON.stringify(v.doc), { now: Date.parse('2026-12-25T04:00:00Z') })
  assert.deepEqual([app.ok, app.news.length, app.products.length, app.ad.key, app.dropped], [true, 1, 1, 'a1', []])
  assert.deepEqual(await rows('select key, kind from relay.explore_items order by key'), [{ key: 'a1', kind: 'ad' }, { key: 'n1', kind: 'news' }, { key: 'p1', kind: 'product' }])
})

test('#7405 發佈前先列出新增、修改、下架和分類有沒有變；發完就沒有要發的', { skip }, async () => {
  const { act, rows, seen, mark, put, check, publish } = await boot()
  for (const k of ['p1', 'p2', 'p3']) await put('products', k, good(k))
  await publish(await check())
  const same = await check()
  assert.deepEqual([same.same, same.changes.products, same.changes.categories], [true, NONE, false])
  assert.deepEqual(await publish(same), { error: 'nothing_to_publish' })
  await act('explore_update', { kind: 'products', key: 'p1', updated_at: await seen('products', 'p1'), item: { price: 1 } })
  await mark('products', 'p2', 'unlisted'); await put('products', 'p4', good('p4'))
  const c = await check()
  assert.deepEqual(c.changes.products, { added: [{ key: 'p4', title: '標題 p4' }], changed: [{ key: 'p1', title: '標題 p1' }], removed: [{ key: 'p2', title: '標題 p2' }] })
  await publish(c)
  const log = (await rows(`select user_id, target, before, after from relay.console_log where action = 'explore_publish' order by id`))
  assert.deepEqual(log.map(l => [l.user_id, ...l.target.split('/'), l.before.rev]), [[OWNER, 'release', '2', 1], [OWNER, 'release', '3', 2]])
  assert.deepEqual(log[1].after, { rev: 3, changes: c.changes })
  assert.equal((await rows('select 1 from relay.explore_releases')).length, 2, '舊的留著')
})

test('#7405 兩個人同時按只有一個成功；看過之後內容又被改，也要重新看', { skip }, async () => {
  const { act, seen, put, check, publish, live } = await boot()
  await put('products', 'p1', good('p1'))
  const mine = await check(), other = await check()
  assert.equal((await publish(mine)).ok, true)
  assert.deepEqual(await publish(other), { error: 'changed_by_other' })
  await act('explore_update', { kind: 'products', key: 'p1', updated_at: await seen('products', 'p1'), item: { title: '一' } })
  const c = await check()
  await act('explore_update', { kind: 'products', key: 'p1', updated_at: await seen('products', 'p1'), item: { title: '二' } })
  assert.deepEqual(await publish(c), { error: 'changed_by_other' })
  assert.equal((await live()).rev, 2)
})

test('#7405 沒有經過後台函式的檢查就發不出去；失敗時線上的內容、編號和計次清單都沒動', { skip }, async () => {
  const { act, rows, put, check, publish, live } = await boot()
  await put('products', 'p1', good('p1')); await publish(await check())
  await put('products', 'p2', good('p2'))
  const c = await check(), was = await live()
  for (const over of [{ checked: undefined }, { checked: 'x' }, { digest: 'x' }, { live_rev: 1 }, { live_rev: '2' }]) assert.deepEqual(await publish(c, over), { error: 'changed_by_other' }, JSON.stringify(over))
  assert.deepEqual(await act('explore_publish'), { error: 'changed_by_other' })
  assert.deepEqual(await live(), was)
  assert.deepEqual(await rows('select key from relay.explore_items'), [{ key: 'p1' }])
  assert.equal((await rows(`select 1 from relay.console_log where action = 'explore_publish'`)).length, 1)
})

test('#7405 太大一份不發', { skip }, async () => {
  const { db, put, check, publish, live } = await boot()
  await put('news', 'n1', news('n1'))
  await db.exec(`update relay.explore_news set summary = repeat('字', 100000)`)
  assert.deepEqual(await publish(await check()), { error: 'too_big' })
  assert.equal((await live()).rev, 1)
})

test('#7405 有分潤代號卻沒標「有分潤」列得出來', { skip }, async () => {
  const { db, put, check } = await boot()
  for (const k of ['p1', 'p2', 'p3']) await put('products', k, good(k))
  await db.exec(`update relay.explore_products set affiliate_code = 'abc' where key = 'p1'; update relay.explore_products set affiliate_network = 'shopee' where key = 'p2'; update relay.explore_products set affiliate_code = 'def', affiliate = true where key = 'p3'`)
  assert.deepEqual((await check()).unmarked, ['p1', 'p2'])
})

test('#7405 上架、下架可以一次好幾件；有一件被別人改過就全部不動；草稿不能直接下架', { skip }, async () => {
  const { act, rows, seen, mark } = await boot()
  for (const k of ['a', 'b', 'c']) await act('explore_create', { kind: 'products', key: k, item: good(k) })
  const status = async () => (await rows('select key, status from relay.explore_products order by key')).map(r => r.status)
  const r = await mark('products', ['b', 'a'])
  assert.deepEqual([r.result.entries.map(e => [e.item.key, e.status]), await status()], [[['a', 'listed'], ['b', 'listed']], ['listed', 'listed', 'draft']])
  const items = [{ key: 'a', updated_at: await seen('products', 'a') }, { key: 'b', updated_at: '2020-01-01' }]
  assert.deepEqual(await act('explore_mark', { kind: 'products', status: 'unlisted', items }), { error: 'changed_by_other' })
  assert.deepEqual(await mark('products', ['a', 'c'], 'unlisted'), { error: 'never_listed' })
  assert.deepEqual(await status(), ['listed', 'listed', 'draft'])
  for (const bad of [{ status: 'draft', items }, { status: 'listed', items: [] }, { status: 'listed' }, { status: 'listed', items: 'a' }, { status: 'listed', items: Array(101).fill(items[0]) }]) assert.deepEqual(await act('explore_mark', { kind: 'products', ...bad }), { error: 'bad_request' })
  const log = (await rows(`select target, before, after from relay.console_log where action = 'explore_mark'`))
  assert.deepEqual(log, [{ target: 'products/2', before: [{ key: 'a', status: 'draft' }, { key: 'b', status: 'draft' }], after: [{ key: 'a', status: 'listed' }, { key: 'b', status: 'listed' }] }])
})

test('#7405 只有擁有者能按；函式都不對外；套兩次一樣、退得回去', { skip }, async () => {
  const { db, act, rows } = await boot()
  for (const a of ['explore_mark', 'explore_check', 'explore_publish']) assert.deepEqual(await act(a, {}, OPS), { error: 'no_permission' })
  const open = await rows(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'relay' and (p.proname like 'explore_%' or p.proname like 'console_do_explore_%')
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute')) and p.prorettype <> 'trigger'::regtype`)
  assert.deepEqual(open, [])
  const count = async () => (await rows(`select count(*)::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'relay'`))[0].n
  const n = await count()
  await db.exec(runnable(mig)); assert.equal(await count(), n)
  await db.exec(runnable(down)); assert.equal(await count(), n - 10)
  assert.deepEqual(await act('explore_check'), { error: 'no_permission' })
  await db.exec(runnable(mig)); assert.equal(await count(), n)
})
