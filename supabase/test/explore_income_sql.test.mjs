import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261225190000_explore_income.sql'
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const OWNER = '11111111-1111-4111-8111-111111111111', PLAIN = '22222222-2222-4222-8222-222222222222'
const DAYS = { from: '2026-12-01', to: '2026-12-31' }

async function boot() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles().filter(x => x <= F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${OWNER}', 'a@x.y'), ('${PLAIN}', 'b@x.y'); insert into relay.console_roles(user_id, role) values ('${OWNER}', 'owner');
    insert into relay.explore_products(key, title, affiliate_code) values ('cake', '可頌禮盒', 'cake1'), ('lamp', '小夜燈', 'lamp1')`)
  const act = async (action, args = {}, user = OWNER) => (await db.query('select public.asn_relay_console($1, $2, $3) r', [user, action, JSON.stringify(args)])).rows[0].r
  const save = async (...rows) => { const r = await act('income_save', { source: 'shopee', rows }); assert.equal(r.ok, true, JSON.stringify(r)); const { source: _, rows: __, ...n } = r.result; return n }
  const sum = async (args = DAYS) => (await act('income_sum', args)).result
  const list = async (args = {}) => (await act('income_list', { ...DAYS, ...args })).result
  return { db, act, save, sum, list }
}
const row = (order_no, more = {}) => ({ order_no, code: 'cake1', bought: '別人的可頌', amount: 599, commission: 6, currency: 'TWD', ordered_at: '2026-12-10T10:00:00+08:00', status: 'estimated', ...more })
const count = o => ({ added: 0, changed: 0, corrected: 0, same: 0, unmatched: 0, ...o })

test('#7419 同一筆匯入兩次只算一次，狀態以新的為準', { skip }, async () => {
  const { save, sum, list } = await boot()
  assert.deepEqual(await save(row('A'), row('B', { code: 'lamp1', commission: 3 })), count({ added: 2 }))
  assert.deepEqual(await save(row('A'), row('B', { code: 'lamp1', commission: 3 })), count({ same: 2 }))
  assert.deepEqual(await save(row('A', { status: 'completed', completed_at: '2026-12-15T09:00:00+08:00' })), count({ changed: 1 }))
  const [t] = (await sum()).totals
  assert.deepEqual([t.orders, t.estimated, t.completed, t.earned], [2, 3, 6, 0])
  assert.equal((await list()).total, 2)
})

test('#7419 同一張訂單買兩樣，各算各的', { skip }, async () => {
  const { save, sum } = await boot()
  assert.deepEqual(await save(row('A', { line: '1' }), row('A', { line: '2', commission: 2 })), count({ added: 2 }))
  assert.equal((await sum()).totals[0].estimated, 8)
})

test('#7419 還沒入帳就取消：那一筆留著、金額歸零、寫得出原因', { skip }, async () => {
  const { save, sum, list } = await boot()
  await save(row('A', { status: 'approved' }))
  assert.deepEqual(await save(row('A', { status: 'cancelled', reason: '買家退貨' })), count({ changed: 1 }))
  const { entries, total } = await list()
  assert.deepEqual([total, entries[0].status, entries[0].commission, entries[0].amount, entries[0].reason], [1, 'cancelled', 0, 0, '買家退貨'])
  assert.deepEqual([(await sum()).totals[0].earned, (await sum()).totals[0].orders], [0, 0])
})

test('#7419 已入帳後被扣回：總額減少，兩筆都查得到；再匯入一次不會多扣', { skip }, async () => {
  const { save, sum, list } = await boot()
  await save(row('A', { status: 'paid' }), row('B', { status: 'paid', commission: 4 }))
  assert.equal((await sum()).totals[0].earned, 10)
  const back = row('A', { status: 'cancelled', reason: '事後退貨' })
  assert.deepEqual(await save(back), count({ corrected: 1 }))
  assert.deepEqual(await save(back), count({ same: 1 }))
  const [t] = (await sum()).totals
  assert.deepEqual([t.paid, t.earned, t.orders], [4, 4, 2])
  assert.deepEqual((await list({ product: 'cake' })).entries.filter(e => e.order_no === 'A').map(e => [e.seq, e.commission, e.amount, e.status, e.reason]), [[1, -6, -599, 'paid', '事後退貨'], [0, 6, 599, 'paid', null]])
  assert.deepEqual(await save(row('A', { status: 'paid', commission: 5 })), count({ corrected: 1 }))
  assert.equal((await sum()).totals[0].paid, 9)
})

test('#7419 已經入帳的，不會被比較舊的報告改回去', { skip }, async () => {
  const { save, sum } = await boot()
  await save(row('A', { status: 'paid' }))
  for (const status of ['estimated', 'completed', 'approved']) assert.deepEqual(await save(row('A', { status, commission: 1 })), count({ same: 1 }), status)
  assert.equal((await sum()).totals[0].paid, 6)
})

test('#7419 四種金額各自加總，跟明細對得上；賺了多少只算已核定和已入帳；不同幣別分開', { skip }, async () => {
  const { save, sum, list } = await boot()
  const rows = ['estimated', 'completed', 'approved', 'paid'].flatMap((status, i) => [row('c' + i, { status, commission: 1.5 + i }), row('l' + i, { status, code: 'lamp1', commission: 0.25 })])
  assert.deepEqual(await save(...rows, row('x', { code: 'gone', status: 'paid', commission: 9 }), row('n', { code: null, status: 'paid', commission: 1 }), row('u', { currency: 'USD', status: 'approved', commission: 2 })), count({ added: 11, unmatched: 2 }))
  const s = await sum(), { entries } = await list()
  for (const t of s.totals) {
    const mine = entries.filter(e => e.currency === t.currency)
    for (const k of ['estimated', 'completed', 'approved', 'paid']) {
      assert.equal(t[k], mine.filter(e => e.status === k).reduce((n, e) => n + e.commission, 0), t.currency + ' ' + k)
      assert.equal(s.products.filter(p => p.currency === t.currency).reduce((n, p) => n + p[k], 0), t[k], '各商品加起來 ' + k)
    }
    assert.equal(t.earned, t.approved + t.paid)
  }
  assert.deepEqual(s.totals.map(t => [t.currency, t.earned]), [['TWD', 18.5], ['USD', 2]])
  assert.deepEqual(s.products.map(p => [p.product, p.title, p.currency, p.earned]), [[null, null, 'TWD', 10], ['cake', '可頌禮盒', 'TWD', 8], ['cake', '可頌禮盒', 'USD', 2], ['lamp', '小夜燈', 'TWD', 0.5]])
})

test('#7419 日子照台灣時間切；沒有訂單就是空的', { skip }, async () => {
  const { save, sum, list, act } = await boot()
  await save(row('first', { ordered_at: '2026-11-30T16:00:00Z' }), row('before', { ordered_at: '2026-11-30T15:59:59Z' }), row('last', { ordered_at: '2026-12-31T15:59:59Z' }), row('after', { ordered_at: '2026-12-31T16:00:00Z' }))
  assert.deepEqual((await list()).entries.map(e => e.order_no), ['last', 'first'])
  assert.deepEqual(await sum({ from: '2025-01-01', to: '2025-01-31' }), { totals: [], products: [] })
  for (const bad of [{}, { from: '2026-13-01', to: '2026-12-31' }, { from: '2026-12-01', to: 'x' }]) assert.deepEqual(await act('income_sum', bad), { error: 'bad_request' })
})

test('#7419 先看再存：只看的時候什麼都沒存；有一列不對就整份不存，說得出第幾列；多給買家的欄位也不收', { skip }, async () => {
  const { act, list, save } = await boot()
  await save(row('A'))
  const check = async rows => act('income_check', { source: 'shopee', rows })
  assert.deepEqual((await check([row('A', { status: 'completed' }), row('B', { code: 'gone' })])).result, { source: 'shopee', rows: 2, ...count({ added: 1, changed: 1, unmatched: 1 }) })
  assert.deepEqual([(await list()).total, (await list()).entries[0].status], [1, 'estimated'])
  const bads = [{ buyer: '王小明' }, { order_no: '' }, { commission: '6' }, { commission: -1 }, { currency: 'twd' }, { status: '完成' }, { ordered_at: '2026-12-10' }, { ordered_at: '2026-02-31T10:00:00+08:00' }, { code: 'A B' }, { completed_at: '昨天' }, { bought: 5 }]
  for (const bad of bads) for (const run of ['income_check', 'income_save']) assert.deepEqual(await act(run, { source: 'shopee', rows: [row('C'), row('D', bad)] }), { error: 'bad_row_2' }, JSON.stringify(bad))
  assert.deepEqual(await check([row('C'), row('C')]), { error: 'same_row_2' })
  for (const rows of [undefined, [], 'x']) assert.deepEqual(await check(rows), { error: 'bad_request' })
  for (const source of ['none', 'momo', undefined]) assert.deepEqual(await act('income_save', { source, rows: [row('C')] }), { error: 'bad_network' })
  assert.equal((await list()).total, 1)
})

test('#7419 外面讀不到，沒有角色的人四個動作都做不了；匯入留得下紀錄；退回時有資料就留著', { skip }, async () => {
  const { db, act, save } = await boot()
  await save(row('A'))
  for (const role of ['anon', 'authenticated', 'service_role']) assert.equal((await db.query(`select has_table_privilege('${role}', 'relay.explore_income', 'select,insert,update,delete') as x`)).rows[0].x, false, role)
  for (const action of ['income_check', 'income_save', 'income_sum', 'income_list']) assert.deepEqual(await act(action, { ...DAYS, source: 'shopee', rows: [row('B')] }, PLAIN), { error: 'no_permission' }, action)
  const log = (await db.query('select target, after from relay.console_log')).rows
  assert.deepEqual(log, [{ target: 'income/shopee', after: { source: 'shopee', rows: 1, ...count({ added: 1 }) } }])
  await db.exec(down)
  assert.equal((await db.query('select 1 from relay.explore_income')).rows.length, 1)
  await db.exec('delete from relay.explore_income')
  await db.exec(down)
  assert.equal((await db.query(`select to_regclass('relay.explore_income') as t`)).rows[0].t, null)
})
