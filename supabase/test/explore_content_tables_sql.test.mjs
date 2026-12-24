import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { itemProblems, publishProblems } from '../../app/ui/lib/explore/explore-content.mjs'

closeAtEnd()
const F = '20261225160000_explore_content_tables.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const ITEM_TABLES = { news: 'explore_news', products: 'explore_products', ads: 'explore_ads' }
const TABLES = ['explore_categories', ...Object.values(ITEM_TABLES)]
const OWN = ['status', 'created_at', 'updated_at']
const OWN_PRODUCT = ['affiliate_network', 'affiliate_code']
const OWN_CATEGORY = ['list', 'sort', 'active', 'created_at', 'updated_at']

const base = { key: 'k1', title: '標題', url: 'https://example.com/a', lang: 'zh-Hant', start: '2026-12-24', end: '2027-01-31', image: '/explore/img/a.webp', platforms: ['phone'] }
const FULL = {
  news: { ...base, category: 'c', summary: '摘要', points: ['一'], source: '來源', source_lang: 'zh-Hant', source_date: '' },
  products: { ...base, category: 'c', shop: '店', price: 1, currency: 'TWD', affiliate: true },
  ads: { ...base, shop: '店', sub: '副標', cta: '看' },
}
const cats = { news: [{ key: 'c', label: '分類' }], products: [{ key: 'c', label: '分類' }] }
const watched = (value, seen) => new Proxy(value, { get: (t, k) => { if (typeof k === 'string' && k !== 'toJSON') seen.add(k); return t[k] } })

async function boot(upto = files) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of upto) await db.exec(runnable(readMigration(f)))
  return db
}
const rows = async (db, sql, args) => (await db.query(sql, args)).rows
const columns = async (db, t) => (await rows(db, `select column_name as c from information_schema.columns where table_schema = 'relay' and table_name = $1`, [t])).map(r => r.c)
const add = (db, table, key, status = 'draft') => db.query(`insert into relay.${table}(key, status) values ($1, $2)`, [key, status])

test('#7396 商品、消息、廣告的欄位跟內容檔的檢查讀的一模一樣，只多後台自己用的', { skip }, async () => {
  const db = await boot()
  for (const [kind, table] of Object.entries(ITEM_TABLES)) {
    const seen = new Set()
    assert.deepEqual(itemProblems(kind, watched(FULL[kind], seen), cats), [], kind)
    const own = kind === 'products' ? [...OWN, ...OWN_PRODUCT] : OWN
    assert.deepEqual((await columns(db, table)).sort(), [...seen, ...own].sort(), kind)
  }
})

test('#7396 分類的欄位跟內容檔一樣，消息和商品各一組', { skip }, async () => {
  const seen = new Set()
  const one = watched({ key: 'c', label: '分類', sub: '說明' }, seen)
  assert.deepEqual(publishProblems({ version: 1, rev: 1, published_at: '2026-12-25T00:00:00Z', news_categories: [one], product_categories: [], news: [], products: [], ads: [] }), [])
  const db = await boot()
  assert.deepEqual((await columns(db, 'explore_categories')).sort(), [...seen, ...OWN_CATEGORY].sort())
  await db.exec(`insert into relay.explore_categories(list, key) values ('news', 'ai'), ('products', 'ai')`)
  await assert.rejects(db.exec(`insert into relay.explore_categories(list, key) values ('ads', 'ai')`), /check constraint/)
  await assert.rejects(db.exec(`insert into relay.explore_categories(list, key) values ('news', 'ai')`), /duplicate key/)
  await assert.rejects(db.exec(`update relay.explore_categories set key = 'b' where list = 'news'`), /key_fixed/)
})

