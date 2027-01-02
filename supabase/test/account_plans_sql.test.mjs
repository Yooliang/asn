import test from 'node:test'
import assert from 'node:assert/strict'
import { track, keepUntilEnd, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261223760000_account_plans.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const TABLES = ['relay.account_plans', 'relay.account_payments']
const FN = 'public.asn_account_plan(uuid)'
const FREE = { free: true, plan: null, next_plan: null, status: null, period_end: null }

let shared
async function open() {
  const db = keepUntilEnd(track(new PGlite()))
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles().filter(x => x <= F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y')`)
  return db
}
async function boot() {
  const db = await (shared ??= open())
  await db.exec(`reset role; delete from relay.account_payments; delete from relay.account_plans;
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y') on conflict do nothing`)
  const q = async (sql, args) => (await db.query(sql, args)).rows
  return {
    db, q,
    read: async user => (await q('select public.asn_account_plan($1::uuid) r', [user]))[0].r,
    plan: (user, status, end, code = '方案甲', sub = null) => q(
      `insert into relay.account_plans(user_id, plan, status, period_end, provider_sub) values ($1, $2, $3, now() + $4::interval, $5)`, [user, code, status, end, sub]),
    pay: (order, user = U1, o = {}) => q(
      `insert into relay.account_payments(order_no, user_id, plan, amount_twd, status, paid_at) values ($1, $2, '方案甲', $3, $4, $5)`,
      [order, user, o.amount ?? 100, o.status ?? 'pending', o.paid ?? null]),
  }
}

test('#6716 靜態：單一交易、沒有註釋、兩張表都開列級保護並收回權限、讀取函式只給後台角色；回復檔全拿掉', () => {
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;\n[\s\S]*\ncommit;\n$/)
    assert.doesNotMatch(sql, /--|\/\*/)
  }
  for (const t of TABLES) {
    assert.ok(mig.includes(`alter table ${t} enable row level security;`), t)
    assert.ok(mig.includes(`revoke all on ${t} from public, anon, authenticated;`), t)
    assert.ok(down.includes(`drop table if exists ${t};`), t)
  }
  assert.ok(mig.includes(`revoke all on function ${FN} from public, anon, authenticated;`))
  assert.deepEqual(mig.match(/grant [^;]*;/g), [`grant execute on function ${FN} to service_role;`])
  assert.ok(down.includes(`drop function if exists ${FN};`))
})

test('#6716 實跑：沒有紀錄的帳號讀出來是免費版；沒給帳號回 bad_request', { skip }, async () => {
  const { read } = await boot()
  assert.deepEqual(await read(U1), FREE)
  assert.deepEqual(await read(null), { error: 'bad_request' })
})

test('#6716 #6445 實跑：降檔先記下一期的檔次，這一期照目前的檔次；回到免費時不帶；下一期不能跟目前一樣或是空白', { skip }, async () => {
  const { q, read, plan } = await boot()
  await plan(U1, 'active', '10 days', '大')
  assert.equal((await read(U1)).next_plan, null)
  await q(`update relay.account_plans set next_plan = '小'`)
  const r = await read(U1)
  assert.deepEqual([r.free, r.plan, r.next_plan], [false, '大', '小'])
  await q(`update relay.account_plans set status = 'expired'`)
  assert.equal((await read(U1)).next_plan, null)
  for (const bad of ['大', '  ', '檔'.repeat(41)]) {
    await assert.rejects(q('update relay.account_plans set next_plan = $1', [bad]), /account_plans_next_check/, bad)
  }
})

test('#6716 實跑：使用中、寬限中、已取消未到期都照付費方案；已取消且到期、已到期都回免費版', { skip }, async () => {
  const { q, read, plan } = await boot()
  for (const [status, end, paid] of [
    ['active', '10 days', true], ['active', '-1 minute', true],
    ['grace', '-1 day', true],
    ['canceled', '10 days', true], ['canceled', '-1 minute', false],
    ['expired', '10 days', false], ['expired', '-1 day', false],
  ]) {
    await q('delete from relay.account_plans')
    await plan(U1, status, end)
    const r = await read(U1)
    assert.equal(r.free, !paid, `${status} ${end}`)
    assert.equal(r.plan, paid ? '方案甲' : null, `${status} ${end}`)
    assert.equal(r.status, status)
    assert.ok(r.period_end)
  }
})

