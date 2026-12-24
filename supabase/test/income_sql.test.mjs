import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261225173000_income.sql'
const mig = readMigration(F), down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const OWNER = '11111111-1111-4111-8111-111111111111', OPS = '22222222-2222-4222-8222-222222222222'
const row = (order_no, o = {}) => ({ order_no, code: 'c1', bought: '可頌', same_item: true, order_amount: 1000, amount: 10, currency: 'TWD', state: 'estimated', ordered_at: '2026-12-10T12:00:00+08:00', ...o })
const NOTHING = { new: 0, changed: 0, clawback: 0, same: 0, older: 0, unmatched: 0 }

async function boot() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(x => x <= F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${OWNER}', 'a@x.y'), ('${OPS}', 'b@x.y'); insert into relay.console_roles(user_id, role) values ('${OWNER}', 'owner'), ('${OPS}', 'ops');
    insert into relay.explore_products(key, title, affiliate_code) values ('p1', '可頌', 'c1'), ('p2', '杯子', 'c2')`)
  const act = async (action, args = {}, user = OWNER) => (await db.query('select public.asn_relay_console($1, $2, $3) r', [user, action, JSON.stringify(args)])).rows[0].r
  const rows = async sql => (await db.query(sql)).rows
  const load = async (list, at = '2026-12-20T00:00:00+08:00', action = 'income_import') => act(action, { source: 'shopee', reported_at: at, rows: list })
  const total = async (args = {}) => (await act('income_totals', args)).result
  const sum = async () => { const [t] = (await total()).totals; return t ? [t.estimated, t.completed, t.approved, t.paid, t.earned] : [] }
  const list = async (args = {}) => (await act('income_list', args)).result.entries
  return { db, act, rows, load, total, sum, list }
}

test('#7419 同一筆匯入兩次只算一次；新的報告蓋過舊的，舊的報告蓋不過新的', { skip }, async () => {
  const { load, sum, rows } = await boot()
  assert.deepEqual((await load([row('A'), row('B', { amount: 20.5 })])).result, { ...NOTHING, new: 2 })
  assert.deepEqual((await load([row('A'), row('B', { amount: 20.5 })])).result, { ...NOTHING, same: 2 })
  assert.deepEqual(await sum(), [30.5, 0, 0, 0, 0])
  assert.deepEqual((await load([row('A', { state: 'approved', amount: 9 })], '2026-12-21T00:00:00+08:00')).result, { ...NOTHING, changed: 1 })
  assert.deepEqual((await load([row('A'), row('B', { state: 'completed', amount: 20.5 })], '2026-12-20T12:00:00+08:00')).result, { ...NOTHING, changed: 1, older: 1 })
  assert.deepEqual(await sum(), [0, 20.5, 9, 0, 9])
  assert.equal((await rows('select 1 from relay.income_entries')).length, 2)
})

test('#7419 同一張訂單的兩件商品分開算；四種金額加起來對得上明細', { skip }, async () => {
  const { load, sum, list, total } = await boot()
  await load([row('A', { line: '1', amount: 1.11 }), row('A', { line: '2', code: 'c2', amount: 2.22, state: 'completed' }), row('B', { amount: 3.33, state: 'approved' }), row('C', { amount: 4.44, state: 'paid', same_item: false, bought: '別件' })])
  assert.deepEqual(await sum(), [1.11, 2.22, 3.33, 4.44, 7.77])
  const all = await list()
  assert.equal(Math.round(all.reduce((n, e) => n + e.amount, 0) * 100), 1110)
  const t = await total()
  assert.deepEqual(t.products.map(p => [p.key, p.title, p.orders, p.other_items, p.earned, p.estimated]), [['p1', '可頌', 3, 1, 7.77, 1.11], ['p2', '杯子', 1, 0, 0, 0]])
  assert.deepEqual(t.months.map(m => [m.month, m.orders, m.earned]), [['2026-12', 4, 7.77]])
  assert.equal(Date.parse(t.reported.shopee), Date.parse('2026-12-20T00:00:00+08:00'))
})

test('#7419 還沒入帳就取消：留著、金額歸零、記得原因和原本多少', { skip }, async () => {
  const { load, sum, list } = await boot()
  await load([row('A', { state: 'approved' })])
  assert.deepEqual((await load([row('A', { state: 'approved', reason: '買家退貨' })], '2026-12-21T00:00:00Z')).result, { ...NOTHING, changed: 1 })
  assert.deepEqual(await sum(), [0, 0, 0, 0, 0])
  const [e] = await list()
  assert.deepEqual([e.amount, e.order_amount, e.voided, e.reason, e.kind], [0, 0, 10, '買家退貨', 'order'])
  assert.deepEqual((await load([row('A', { state: 'approved', reason: '買家退貨' })], '2026-12-22T00:00:00Z')).result, { ...NOTHING, same: 1 })
})

test('#7419 已入帳後被扣回：另記一筆負的，兩筆都查得到；再匯入不會扣兩次；先少一部分再全扣也對', { skip }, async () => {
  const { load, sum, list, total } = await boot()
  const row9 = o => row('A', { state: 'paid', amount: 100, ordered_at: '2026-09-10T12:00:00+08:00', ...o })
  await load([row9()], '2026-10-01T00:00:00+08:00')
  assert.deepEqual((await load([row9({ state: 'completed' })], '2026-10-02T00:00:00+08:00')).result, { ...NOTHING, same: 1 }, '入帳了就不會退回還沒入帳')
  const part = [row9({ amount: 70 })]
  assert.deepEqual((await load(part, '2026-10-03T00:00:00+08:00', 'income_preview')).result, { ...NOTHING, clawback: 1, problems: [] })
  assert.deepEqual((await load(part, '2026-10-03T00:00:00+08:00')).result, { ...NOTHING, clawback: 1 })
  assert.deepEqual((await load(part, '2026-10-04T00:00:00+08:00')).result, { ...NOTHING, same: 1 })
  assert.deepEqual(await sum(), [0, 0, 0, 70, 70])
  await load([row9({ reason: '蝦皮扣回' })], '2026-11-03T00:00:00+08:00')
  assert.deepEqual(await sum(), [0, 0, 0, 0, 0])
  assert.deepEqual((await list({ order_no: 'A' })).map(e => [e.kind, e.amount, e.reason]), [['clawback', -70, '蝦皮扣回'], ['clawback', -30, '金額被調低'], ['order', 100, null]])
  assert.deepEqual((await total()).months.map(m => [m.month, m.earned]), [['2026-11', -70], ['2026-10', -30], ['2026-09', 100]])
  assert.deepEqual((await load([row9({ amount: 5 })], '2026-11-04T00:00:00Z', 'income_preview')).result.problems, [{ row: 1, order_no: 'A', problem: 'more_than_paid' }])
})

test('#7419 有一筆不對就整份不存，預覽說得出哪一筆哪一欄；買家的資料送進來也會被擋', { skip }, async () => {
  const { load, rows, act } = await boot()
  const bad = [
    [{ buyer: '王小明' }, 'unknown_field'], [{ order_no: '王 小明' }, 'order_no'], [{ order_no: 5 }, 'order_no'], [{ line: '一' }, 'line'], [{ code: 1 }, 'code'], [{ bought: 'a\nb' }, 'bought'], [{ same_item: 'yes' }, 'same_item'],
    [{ order_amount: '1000' }, 'order_amount'], [{ amount: -1 }, 'amount'], [{ amount: 1.005 }, 'amount'], [{ amount: undefined }, 'amount'], [{ currency: 'NT$' }, 'currency'], [{ state: 'done' }, 'state'], [{ state: undefined }, 'state'],
    [{ reason: 'x'.repeat(201) }, 'reason'], [{ ordered_at: '2026-12-10' }, 'ordered_at'], [{ ordered_at: '2026-02-30T00:00:00Z' }, 'ordered_at'], [{ completed_at: '昨天' }, 'completed_at'],
  ]
  for (const [o, why] of bad) {
    assert.deepEqual((await load([row('OK'), row('X', o)], undefined, 'income_preview')).result.problems.map(p => [p.row, p.problem]), [[2, why]], JSON.stringify(o))
    assert.deepEqual(await load([row('OK'), row('X', o)]), { error: 'bad_rows' })
  }
  assert.deepEqual((await load([row('A'), 5, row('A')], undefined, 'income_preview')).result.problems.map(p => [p.row, p.problem]), [[1, 'twice'], [2, 'bad_row'], [3, 'twice']])
  assert.equal((await rows('select 1 from relay.income_entries')).length, 0)
  assert.equal((await rows(`select 1 from relay.console_log`)).length, 0)
  await load([row('A')])
  assert.deepEqual((await load([row('A', { currency: 'USD' })], undefined, 'income_preview')).result.problems.map(p => p.problem), ['currency_changed'])
  const ok = { source: 'shopee', reported_at: '2026-12-20T00:00:00Z', rows: [row('B')] }
  for (const o of [{ source: '蝦皮' }, { source: 'direct' }, { source: undefined }, { reported_at: '2026-12-20' }, { reported_at: '2999-01-01T00:00:00Z' }, { rows: [] }, { rows: 'x' }, { rows: Array(501).fill(row('B')) }]) {
    for (const a of ['income_preview', 'income_import']) assert.deepEqual(await act(a, { ...ok, ...o }), { error: 'bad_request' }, JSON.stringify(o).slice(0, 80))
  }
})

test('#7419 對不到商品的照樣收、另外列；照月份、商品、狀態找；月份用台灣時間切', { skip }, async () => {
  const { load, list, total, act } = await boot()
  const r = await load([row('A'), row('N', { code: null }), row('Z', { code: 'gone' }), row('M', { code: 'c2', ordered_at: '2026-11-30T16:00:00Z' }), row('L', { ordered_at: '2026-11-30T15:59:59Z', state: 'paid' })])
  assert.deepEqual(r.result, { ...NOTHING, new: 5, unmatched: 2 })
  assert.deepEqual((await list({ unmatched: true })).map(e => [e.order_no, e.product]), [['Z', null], ['N', null]])
  assert.deepEqual((await list({ product: 'p1' })).map(e => [e.order_no, e.product.title]), [['A', '可頌'], ['L', '可頌']])
  assert.deepEqual(await list({ product: 'nope' }), [])
  assert.deepEqual((await list({ state: 'paid' })).map(e => e.order_no), ['L'])
  assert.deepEqual((await list({ from: '2026-12-01', to: '2026-12-01' })).map(e => e.order_no), ['M'])
  assert.deepEqual((await total()).months.map(m => [m.month, m.orders]), [['2026-12', 4], ['2026-11', 1]])
  assert.deepEqual((await total({ to: '2026-11-30' })).products.map(p => p.key), ['p1'])
  assert.deepEqual((await total()).products.find(p => p.key === null).orders, 2)
  for (const o of [{ from: '12/1' }, { to: '2026-02-30' }, { state: 'x' }, { skip: -1 }]) assert.deepEqual(await act('income_list', o), { error: 'bad_request' }, JSON.stringify(o))
})

test('#7419 一頁五十筆往後翻；沒有資料時是空的', { skip }, async () => {
  const { load, act, total } = await boot()
  assert.deepEqual(await total(), { totals: [], months: [], products: [], reported: {} })
  await load(Array.from({ length: 60 }, (_, i) => row(`N${i}`)))
  const a = (await act('income_list')).result, b = (await act('income_list', { skip: 50 })).result
  assert.deepEqual([a.entries.length, a.has_more, b.entries.length, b.has_more, new Set([...a.entries, ...b.entries].map(e => e.id)).size], [50, true, 10, false, 60])
})

test('#7419 匯入留紀錄；只有擁有者能用；公開金鑰讀不到；退回時有資料的表留著', { skip }, async () => {
  const { db, act, rows, load } = await boot()
  await load([row('A')])
  assert.deepEqual((await rows('select user_id, action, target, before, after from relay.console_log')).map(l => [l.user_id, l.action, l.target, l.before, l.after.new, l.after.rows]), [[OWNER, 'income_import', 'income/shopee', null, 1, 1]])
  for (const a of ['income_preview', 'income_import', 'income_list', 'income_totals']) assert.deepEqual(await act(a, {}, OPS), { error: 'no_permission' })
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal((await rows(`select has_table_privilege('${role}', 'relay.income_entries', 'select') ok`))[0].ok, false, role)
    assert.deepEqual(await rows(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'relay' and p.proname like '%income%' and has_function_privilege('${role}', p.oid, 'execute')`), [])
  }
  assert.equal((await rows(`select relrowsecurity ok from pg_class where oid = 'relay.income_entries'::regclass`))[0].ok, true)
  await db.exec(runnable(mig)); await db.exec(runnable(down))
  assert.deepEqual(await act('income_list'), { error: 'no_permission' })
  assert.equal((await rows('select 1 from relay.income_entries')).length, 1)
  await db.exec(runnable(mig)); assert.equal((await act('income_list')).result.entries.length, 1)
  await db.exec('delete from relay.income_entries'); await db.exec(runnable(down))
  assert.equal((await rows(`select to_regclass('relay.income_entries') t`))[0].t, null)
})
