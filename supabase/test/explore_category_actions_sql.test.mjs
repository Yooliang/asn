import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { publishProblems } from '../../app/ui/lib/explore/explore-content.mjs'

closeAtEnd()
const F = '20261225163000_explore_category_actions.sql'
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const OWNER = '11111111-1111-4111-8111-111111111111', PLAIN = '22222222-2222-4222-8222-222222222222'

async function boot() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles().filter(x => x <= F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${OWNER}', 'a@x.y'), ('${PLAIN}', 'b@x.y'); insert into relay.console_roles(user_id, role) values ('${OWNER}', 'owner')`)
  const act = async (action, args = {}, user = OWNER) => (await db.query('select public.asn_relay_console($1, $2, $3) r', [user, action, JSON.stringify({ list: 'products', ...args })])).rows[0].r
  const logs = async () => (await db.query('select action, target, before, after from relay.console_log order by id')).rows
  const cats = async (list = 'products') => (await act('explore_cats', { list })).result.entries
  const one = async key => (await cats()).find(c => c.key === key)
  return { db, act, logs, cats, one }
}

test('#7399 新增：排在最後，沒給代號就產一個；消息和商品各排各的', { skip }, async () => {
  const { act, logs, cats } = await boot()
  assert.deepEqual((await act('explore_cat_add', { key: 'sweet', label: ' 甜點 ', sub: '好吃的' })).result.entries.map(({ updated_at: _, ...c }) => c), [{ key: 'sweet', label: '甜點', sub: '好吃的', active: true, used: 0 }])
  const r = await act('explore_cat_add', { label: '生活' })
  assert.match(r.result.entries[1].key, /^c-[0-9a-f]{12}$/)
  await act('explore_cat_add', { list: 'news', key: 'sweet', label: '甜點' })
  assert.deepEqual([(await cats()).map(c => c.label), (await cats('news')).length], [['甜點', '生活'], 1])
  assert.deepEqual(await act('explore_cat_add', { key: 'sweet', label: '再一個' }), { error: 'key_taken' })
  assert.deepEqual((await logs()).map(l => [l.target, l.before, l.after.label])[0], ['cats/products/sweet', null, '甜點'])
  assert.equal((await logs()).length, 3)
})

test('#7399 名稱不對不收：收得下的一定過得了內容檔的檢查', { skip }, async () => {
  const { act, cats } = await boot()
  const doc = c => ({ version: 1, rev: 1, published_at: '2026-12-25T00:00:00Z', news_categories: [], product_categories: [c], news: [], products: [], ads: [] })
  for (const [args, error] of [[{ label: '一二三四五六七八九十一二', sub: '一'.repeat(24) }, null], [{ label: '一二三四五六七八九十一二三' }, 'bad_label'], [{ label: '  ' }, 'bad_label'], [{}, 'bad_label'], [{ label: 5 }, 'bad_label'], [{ label: '兩\n行' }, 'bad_label'], [{ label: '好', sub: '一'.repeat(25) }, 'bad_sub'], [{ label: '好', sub: 3 }, 'bad_sub'], [{ label: '好', key: '大寫' }, 'bad_key'], [{ label: '好', list: 'ads' }, 'bad_request']]) {
    const r = await act('explore_cat_add', { key: 'k', ...args })
    assert.equal(r.error ?? null, error, JSON.stringify(args))
    if (error !== 'bad_request') assert.equal(publishProblems(doc({ key: 'k', ...args })).length === 0, error === null, JSON.stringify(args))
  }
  assert.equal((await cats()).length, 1)
})

test('#7399 改名、停用：代號不變，底下的商品不用動；別人改過會說', { skip }, async () => {
  const { db, act, logs, one } = await boot()
  await act('explore_cat_add', { key: 'sweet', label: '甜點', sub: '說明' })
  await db.exec(`insert into relay.explore_products(key, category) values ('a', 'sweet'), ('b', 'sweet'); insert into relay.explore_news(key, category) values ('n', 'sweet')`)
  const seen = await one('sweet')
  assert.equal(seen.used, 2)
  await act('explore_cat_edit', { key: 'sweet', updated_at: seen.updated_at, label: '點心' })
  const now = await one('sweet')
  assert.deepEqual([now.label, now.sub, now.used, now.active], ['點心', '說明', 2, true])
  for (const updated_at of [seen.updated_at, undefined]) assert.deepEqual(await act('explore_cat_edit', { key: 'sweet', updated_at, label: '蓋掉' }), { error: 'changed_by_other' })
  await act('explore_cat_edit', { key: 'sweet', updated_at: now.updated_at, active: false, sub: null })
  const off = await one('sweet')
  assert.deepEqual([off.active, off.sub, off.label], [false, null, '點心'])
  assert.deepEqual((await act('explore_get', { kind: 'products', key: 'a' })).result.cats.products, [])
  assert.deepEqual((await logs()).map(l => [l.before?.label ?? null, l.after.label, l.after.active]), [[null, '甜點', true], ['甜點', '點心', true], ['點心', '點心', false]])
  assert.deepEqual(await act('explore_cat_edit', { key: 'zz', label: '好' }), { error: 'not_found' })
  assert.deepEqual(await act('explore_cat_edit', { key: 'sweet', updated_at: off.updated_at, active: 'yes' }), { error: 'bad_request' })
})