test('#6716 實跑：一個帳號一列；一個訂閱代號只對一個帳號；沒登記的狀態寫不進去；方案代號不限名單', { skip }, async () => {
  const { read, plan } = await boot()
  await plan(U1, 'active', '1 day', '隨便一個代號', 'sub-1')
  assert.equal((await read(U1)).plan, '隨便一個代號')
  await assert.rejects(plan(U1, 'active', '1 day'), /account_plans_pkey/)
  await assert.rejects(plan(U2, 'active', '1 day', '方案甲', 'sub-1'), /account_plans_sub_key/)
  await assert.rejects(plan(U2, 'paused', '1 day'), /account_plans_status_check/)
  await assert.rejects(plan(U2, 'active', '1 day', ' '), /account_plans_plan_check/)
})

test('#6716 實跑：同一個訂單編號寫兩次會被擋下，不管是不是同一個帳號，原本那一筆不變', { skip }, async () => {
  const { q, pay } = await boot()
  await pay('A001', U1, { amount: 100 })
  await assert.rejects(pay('A001', U1, { amount: 100 }), /account_payments_pkey/)
  await assert.rejects(pay('A001', U2, { amount: 999 }), /account_payments_pkey/)
  assert.deepEqual(await q('select order_no, user_id, amount_twd, status from relay.account_payments'),
    [{ order_no: 'A001', user_id: U1, amount_twd: 100, status: 'pending' }])
})

test('#6716 實跑：金額要大於零、狀態只收三種、付款成功一定有付款時間', { skip }, async () => {
  const { q, pay } = await boot()
  await assert.rejects(pay('B1', U1, { amount: 0 }), /account_payments_amount_check/)
  await assert.rejects(pay('B2', U1, { status: 'done' }), /account_payments_status_check/)
  await assert.rejects(pay('B3', U1, { status: 'paid' }), /account_payments_paid_check/)
  await assert.rejects(pay('B4', U1, { status: 'pending', paid: '2026-12-23T00:00:00Z' }), /account_payments_paid_check/)
  await assert.rejects(pay('有空白 的'), /account_payments_order_check/)
  await pay('B5', U1, { status: 'paid', paid: '2026-12-23T00:00:00Z' })
  assert.equal((await q('select count(*)::int n from relay.account_payments'))[0].n, 1)
})

test('#6716 實跑：兩張表只有登記的欄位，沒有放卡號的地方', { skip }, async () => {
  const { q } = await boot()
  const cols = async t => (await q(`select attname from pg_attribute where attrelid = $1::regclass and attnum > 0 and not attisdropped order by attnum`, [t])).map(r => r.attname)
  assert.deepEqual(await cols('relay.account_plans'), ['user_id', 'plan', 'next_plan', 'status', 'period_end', 'provider_sub', 'updated_at'])
  assert.deepEqual(await cols('relay.account_payments'), ['order_no', 'user_id', 'plan', 'amount_twd', 'status', 'provider_trade_no', 'created_at', 'paid_at'])
})

test('#6716 實跑：讀取只回指定帳號自己的，別的帳號有付費也照樣是免費版', { skip }, async () => {
  const { read, plan } = await boot()
  await plan(U2, 'active', '10 days', '方案乙', 'sub-2')
  assert.deepEqual(await read(U1), FREE)
  assert.equal((await read(U2)).plan, '方案乙')
  assert.deepEqual(Object.keys(await read(U2)).sort(), ['free', 'next_plan', 'period_end', 'plan', 'status'])
})

