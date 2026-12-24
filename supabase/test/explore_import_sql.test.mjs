import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { buildContent, publishSql } from '../tools/explore_content.mjs'
import { publishProblems } from '../functions/_shared/explore_rules.mjs'

closeAtEnd()
const F = '20261225174000_explore_import.sql'
const mig = readMigration(F), down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const OWNER = '11111111-1111-4111-8111-111111111111', OPS = '22222222-2222-4222-8222-222222222222'
const seen = { checked_by: '小明', checked_on: '2026-12-24', note: '給看稿的人' }
const base = key => ({ key, title: `標題 ${key}`, url: `https://a.test.tw/${key}`, lang: 'zh-Hant', start: '2026-12-24', ...seen })
const DRAFT = {
  version: 1, news_categories: [{ key: 'learn', label: '學習', sub: '新手' }, { key: 'ai', label: 'AI 工具' }], product_categories: [{ key: 'food', label: '食品' }],
  news: ['n3', 'n1', 'n2'].map(key => ({ ...base(key), end: '', image: '', category: 'ai', summary: '摘要', points: ['一', '二'], source: '來源', source_lang: 'en', source_date: '', platforms: ['desktop'] })),
  products: [{ ...base('p1'), end: '2026-12-31T18:00+08:00', category: 'food', shop: '小店', price: 599.5, currency: 'TWD', affiliate: true }],
  ads: [{ ...base('a1'), shop: '咖啡店', sub: '說明', cta: '去看看' }],
}

async function boot({ publish = true } = {}) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(x => x <= F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${OWNER}', 'a@x.y'), ('${OPS}', 'b@x.y'); insert into relay.console_roles(user_id, role) values ('${OWNER}', 'owner'), ('${OPS}', 'ops')`)
  const act = async (action, args = {}, user = OWNER) => (await db.query('select public.asn_relay_console($1, $2, $3) r', [user, action, JSON.stringify(args)])).rows[0].r
  const rows = async sql => (await db.query(sql)).rows
  const live = async () => (await rows('select public.asn_relay_explore_content() r'))[0].r.doc
  if (publish) {
    const { doc, problems } = buildContent(DRAFT, { live: { rev: 1 } })
    assert.deepEqual(problems, [])
    await db.exec(publishSql(doc))
  }
  return { db, act, rows, live }
}

test('#7411 用指令發的那一份搬進後台：順序、分類、每個欄位都一樣，後台要發的跟線上沒有差別', { skip }, async () => {
  const { act, rows, live } = await boot()
  const was = await live()
  const r = await act('explore_import')
  assert.deepEqual(r.result, { rev: 2, added: { news: 3, products: 1, ads: 1 }, categories: 3, kept: 0, samples: 0, same: true })
  assert.deepEqual(await live(), was, '搬的時候線上不動')
  const c = (await act('explore_check')).result
  assert.deepEqual([c.same, c.doc.news.map(x => x.key), publishProblems(c.doc)], [true, ['n3', 'n1', 'n2'], []])
  assert.deepEqual((await rows(`select user_id, target from relay.console_log`)).map(l => [l.user_id, ...l.target.split('/')]), [[OWNER, 'release', '2']])
})

test('#7411 再搬一次不會變兩份，也不會蓋掉後台已經改過的', { skip }, async () => {
  const { act, live } = await boot()
  await act('explore_import')
  const [e] = (await act('explore_get', { kind: 'news', key: 'n1' })).result.entries
  await act('explore_update', { kind: 'news', key: 'n1', updated_at: e.updated_at, item: { title: '後台改過' } })
  assert.deepEqual((await act('explore_import')).result, { rev: 2, added: { news: 0, products: 0, ads: 0 }, categories: 0, kept: 5, samples: 0, same: false })
  const c = (await act('explore_check')).result
  assert.deepEqual(c.changes.news, { added: [], changed: [{ key: 'n1', title: '後台改過' }], removed: [] })
  assert.equal((await act('explore_publish', { live_rev: c.live_rev, digest: c.digest, checked: c.digest })).result.rev, 3)
  assert.deepEqual((await live()).news.map(x => x.title), ['標題 n3', '後台改過', '標題 n2'])
})

test('#7411 範例不搬；線上還是空的就說沒有東西', { skip }, async () => {
  const a = await boot({ publish: false })
  assert.deepEqual(await a.act('explore_import'), { error: 'nothing_live' })
  const { doc } = buildContent(DRAFT, { live: { rev: 1 } })
  await a.db.exec(publishSql({ ...doc, products: [...doc.products, { ...doc.products[0], key: 'p9', sample: true }], ads: [{ ...doc.ads[0], sample: false }] }))
  const r = (await a.act('explore_import')).result
  assert.deepEqual([r.added.products, r.added.ads, r.samples], [1, 1, 1])
  assert.deepEqual((await a.rows('select key, status from relay.explore_products')), [{ key: 'p1', status: 'listed' }])
})

test('#7411 有一筆搬不進去就全部不搬；只有擁有者能按；退得回去', { skip }, async () => {
  const { db, act, rows } = await boot({ publish: false })
  const { doc } = buildContent(DRAFT, { live: { rev: 1 } })
  await db.exec(publishSql({ ...doc, ads: [{ ...doc.ads[0], budget: 5 }] }))
  assert.deepEqual(await act('explore_import'), { error: 'bad_field' })
  assert.deepEqual([(await rows('select 1 from relay.explore_news')).length, (await rows('select 1 from relay.explore_categories')).length], [0, 0])
  assert.deepEqual(await act('explore_import', {}, OPS), { error: 'no_permission' })
  await db.exec(runnable(mig)); await db.exec(runnable(down))
  assert.deepEqual(await act('explore_import'), { error: 'no_permission' })
  await db.exec(runnable(mig))
})
