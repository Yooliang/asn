import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261225180000_explore_affiliate.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const OWNER = '11111111-1111-4111-8111-111111111111'
const LINK = 'https://s.shopee.test/abc', PLAIN = 'https://shop.example.com/a'

async function boot(upto = files.filter(x => x <= F)) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of upto) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${OWNER}', 'a@x.y'); insert into relay.console_roles(user_id, role) values ('${OWNER}', 'owner')`)
  const act = async (action, args = {}) => (await db.query('select public.asn_relay_console($1, $2, $3) r', [OWNER, action, JSON.stringify({ kind: 'products', ...args })])).rows[0].r
  const one = async (action, args) => { const r = await act(action, args); assert.equal(r.ok, true, JSON.stringify(r)); return r.result.entries[0] }
  const edit = async (key, args) => { const { updated_at } = await one('explore_get', { key }); return act('explore_update', { key, updated_at, ...args }) }
  return { db, act, one, edit }
}

test('#7418 每件商品一建好就有自己的代號，只有英數；改名、換分類、換連結代號都不變', { skip }, async () => {
  const { db, one, edit } = await boot()
  const codes = new Set()
  for (let i = 0; i < 30; i++) codes.add((await one('explore_create', { key: 'p' + i })).affiliate_code)
  assert.equal(codes.size, 30)
  for (const c of codes) assert.match(c, /^[a-z0-9]{10}$/)
  const before = (await one('explore_get', { key: 'p0' })).affiliate_code
  await edit('p0', { item: { title: '新名字', category: 'life', url: PLAIN }, affiliate_network: 'shopee' })
  assert.equal((await one('explore_get', { key: 'p0' })).affiliate_code, before)
  await assert.rejects(db.exec(`update relay.explore_products set affiliate_code = 'mine' where key = 'p0'`), /code_fixed/)
  await assert.rejects(db.exec(`update relay.explore_products set affiliate_code = null where key = 'p0'`), /code_fixed/)
})

test('#7418 選了平台，「有沒有分潤」就跟著平台走，不會標錯；沒有這個平台、不是商品都不收', { skip }, async () => {
  const { act, one, edit } = await boot()
  assert.deepEqual((await act('explore_networks')).result.networks, [{ key: 'shopee', label: '蝦皮', pays: true }, { key: 'none', label: '沒有分潤', pays: false }])
  const a = await one('explore_create', { key: 'a', item: { affiliate: false }, affiliate_network: 'shopee' })
  assert.deepEqual([a.affiliate_network, a.item.affiliate], ['shopee', true])
  assert.equal((await edit('a', { item: { affiliate: false } })).result.entries[0].item.affiliate, true)
  assert.equal((await edit('a', { affiliate_network: 'none' })).result.entries[0].item.affiliate, false)
  assert.equal((await edit('a', { affiliate_network: null })).result.entries[0].affiliate_network, null)
  assert.deepEqual(await edit('a', { affiliate_network: 'momo' }), { error: 'bad_network' })
  assert.deepEqual(await act('explore_create', { kind: 'ads', affiliate_network: 'shopee' }), { error: 'bad_network' })
  assert.equal((await act('explore_list', { kind: 'ads' })).result.total, 0)
})

test('#7418 別件商品用過的分潤連結會被擋；沒有分潤的一般連結可以重複', { skip }, async () => {
  const { act, one, edit } = await boot()
  await one('explore_create', { key: 'a', item: { url: LINK }, affiliate_network: 'shopee' })
  assert.deepEqual(await act('explore_create', { key: 'b', item: { url: LINK }, affiliate_network: 'shopee' }), { error: 'link_taken' })
  assert.deepEqual(await act('explore_create', { key: 'b', item: { url: LINK } }), { error: 'link_taken' })
  assert.equal((await act('explore_list')).result.total, 1)
  await one('explore_create', { key: 'b', item: { url: PLAIN } })
  await one('explore_create', { key: 'c', item: { url: PLAIN }, affiliate_network: 'none' })
  assert.deepEqual(await edit('b', { affiliate_network: 'shopee' }), { error: 'link_taken' })
  assert.deepEqual(await edit('b', { item: { url: LINK } }), { error: 'link_taken' })
  assert.equal((await edit('a', { item: { title: '自己再存一次', url: LINK } })).ok, true)
})

test('#7418 複製有分潤的商品：新代號，連結不跟著走', { skip }, async () => {
  const { one } = await boot()
  const a = await one('explore_create', { key: 'a', item: { title: '禮盒', url: LINK }, affiliate_network: 'shopee' })
  const c = await one('explore_copy', { key: 'a' })
  assert.deepEqual([c.item.title, c.item.url, c.affiliate_network, c.affiliate_code === a.affiliate_code], ['禮盒', undefined, null, false])
  await one('explore_create', { key: 'b', item: { url: PLAIN }, affiliate_network: 'none' })
  assert.equal((await one('explore_copy', { key: 'b' })).item.url, PLAIN)
})

test('#7418 發佈前的檢查：每件都有代號不算錯；標了有分潤卻沒選平台會列出來', { skip }, async () => {
  const { db, act, one } = await boot()
  await one('explore_create', { key: 'ok', item: { url: LINK }, affiliate_network: 'shopee' })
  await one('explore_create', { key: 'free', item: { affiliate: false } })
  await one('explore_create', { key: 'unsure', item: { affiliate: true } })
  await one('explore_create', { key: 'draft', item: { affiliate: true } })
  await db.exec(`update relay.explore_products set status = 'listed' where key <> 'draft'`)
  const r = (await act('explore_check')).result
  assert.deepEqual([r.unmarked, r.no_network], [[], ['unsure']])
  assert.ok(r.doc.products.every(p => !('affiliate_code' in p) && !('affiliate_network' in p)))
})

test('#7418 加一家新平台只加一列資料；以前建的商品補得到代號；退回後照常能編輯', { skip }, async () => {
  const { db, act, one } = await boot(files.filter(x => x < F))
  await db.exec(`insert into relay.explore_products(key, title) values ('old', '舊的')`)
  assert.equal((await one('explore_get', { key: 'old' })).affiliate_code, null)
  await db.exec(mig)
  assert.match((await one('explore_get', { key: 'old' })).affiliate_code, /^[a-z0-9]{10}$/)
  await db.exec(`insert into relay.affiliate_networks(key, label, pays) values ('momo', 'momo', true)`)
  assert.equal((await one('explore_create', { key: 'm', affiliate_network: 'momo' })).item.affiliate, true)
  await db.exec(down)
  assert.equal((await one('explore_create', { key: 'after', item: { title: '好' } })).affiliate_code, null)
  assert.equal((await one('explore_get', { key: 'm' })).affiliate_network, 'momo')
  assert.deepEqual(await act('explore_networks'), { error: 'no_permission' })
  assert.equal('no_network' in (await act('explore_check')).result, false)
  await db.exec(mig.replace("(key) do nothing", "(key) do nothing; insert into relay.affiliate_networks (key, label, pays) values ('momo', 'momo', true)"))
  assert.equal((await one('explore_get', { key: 'm' })).affiliate_network, 'momo')
})