test('#7399 排順序：要給完整的一份；中途有人新增或刪掉就請他重新看過', { skip }, async () => {
  const { act, logs, cats } = await boot()
  for (const key of ['a', 'b', 'c']) await act('explore_cat_add', { key, label: key })
  const order = async () => (await cats()).map(c => c.key).join('')
  assert.equal((await act('explore_cat_order', { keys: ['c', 'a', 'b'] })).ok, true)
  assert.equal(await order(), 'cab')
  const last = (await logs()).at(-1)
  assert.deepEqual([last.target, last.before, last.after], ['cats/products', ['a', 'b', 'c'], ['c', 'a', 'b']])
  for (const keys of [['a', 'b'], ['a', 'b', 'b'], ['a', 'b', 'c', 'd'], ['a', 'b', 'x']]) assert.deepEqual(await act('explore_cat_order', { keys }), { error: 'changed_by_other' }, keys.join())
  assert.deepEqual(await act('explore_cat_order', { keys: 'abc' }), { error: 'bad_request' })
  await act('explore_cat_add', { key: 'd', label: 'd' })
  assert.equal(await order(), 'cabd')
})

test('#7399 刪除：底下還有東西刪不掉，搬走就刪得掉', { skip }, async () => {
  const { db, act, logs, one, cats } = await boot()
  await act('explore_cat_add', { key: 'sweet', label: '甜點' })
  await db.exec(`insert into relay.explore_products(key, category) values ('a', 'sweet')`)
  const c = await one('sweet')
  assert.deepEqual([await act('explore_cat_delete', { key: 'sweet', updated_at: c.updated_at }), c.used], [{ error: 'in_use' }, 1])
  await db.exec(`update relay.explore_products set category = 'life'`)
  assert.equal((await act('explore_cat_delete', { key: 'sweet', updated_at: c.updated_at })).ok, true)
  assert.deepEqual([await cats(), (await logs()).at(-1).before.label, (await logs()).at(-1).after], [[], '甜點', null])
})

test('#7399 每一組最多十二個用得到的；停用的不算', { skip }, async () => {
  const { act, one, cats } = await boot()
  for (let i = 0; i < 12; i++) assert.equal((await act('explore_cat_add', { key: 'k' + i, label: 'k' + i })).ok, true)
  assert.deepEqual(await act('explore_cat_add', { key: 'more', label: '多的' }), { error: 'too_many' })
  assert.equal((await cats()).length, 12)
  await act('explore_cat_edit', { key: 'k0', updated_at: (await one('k0')).updated_at, active: false })
  assert.equal((await act('explore_cat_add', { key: 'more', label: '多的' })).ok, true)
  assert.deepEqual(await act('explore_cat_edit', { key: 'k0', updated_at: (await one('k0')).updated_at, active: true }), { error: 'too_many' })
})

test('#7399 沒有角色的人一個都做不了；退回只拿掉動作，分類留著', { skip }, async () => {
  const { db, act, cats, logs } = await boot()
  await act('explore_cat_add', { key: 'a', label: 'a' })
  const n = (await logs()).length
  for (const action of ['explore_cats', 'explore_cat_add', 'explore_cat_edit', 'explore_cat_order', 'explore_cat_delete']) assert.deepEqual(await act(action, { key: 'a', label: 'x', keys: ['a'] }, PLAIN), { error: 'no_permission' }, action)
  assert.deepEqual([(await cats()).length, (await logs()).length], [1, n])
  await db.exec(down)
  assert.deepEqual(await act('explore_cats'), { error: 'no_permission' })
  assert.equal((await db.query(`select 1 from pg_proc where proname like '%explore_cat\\_%'`)).rows.length, 0)
  assert.equal((await db.query('select 1 from relay.explore_categories')).rows.length, 1)
})
