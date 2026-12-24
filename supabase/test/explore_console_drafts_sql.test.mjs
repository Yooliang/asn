import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261225161000_explore_console_drafts.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const OWNER = '11111111-1111-4111-8111-111111111111', PLAIN = '22222222-2222-4222-8222-222222222222'
const KINDS = ['news', 'products', 'ads']
const ACTIONS = ['explore_list', 'explore_get', 'explore_create', 'explore_update', 'explore_copy', 'explore_delete']
const FULL = { title: '可頌禮盒', url: 'https://example.com/a?b=1', lang: 'zh-Hant', start: '2026-12-24', end: '2027-01-31', image: '/explore/img/a.webp', platforms: ['phone', 'web'], category: 'sweet', shop: '示意甜點店', price: 599.5, currency: 'TWD', affiliate: true }

async function boot() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(x => x <= F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${OWNER}', 'a@x.y'), ('${PLAIN}', 'b@x.y');
    insert into relay.console_roles(user_id, role) values ('${OWNER}', 'owner');
    insert into relay.explore_categories(list, key, label, sort, active) values ('products', 'sweet', '甜點', 2, true), ('products', 'life', '生活', 1, true), ('products', 'old', '停用', 0, false), ('news', 'ai', 'AI 工具', 0, true)`)
  const act = async (action, args = {}, user = OWNER) => (await db.query('select public.asn_relay_console($1, $2, $3) r', [user, action, JSON.stringify(args)])).rows[0].r
  const rows = async sql => (await db.query(sql)).rows
  const logs = () => rows('select action, target, before, after from relay.console_log order by id')
  const make = async (kind, key, item = {}) => (await act('explore_create', { kind, key, item })).result.entries[0]
  return { db, act, rows, logs, make }
}

test('#7397 新增：只有一個標題也存得進去，沒給編號就產一個；回得出這一筆和現在的分類', { skip }, async () => {
  const { act, logs, make } = await boot()
  const r = await act('explore_create', { kind: 'products', item: { title: '先記著' } })
  const [e] = r.result.entries
  assert.match(e.item.key, /^p-[0-9a-f]{12}$/)
  assert.deepEqual([e.item.title, e.status, e.affiliate_code, Object.keys(e.item)], ['先記著', 'draft', null, ['key', 'title']])
  assert.deepEqual(r.result.cats, { news: [{ key: 'ai', label: 'AI 工具' }], products: [{ key: 'life', label: '生活' }, { key: 'sweet', label: '甜點' }] })
  assert.deepEqual((await make('products', 'croissant', FULL)).item, { ...FULL, key: 'croissant' })
  for (const kind of KINDS) assert.deepEqual(await act('explore_create', { kind, key: 'croissant' }), { error: 'key_taken' })
  assert.deepEqual(await act('explore_create', { kind: 'ads', key: '大寫' }), { error: 'bad_key' })
  const all = await logs()
  assert.deepEqual(all.map(l => [l.action, l.target, l.before]), [['explore_create', 'products/' + e.item.key, null], ['explore_create', 'products/croissant', null]])
  assert.deepEqual(all[1].after.item, { ...FULL, key: 'croissant' })
})

test('#7397 欄位不對就整筆不存：不認得的欄位、型別不對、想改編號、狀態、分潤代號', { skip }, async () => {
  const { act, rows, logs } = await boot()
  for (const item of [{ nope: 1 }, { title: 5 }, { price: '599' }, { affiliate: 'yes' }, { platforms: 'phone' }, { platforms: [1] }, { points: ['x'] }, { key: 'b' }, { status: 'listed' }, { updated_at: '2026-01-01' }, { affiliate_code: 'zz' }])
    assert.deepEqual(await act('explore_create', { kind: 'products', key: 'a', item }), { error: 'bad_field' }, JSON.stringify(item))
  for (const args of [{ kind: 'explore_ads' }, {}, { kind: 'ads', item: [] }, { kind: 'ads', item: 'x' }, { kind: 'ads', item: { title: 'x'.repeat(20001) } }]) assert.deepEqual(await act('explore_create', args), { error: 'bad_request' })
  assert.equal((await rows('select 1 from relay.explore_products union all select 1 from relay.explore_ads')).length, 0)
  assert.deepEqual(await logs(), [])
})

test('#7397 修改：只動有給的欄位，給 null 是清掉；上架過的也能改，狀態不變', { skip }, async () => {
  const { db, act, logs, make } = await boot()
  const a = await make('products', 'a', FULL)
  const r = (await act('explore_update', { kind: 'products', key: 'a', updated_at: a.updated_at, item: { title: '新標題', end: null } })).result.entries[0]
  const { end: _, ...rest } = FULL
  assert.deepEqual(r.item, { ...rest, key: 'a', title: '新標題' })
  assert.notEqual(r.updated_at, a.updated_at)
  const last = (await logs()).at(-1)
  assert.deepEqual([last.target, last.before.item.title, last.after.item.title, 'end' in last.after.item], ['products/a', '可頌禮盒', '新標題', false])
  await db.exec(`update relay.explore_products set status = 'listed'`)
  const now = (await act('explore_get', { kind: 'products', key: 'a' })).result.entries[0]
  assert.equal((await act('explore_update', { kind: 'products', key: 'a', updated_at: now.updated_at, item: { price: 1 } })).result.entries[0].status, 'listed')
})

test('#7397 兩個人同時改：後存的被告知有人改過，先存的還在；刪除也一樣', { skip }, async () => {
  const { act, logs, make } = await boot()
  const seen = await make('ads', 'a', { title: '原本' })
  await act('explore_update', { kind: 'ads', key: 'a', updated_at: seen.updated_at, item: { title: '先存的' } })
  const n = (await logs()).length
  for (const updated_at of [seen.updated_at, undefined, '不是時間']) {
    assert.deepEqual(await act('explore_update', { kind: 'ads', key: 'a', updated_at, item: { title: '後存的' } }), { error: 'changed_by_other' })
    assert.deepEqual(await act('explore_delete', { kind: 'ads', key: 'a', updated_at }), { error: 'changed_by_other' })
  }
  assert.equal((await act('explore_get', { kind: 'ads', key: 'a' })).result.entries[0].item.title, '先存的')
  assert.equal((await logs()).length, n)
  assert.deepEqual(await act('explore_update', { kind: 'ads', key: 'zz', item: {} }), { error: 'not_found' })
})

test('#7397 複製：變成新編號的草稿，內容一樣，分潤代號不跟著走', { skip }, async () => {
  const { db, act, logs, make } = await boot()
  await make('products', 'a', FULL)
  await db.exec(`update relay.explore_products set status = 'listed', affiliate_network = 'shopee', affiliate_code = 'a1'`)
  const [c] = (await act('explore_copy', { kind: 'products', key: 'a' })).result.entries
  assert.notEqual(c.item.key, 'a')
  assert.deepEqual([{ ...c.item, key: 'a' }, c.status, c.affiliate_code, c.affiliate_network], [{ ...FULL, key: 'a' }, 'draft', null, null])
  assert.equal((await logs()).at(-1).target, 'products/' + c.item.key)
  assert.deepEqual(await act('explore_copy', { kind: 'products', key: 'zz' }), { error: 'not_found' })
})

test('#7397 刪除：草稿刪得掉、留得下刪掉前的內容；上架過的刪不掉', { skip }, async () => {
  const { db, act, logs, make } = await boot()
  for (const kind of KINDS) {
    const d = await make(kind, 'd-' + kind, { title: '草稿' })
    assert.deepEqual(await act('explore_delete', { kind, key: 'd-' + kind, updated_at: d.updated_at }), { ok: true, result: { deleted: 'd-' + kind } })
    const last = (await logs()).at(-1)
    assert.deepEqual([last.target, last.before.item.title, last.after], [`${kind}/d-${kind}`, '草稿', null])
    await make(kind, 'l-' + kind)
    for (const status of ['listed', 'unlisted']) {
      await db.exec(`update relay.explore_${kind} set status = '${status}'`)
      const now = (await act('explore_get', { kind, key: 'l-' + kind })).result.entries[0]
      assert.deepEqual(await act('explore_delete', { kind, key: 'l-' + kind, updated_at: now.updated_at }), { error: 'was_listed' })
    }
    assert.equal((await act('explore_list', { kind })).result.total, 1)
  }
})

test('#7397 列出：照分類、狀態、關鍵字篩，一頁 50 筆，新的在前', { skip }, async () => {
  const { db, act } = await boot()
  await db.exec(`insert into relay.explore_products(key, title, category, shop, status, created_at)
    select 'k' || lpad(i::text, 2, '0'), case when i = 7 then 'Croissant 100%' else '商品' || i end, case when i <= 3 then 'sweet' else 'life' end, case when i = 9 then '阿明商店' end, case when i <= 2 then 'listed' else 'draft' end, now() + i * interval '1 minute' from generate_series(1, 53) i`)
  const list = async args => (await act('explore_list', { kind: 'products', ...args })).result
  const keys = r => r.entries.map(e => e.item.key)
  const first = await list()
  assert.deepEqual([first.total, first.entries.length, keys(first)[0], keys(first)[49]], [53, 50, 'k53', 'k04'])
  assert.deepEqual(keys(await list({ page: 1 })), ['k03', 'k02', 'k01'])
  assert.deepEqual(keys(await list({ category: 'sweet' })), ['k03', 'k02', 'k01'])
  assert.deepEqual(keys(await list({ category: 'sweet', status: 'draft' })), ['k03'])
  assert.deepEqual(keys(await list({ q: ' croissant ' })), ['k07'])
  assert.deepEqual(keys(await list({ q: '100%' })), ['k07'])
  assert.deepEqual(keys(await list({ q: '阿明' })), ['k09'])
  assert.deepEqual([(await list({ q: '_' })).total, (await list({ status: "x' or true --" })).total], [0, 0])
  for (const bad of [{ page: -1 }, { page: 'x' }, { q: 'x'.repeat(61) }]) assert.deepEqual(await act('explore_list', { kind: 'products', ...bad }), { error: 'bad_request' })
})

test('#7397 每個動作都查角色：沒有角色的人一個都做不了，資料和紀錄不變', { skip }, async () => {
  const { act, logs, make, rows } = await boot()
  const a = await make('ads', 'a', { title: '原本' })
  const n = (await logs()).length
  for (const action of ACTIONS) assert.deepEqual(await act(action, { kind: 'ads', key: 'a', updated_at: a.updated_at, item: { title: '改掉' } }, PLAIN), { error: 'no_permission' }, action)
  assert.deepEqual([(await rows('select title from relay.explore_ads'))[0].title, (await logs()).length], ['原本', n])
  assert.deepEqual((await rows(`select action from relay.console_actions where action like 'explore_%' order by 1`)).map(r => r.action), [...ACTIONS].sort())
})

test('#7397 退回：動作和輔助函式都拿掉，內容和紀錄留著；再套一次照常能用', { skip }, async () => {
  const { db, act, make, rows } = await boot()
  await make('ads', 'a', { title: '原本' })
  await db.exec(down)
  assert.deepEqual(await act('explore_list', { kind: 'ads' }), { error: 'no_permission' })
  assert.equal((await rows(`select 1 from pg_proc where proname like 'console_do_explore%' or proname in ('explore_table', 'explore_view', 'explore_cats', 'explore_answer', 'explore_take', 'explore_put', 'explore_new')`)).length, 0)
  await db.exec(mig)
  assert.equal((await act('explore_list', { kind: 'ads' })).result.entries[0].item.title, '原本')
})
