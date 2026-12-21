import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261221545000_web_idle_choice.sql'
const files = migrationFiles()
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const T2 = 'bbbbbbbb-0000-4000-8000-000000000002'
const H1 = 'a'.repeat(64)
const H2 = 'b'.repeat(64)
const S = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const OPTIONS = [60, 240, 720, 1440, 4320, 10080]

async function boot(include = f => f <= F) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(include)) await db.exec(runnable(readMigration(f)))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '別人');`)
  const one = async (sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
  const touch = (s, h = H1, u = U1) => one(`public.asn_relay_web_touch($1::uuid, $2::uuid, $3, '瀏覽器', true)`, [u, s, h])
  const ok = async (s, h = H1, u = U1) => (await touch(s, h, u)).error ?? 'ok'
  const valid = s => one(`public.asn_relay_web_session_valid($1::uuid)`, [s])
  const idle = (s, ago) => db.query(`update relay.web_sessions set last_seen_at = now() - $2::interval where session_id = $1`, [s, ago])
  const age = (s, ago) => db.query(`update relay.web_sessions set first_seen_at = now() - $2::interval where session_id = $1`, [s, ago])
  const setIdle = (m, u = U1) => one(`public.asn_account_web_idle($1::uuid, $2::integer)`, [u, m])
  const reasons = async () => (await db.query(`select detail->>'reason' r from relay.account_events where event = 'web_logout' order by id`)).rows.map(x => x.r)
  return { db, one, touch, ok, valid, idle, age, setIdle, reasons }
}

test('#4391 靜態：新函式只給後台；回復檔拿掉新函式、舊函式逐字回到上一版', () => {
  for (const sig of ['relay.web_idle_options()', 'relay.web_idle_default()', 'relay.web_max_age()', 'relay.web_idle_for(uuid)']) {
    assert.ok(down.includes(`drop function if exists ${sig};`), sig)
  }
  assert.ok(down.includes('drop function if exists public.asn_account_web_idle(uuid, integer);'))
  assert.ok(mig.includes('grant execute on function public.asn_account_web_idle(uuid, integer) to service_role;'))
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)/i)
  assert.match(down, /create or replace function relay\.web_idle_timeout\(\)/)
})

test('#4391 實跑：沒設過就是預設 4 小時；3 小時 59 分還有效，4 小時 1 分登出且記原因 idle', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.touch(S(2), H2)
  await b.idle(S(1), '3 hours 59 minutes'); await b.idle(S(2), '4 hours 1 minute')
  assert.equal(await b.valid(S(1)), true)
  assert.equal(await b.valid(S(2)), false)
  assert.equal(await b.ok(S(1)), 'ok')
  assert.equal(await b.ok(S(2), H2), 'signed_out')
  assert.deepEqual(await b.reasons(), ['idle'])
  assert.deepEqual(await b.setIdle(null), { web_idle_minutes: 240 })
})

test('#4391 實跑：六個選項都收，其他值（30 分、0、負數、不在名單的）一律 bad_request 且設定不變', { skip }, async () => {
  const b = await boot()
  for (const m of OPTIONS) assert.deepEqual(await b.setIdle(m), { web_idle_minutes: m })
  await b.setIdle(720)
  for (const m of [30, 0, -60, 61, 100000, 241]) assert.deepEqual(await b.setIdle(m), { error: 'bad_request' }, String(m))
  assert.deepEqual(await b.setIdle(null), { web_idle_minutes: 720 })
  assert.deepEqual(await b.one(`relay.web_idle_options()`), OPTIONS)
  assert.equal(await b.one(`relay.web_idle_default()`), 240)
})

test('#4391 實跑：每一檔都照該檔算；改了設定，已登入的網頁下一個請求就用新值；別人的設定不影響我', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.touch(S(9), H1, U2)
  await b.setIdle(60)
  await b.idle(S(1), '61 minutes'); await b.idle(S(9), '61 minutes')
  assert.equal(await b.valid(S(1)), false)
  assert.equal(await b.valid(S(9)), true)
  const c = await boot()
  await c.touch(S(1))
  await c.idle(S(1), '2 hours')
  assert.equal(await c.valid(S(1)), true)
  await c.setIdle(60)
  assert.equal(await c.ok(S(1)), 'signed_out')
  for (const [m, ago] of [[1440, '23 hours'], [4320, '71 hours'], [10080, '6 days 23 hours']]) {
    const d = await boot()
    await d.touch(S(1)); await d.setIdle(m); await d.idle(S(1), ago)
    assert.equal(await d.ok(S(1)), 'ok', `${m}`)
  }
})

test('#4391 實跑：設定壞掉（不是數字、不在名單）就當沒設，用預設', { skip }, async () => {
  const b = await boot()
  for (const v of ['"abc"', '30', '"99999999"', 'true', 'null']) {
    await b.db.query(`update relay.tenants set features = jsonb_build_object('web_idle_minutes', $1::jsonb) where owner_user = $2`, [v, U1])
    assert.equal(await b.one(`extract(epoch from relay.web_idle_for($1::uuid))::int`, [U1]), 240 * 60, v)
  }
})

test('#4391 實跑：總時長 14 天：登入滿 14 天即使一直有在用也登出，原因 max_age；13 天 23 小時照常', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.touch(S(2), H2); await b.touch(S(3), '3'.repeat(64))
  await b.age(S(1), '14 days 1 minute'); await b.age(S(2), '13 days 23 hours')
  assert.equal(await b.valid(S(1)), false)
  assert.equal(await b.valid(S(2)), true)
  assert.equal(await b.ok(S(1)), 'signed_out')
  assert.equal(await b.ok(S(2), H2), 'ok')
  assert.deepEqual(await b.reasons(), ['max_age'])
  assert.equal(await b.one(`extract(epoch from relay.web_max_age())::int`), 14 * 86400)
})

test('#4391 實跑：登入清單把超時的標成登出時間；清理排程把閒置與超過總時長的都收掉', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.touch(S(2), H2); await b.touch(S(3), '3'.repeat(64))
  await b.idle(S(1), '5 hours'); await b.age(S(2), '15 days')
  const list = await b.one(`public.asn_relay_web_sessions_list($1::uuid, null)`, [U1])
  assert.equal(list.filter(x => x.signed_out_at).length, 2)
  assert.equal(list.filter(x => !x.signed_out_at).length, 1)
  await b.one(`public.asn_relay_web_sessions_purge()`)
  assert.deepEqual((await b.reasons()).sort(), ['idle', 'max_age'])
  assert.equal(await b.valid(S(3)), true)
})

test('#4391 實跑：回復檔套回去：回到固定 7 天、沒有總時長，新函式消失', { skip }, async () => {
  const b = await boot()
  await b.db.exec(runnable(down))
  await b.touch(S(1)); await b.idle(S(1), '6 days'); await b.age(S(1), '30 days')
  assert.equal(await b.ok(S(1)), 'ok')
  await b.idle(S(1), '7 days 1 minute')
  assert.equal(await b.ok(S(1)), 'signed_out')
  const left = (await b.db.query(`select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where p.proname in ('web_idle_for','web_max_age','web_idle_options','web_idle_default','asn_account_web_idle')`)).rows[0].n
  assert.equal(left, 0)
})