test('#6716 實跑：匿名與登入角色不能讀寫兩張表，也不能呼叫讀取函式', { skip }, async () => {
  const { db, q, plan, pay } = await boot()
  await plan(U1, 'active', '10 days')
  await pay('C1')
  for (const role of ['anon', 'authenticated']) {
    for (const t of TABLES) {
      for (const p of ['select', 'insert', 'update', 'delete']) {
        assert.equal((await q(`select has_table_privilege('${role}', '${t}', '${p}') v`))[0].v, false, `${role} ${t} ${p}`)
      }
    }
    await db.exec(`set role ${role}`)
    try {
      for (const t of TABLES) await assert.rejects(db.query(`select * from ${t}`), /permission denied/, role)
      await assert.rejects(db.query(`select public.asn_account_plan('${U1}')`), /permission denied/, role)
    } finally { await db.exec('reset role') }
  }
})

test('#6716 實跑：就算有人誤開了表的權限，列級保護仍讓登入角色一列都讀不到', { skip }, async () => {
  const { db, q, plan, pay } = await boot()
  await plan(U1, 'active', '10 days')
  await pay('D1')
  await db.exec('begin')
  try {
    await db.exec(`grant usage on schema relay to authenticated; grant select on ${TABLES.join(', ')} to authenticated; set local role authenticated`)
    for (const t of TABLES) assert.equal((await q(`select count(*)::int n from ${t}`))[0].n, 0, t)
  } finally { await db.exec('rollback') }
})

test('#6716 實跑：節點金鑰走的後台角色不能直接讀表，能碰到這兩張表的函式只有一支，而且只收帳號', { skip }, async () => {
  const { db, q, plan } = await boot()
  await plan(U1, 'active', '10 days')
  await db.exec('set role service_role')
  try {
    for (const t of TABLES) await assert.rejects(db.query(`select * from ${t}`), /permission denied/)
    assert.equal((await q(`select public.asn_account_plan('${U1}') r`))[0].r.free, false)
  } finally { await db.exec('reset role') }
  assert.deepEqual(await q(`select p.oid::regprocedure::text f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'relay') and p.prosrc ~ 'account_plans|account_payments|asn_account_plan'`), [{ f: 'asn_account_plan(uuid)' }])
})

test('#6716 實跑：帳號刪掉時方案那一列跟著刪，付款紀錄留著、只清掉帳號', { skip }, async () => {
  const { q, plan, pay } = await boot()
  await plan(U1, 'active', '10 days')
  await plan(U2, 'active', '10 days')
  await pay('E1', U1)
  await q(`delete from auth.users where id = '${U1}'`)
  assert.deepEqual(await q('select user_id from relay.account_plans'), [{ user_id: U2 }])
  assert.deepEqual(await q('select order_no, user_id from relay.account_payments'), [{ order_no: 'E1', user_id: null }])
})

const present = async q => (await q(`select to_regclass('relay.account_plans') is not null a, to_regclass('relay.account_payments') is not null b, to_regprocedure('${FN}') is not null c`))[0]
const ALL = { a: true, b: true, c: true }

test('#6716 實跑：回復檔有付款紀錄時整份不動；沒有時全拿掉，再套一次照樣能用', { skip }, async () => {
  const { db, q, read, pay } = await boot()
  await pay('F1')
  await assert.rejects(db.exec(down), /account_payments has rows/)
  await db.exec('rollback')
  assert.deepEqual(await present(q), ALL)
  await q('delete from relay.account_payments')
  await db.exec(down)
  assert.deepEqual(await present(q), { a: false, b: false, c: false })
  await db.exec(mig)
  assert.deepEqual(await present(q), ALL)
  assert.deepEqual(await read(U1), FREE)
})

test('#6716 實跑：沒有付款紀錄、只有方案時，回復檔也整份不動，方案與訂閱代號還在', { skip }, async () => {
  const { db, q, plan } = await boot()
  await plan(U1, 'active', '10 days', '方案甲', 'sub-9')
  await assert.rejects(db.exec(down), /account_plans has rows/)
  await db.exec('rollback')
  assert.deepEqual(await present(q), ALL)
  assert.deepEqual(await q('select user_id, plan, provider_sub from relay.account_plans'), [{ user_id: U1, plan: '方案甲', provider_sub: 'sub-9' }])
})