test('#7396 草稿只要有編號就存得進去；填滿的一筆讀出來一字不差', { skip }, async () => {
  const db = await boot()
  for (const [kind, table] of Object.entries(ITEM_TABLES)) {
    await add(db, table, 'only-' + kind)
    const full = { ...FULL[kind], key: 'full-' + kind }
    await db.query(`insert into relay.${table} select (jsonb_populate_record(null::relay.${table}, $1::jsonb || '{"status":"draft","created_at":"2026-12-25T00:00:00Z","updated_at":"2026-12-25T00:00:00Z"}')).*`, [JSON.stringify(full)])
    const [{ j }] = await rows(db, `select to_jsonb(x) as j from relay.${table} x where key = $1`, [full.key])
    for (const k of [...OWN, ...OWN_PRODUCT]) delete j[k]
    assert.deepEqual(j, full, kind)
  }
  await assert.rejects(add(db, 'explore_news', '大寫 A'), /check constraint/)
  await assert.rejects(add(db, 'explore_news', 'x', '過期'), /check constraint/)
})

test('#7396 編號三種內容共用一組、建立後不能改；分潤代號不重複', { skip }, async () => {
  const db = await boot()
  for (const mine of Object.values(ITEM_TABLES)) {
    const key = 'of-' + mine.slice(8)
    await add(db, mine, key)
    for (const table of Object.values(ITEM_TABLES)) await assert.rejects(add(db, table, key), /key_taken/, `${mine} → ${table}`)
    await assert.rejects(db.exec(`update relay.${mine} set key = 'other'`), /key_fixed/, mine)
  }
  await db.exec(`insert into relay.explore_products(key, affiliate_network, affiliate_code) values ('p1', 'shopee', 'a1b2')`)
  await assert.rejects(db.exec(`insert into relay.explore_products(key, affiliate_code) values ('p2', 'a1b2')`), /duplicate key/)
})

test('#7396 上架過的退不回草稿也刪不掉，草稿刪得掉；改了就換修改時間', { skip }, async () => {
  const db = await boot()
  for (const table of Object.values(ITEM_TABLES)) {
    await add(db, table, 'a-' + table.slice(8))
    const [{ t }] = await rows(db, `select updated_at::text as t from relay.${table}`)
    await db.exec(`update relay.${table} set title = '新'`)
    assert.notEqual((await rows(db, `select updated_at::text as t from relay.${table}`))[0].t, t, table)
    await db.exec(`update relay.${table} set status = 'listed'; update relay.${table} set status = 'unlisted'`)
    await assert.rejects(db.exec(`update relay.${table} set status = 'draft'`), /was_listed/, table)
    await assert.rejects(db.exec(`delete from relay.${table}`), /was_listed/, table)
    await add(db, table, 'b-' + table.slice(8))
    await db.exec(`delete from relay.${table} where status = 'draft'`)
    assert.equal((await rows(db, `select 1 from relay.${table}`)).length, 1, table)
  }
})

test('#7396 外面用公開金鑰讀不到也寫不進，後台函式以外也不行', { skip }, async () => {
  const db = await boot()
  for (const t of TABLES) {
    assert.equal((await rows(db, `select relrowsecurity as x from pg_class where oid = 'relay.${t}'::regclass`))[0].x, true, t)
    for (const role of ['anon', 'authenticated', 'service_role'])
      assert.equal((await rows(db, `select has_table_privilege('${role}', 'relay.${t}', 'select,insert,update,delete,truncate') as x`))[0].x, false, role + ' ' + t)
  }
})

const snapshot = db => rows(db, `select 'c ' || table_name || '.' || column_name || ' ' || data_type as k from information_schema.columns where table_schema in ('relay', 'public')
  union all select 'f ' || p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('relay', 'public')
  union all select 't ' || tgname || ' ' || tgrelid::regclass::text from pg_trigger where not tgisinternal
  union all select 'i ' || indexname from pg_indexes where schemaname in ('relay', 'public') order by 1`)

test('#7396 套上再退回，資料庫跟原本一樣；裡面還有內容時不肯退', { skip }, async () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  const db = await boot(files.filter(f => f < F))
  const before = await snapshot(db)
  await db.exec(mig)
  assert.notDeepEqual(await snapshot(db), before)
  await add(db, 'explore_ads', 'keep')
  await assert.rejects(db.exec(down), /still hold content/)
  await db.exec('rollback')
  assert.equal((await rows(db, 'select 1 from relay.explore_ads')).length, 1)
  await db.exec('delete from relay.explore_ads')
  await db.exec(down)
  assert.deepEqual(await snapshot(db), before)
})
