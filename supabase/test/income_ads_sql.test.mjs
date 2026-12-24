import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261225175000_income_ads.sql'
const mig = readMigration(F), down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const OWNER = '11111111-1111-4111-8111-111111111111', OPS = '22222222-2222-4222-8222-222222222222'
const deal = (o = {}) => ({ ad: 'a1', amount: 1000, currency: 'TWD', tax_included: true, runs_from: '2026-11-21', runs_to: '2026-12-10', received_on: '2026-12-01', ...o })
const cents = list => list.reduce((n, x) => n + Math.round(x * 100), 0)

async function boot() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(x => x <= F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${OWNER}', 'a@x.y'), ('${OPS}', 'b@x.y'); insert into relay.console_roles(user_id, role) values ('${OWNER}', 'owner'), ('${OPS}', 'ops');
    insert into relay.explore_ads(key, title) values ('a1', '咖啡店'); insert into relay.explore_products(key, title, affiliate_code) values ('p1', '可頌', 'c1')`)
  const act = async (action, args = {}, user = OWNER) => (await db.query('select public.asn_relay_console($1, $2, $3) r', [user, action, JSON.stringify(args)])).rows[0].r
  const rows = async sql => (await db.query(sql)).rows
  const save = async o => (await act('income_ad_save', deal(o))).result?.entry
  const totals = async args => (await act('income_totals', args)).result
  return { db, act, rows, save, totals }
}

test('#7421 跨兩個月的廣告照天數分，兩個月加起來等於總額；除不盡也不差一分', { skip }, async () => {
  const { save, totals } = await boot()
  await save()
  let t = await totals()
  assert.deepEqual(t.months.map(m => [m.month, m.earned, m.ads]), [['2026-12', 500, 500], ['2026-11', 500, 500]])
  assert.deepEqual([t.totals[0].earned, t.totals[0].orders, t.products.map(p => [p.key, p.title, p.ad, p.earned])], [1000, 0, [['a1', '咖啡店', true, 1000]]])
  await save({ amount: 100, runs_from: '2026-01-31', runs_to: '2026-04-02', received_on: '2026-02-01' })
  t = await totals({ from: '2026-01-01', to: '2026-06-30' })
  assert.equal(t.months.length, 4)
  assert.equal(cents(t.months.map(m => m.earned)), 10000)
  assert.equal(t.totals[0].earned, 100)
})

test('#7421 選的日期只切到一半，只算那幾天；前後兩段加起來還是總額', { skip }, async () => {
  const { save, totals } = await boot()
  await save({ amount: 100, runs_from: '2026-11-01', runs_to: '2026-11-07' })
  const of = async (from, to) => (await totals({ from, to })).totals[0]?.earned ?? 0
  const a = await of('2026-11-01', '2026-11-03'), b = await of('2026-11-04', '2026-11-30')
  assert.deepEqual([a, cents([a, b]), await of('2026-11-08', '2026-11-30'), await of('2026-10-01', '2026-10-31'), await of('2026-11-07', '2026-11-07')], [42.86, 10000, 0, 0, 14.29])
})

test('#7421 還沒收到的不算賺到；填了收到日期才算', { skip }, async () => {
  const { save, totals, act } = await boot()
  const e = await save({ received_on: null })
  assert.deepEqual([e.state, e.received_on, e.kind, e.source], ['completed', null, 'ad', 'direct'])
  let [t] = (await totals()).totals
  assert.deepEqual([t.completed, t.paid, t.earned, t.ads], [1000, 0, 0, 0])
  const r = await act('income_ad_save', deal({ id: e.id, updated_at: e.updated_at }))
  assert.equal(r.result.entry.state, 'paid');
  [t] = (await totals()).totals
  assert.deepEqual([t.completed, t.paid, t.earned, t.ads], [0, 1000, 1000, 1000])
})

test('#7421 改金額、刪掉都留紀錄；拿舊的來改會被擋；一則廣告可以記好幾次', { skip }, async () => {
  const { save, act, rows, totals } = await boot()
  const e = await save(), other = await save({ amount: 5 })
  const r = (await act('income_ad_save', deal({ id: e.id, updated_at: e.updated_at, amount: 800 }))).result.entry
  assert.deepEqual(await act('income_ad_save', deal({ id: e.id, updated_at: e.updated_at, amount: 1 })), { error: 'changed_by_other' })
  assert.deepEqual(await act('income_ad_delete', { id: e.id, updated_at: e.updated_at }), { error: 'changed_by_other' })
  assert.deepEqual(await act('income_ad_save', deal({ id: e.id, updated_at: r.updated_at, ad: 'a2' })), { error: 'key_fixed' })
  assert.equal((await totals()).totals[0].earned, 805)
  assert.deepEqual((await act('income_ad_delete', { id: e.id, updated_at: r.updated_at })).result, { deleted: e.id })
  const log = await rows(`select action, target, before->>'amount' as was, after->>'amount' as now from relay.console_log order by id`)
  assert.deepEqual(log.map(l => [l.action, l.target, Number(l.was), Number(l.now)]), [['income_ad_save', `income/ad/${e.id}`, 0, 1000], ['income_ad_save', `income/ad/${other.id}`, 0, 5], ['income_ad_save', `income/ad/${e.id}`, 1000, 800], ['income_ad_delete', `income/ad/${e.id}`, 800, 0]])
})

test('#7421 填錯的不收；分潤訂單不能從這裡改或刪', { skip }, async () => {
  const { act, rows } = await boot()
  const bad = [{ amount: '1000' }, { amount: -1 }, { amount: 1.005 }, { currency: 'NT$' }, { tax_included: undefined }, { runs_from: undefined }, { runs_to: '2026-11-20' }, { runs_to: '2026-02-30' }, { runs_to: '2029-12-31' }, { received_on: '昨天' }, { received_on: '2999-01-01' }, { id: 'x' }]
  for (const o of bad) assert.deepEqual(await act('income_ad_save', deal(o)), { error: 'bad_request' }, JSON.stringify(o))
  assert.deepEqual(await act('income_ad_save', deal({ ad: 'nope' })), { error: 'not_found' })
  await act('income_import', { source: 'shopee', reported_at: '2026-12-20T00:00:00Z', rows: [{ order_no: 'A', code: 'c1', order_amount: 100, amount: 7, currency: 'TWD', state: 'paid', ordered_at: '2026-12-10T00:00:00Z' }] })
  const [{ id }] = await rows('select id from relay.income_entries')
  assert.deepEqual(await act('income_ad_save', deal({ id, updated_at: 'x' })), { error: 'not_found' })
  assert.deepEqual(await act('income_ad_delete', { id, updated_at: 'x' }), { error: 'not_found' })
})

test('#7421 分潤和廣告一起加總：總額對，廣告另外看得到', { skip }, async () => {
  const { act, save, totals } = await boot()
  await act('income_import', { source: 'shopee', reported_at: '2026-12-20T00:00:00Z', rows: [{ order_no: 'A', code: 'c1', order_amount: 100, amount: 7, currency: 'TWD', state: 'paid', ordered_at: '2026-12-10T00:00:00Z' }] })
  await save()
  const t = await totals()
  assert.deepEqual([t.totals[0].earned, t.totals[0].ads, t.totals[0].orders], [1007, 1000, 1])
  assert.deepEqual(t.products.map(p => [p.key, p.ad, p.earned]), [['a1', true, 1000], ['p1', false, 7]])
  assert.deepEqual(Object.keys(t.reported), ['shopee'])
})

test('#7421 只有擁有者能用；退回後加總照舊，套回來也行', { skip }, async () => {
  const { db, act, totals } = await boot()
  for (const a of ['income_ad_save', 'income_ad_delete']) assert.deepEqual(await act(a, deal(), OPS), { error: 'no_permission' })
  await db.exec(runnable(mig)); await db.exec(runnable(down))
  assert.deepEqual(await act('income_ad_save', deal()), { error: 'no_permission' })
  assert.deepEqual((await totals()).totals, [])
  await db.exec(runnable(mig))
  assert.equal((await act('income_ad_save', deal())).ok, true)
})
