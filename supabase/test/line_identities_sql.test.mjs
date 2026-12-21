import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261221610000_line_identities.sql'
const files = migrationFiles()
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const L1 = 'U' + 'a'.repeat(32)
const L2 = 'U' + 'b'.repeat(32)
const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const H = c => c.repeat(64)

async function boot() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(x => x <= F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y')`)
  return { db, one: async (sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r }
}

test('#4386 靜態：只授權 service_role；四支函式與兩張表都在；回復檔把它們全拿掉', () => {
  for (const fn of ['asn_relay_line_login_hit(text, text, integer, integer)', 'asn_relay_line_identity_find(text)', 'asn_relay_line_identity_bind(text, uuid, text)', 'asn_relay_line_identity_unbind(uuid)']) {
    assert.ok(mig.includes(`revoke all on function public.${fn} from public, anon, authenticated;`), fn)
    assert.ok(mig.includes(`grant execute on function public.${fn} to service_role;`), fn)
    assert.ok(down.includes(`drop function if exists public.${fn};`), fn)
  }
  for (const t of ['relay.line_identities', 'relay.line_login_hits']) {
    assert.ok(mig.includes(`alter table ${t} enable row level security;`), t)
    assert.ok(mig.includes(`revoke all on ${t} from public, anon, authenticated;`), t)
    assert.ok(down.includes(`drop table if exists ${t};`), t)
  }
})

test('#4386 實跑：第一次綁定記下一筆、再綁同一個 LINE 回原本的帳號；一個帳號只能對一個 LINE', { skip }, async () => {
  const { one } = await boot()
  const first = await one(`public.asn_relay_line_identity_bind($1, $2::uuid, 'line-a@line.invalid')`, [L1, U1])
  assert.deepEqual(first, { user_id: U1, auth_email: 'line-a@line.invalid', created: true })
  const again = await one(`public.asn_relay_line_identity_bind($1, $2::uuid, 'line-x@line.invalid')`, [L1, U2])
  assert.deepEqual(again, { user_id: U1, auth_email: 'line-a@line.invalid', created: false })
  const found = await one(`public.asn_relay_line_identity_find($1)`, [L1])
  assert.deepEqual(found, { user_id: U1, auth_email: 'line-a@line.invalid' })
  assert.deepEqual(await one(`public.asn_relay_line_identity_find($1)`, [L2]), { user_id: null, auth_email: null })
  await assert.rejects(one(`public.asn_relay_line_identity_bind($1, $2::uuid, 'line-b@line.invalid')`, [L2, U1]), /line_identities_user_key|duplicate/)
  await assert.rejects(one(`public.asn_relay_line_identity_bind($1, $2::uuid, 'line-a@line.invalid')`, [L2, U2]), /line_identities_email_key|duplicate/)
})

test('#4386 實跑：格式不對的 LINE 代號與空的值一律 bad_request，不寫入', { skip }, async () => {
  const { db, one } = await boot()
  for (const bad of ['', 'u' + 'a'.repeat(32), 'U' + 'A'.repeat(32), 'U' + 'a'.repeat(31), null]) {
    assert.equal((await one(`public.asn_relay_line_identity_find($1)`, [bad])).error, 'bad_request')
    assert.equal((await one(`public.asn_relay_line_identity_bind($1, $2::uuid, 'line-a@line.invalid')`, [bad, U1])).error, 'bad_request')
  }
  assert.equal((await one(`public.asn_relay_line_identity_bind($1, $2::uuid, null)`, [L1, U1])).error, 'bad_request')
  assert.equal((await db.query('select count(*)::int n from relay.line_identities')).rows[0].n, 0)
})

test('#4386 實跑：解除綁定把那一筆刪掉，回刪了幾筆；沒有的回 0', { skip }, async () => {
  const { db, one } = await boot()
  await one(`public.asn_relay_line_identity_bind($1, $2::uuid, 'line-a@line.invalid')`, [L1, U1])
  await one(`public.asn_relay_line_identity_bind($1, $2::uuid, 'line-b@line.invalid')`, [L2, U2])
  assert.deepEqual(await one(`public.asn_relay_line_identity_unbind($1::uuid)`, [U1]), { removed: 1 })
  assert.deepEqual(await one(`public.asn_relay_line_identity_unbind($1::uuid)`, [U1]), { removed: 0 })
  assert.deepEqual((await db.query('select line_user_id from relay.line_identities')).rows, [{ line_user_id: L2 }])
})

test('#4386 實跑：限流——來源與 LINE 使用者各算各的，超過才回 rate_limited；一小時前的不算', { skip }, async () => {
  const { db, one } = await boot()
  const hit = (ip, line, ipMax = 3, lineMax = 2) => one(`public.asn_relay_line_login_hit($1, $2, $3, $4)`, [ip, line, ipMax, lineMax])
  for (let i = 0; i < 3; i++) assert.deepEqual(await hit(H('a'), null), { ok: true })
  assert.deepEqual(await hit(H('a'), null), { error: 'rate_limited' })
  assert.deepEqual(await hit(H('b'), null), { ok: true })
  assert.deepEqual(await hit(H('c'), H('1')), { ok: true })
  assert.deepEqual(await hit(H('d'), H('1')), { ok: true })
  assert.deepEqual(await hit(H('e'), H('1')), { error: 'rate_limited' })
  assert.deepEqual(await hit(H('f'), H('2')), { ok: true })
  await db.query(`update relay.line_login_hits set at = now() - interval '2 hours'`)
  assert.deepEqual(await hit(H('a'), null), { ok: true })
  assert.equal((await db.query('select count(*)::int n from relay.line_login_hits')).rows[0].n, 1)
  assert.equal((await hit('壞', null)).error, 'bad_request')
})

test('#4386 實跑：一般角色讀不到身分表與限流表', { skip }, async () => {
  const { db, one } = await boot()
  await one(`public.asn_relay_line_identity_bind($1, $2::uuid, 'line-a@line.invalid')`, [L1, U1])
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`)
    await assert.rejects(db.query('select * from relay.line_identities'), /permission denied/, role)
    await assert.rejects(db.query('select * from relay.line_login_hits'), /permission denied/, role)
    await assert.rejects(db.query(`select public.asn_relay_line_identity_find('${L1}')`), /permission denied/, role)
    await db.exec('reset role')
  }
})

test('#4386 實跑：帳號從身分系統刪掉時，LINE 身分那一筆跟著刪；沒有的帳號記不進身分表', { skip }, async () => {
  const { db, one } = await boot()
  await one(`public.asn_relay_line_identity_bind($1, $2::uuid, 'line-a@line.invalid')`, [L1, U1])
  await one(`public.asn_relay_line_identity_bind($1, $2::uuid, 'line-b@line.invalid')`, [L2, U2])
  await db.exec(`delete from auth.users where id = '${U1}'`)
  assert.deepEqual((await db.query('select line_user_id from relay.line_identities')).rows, [{ line_user_id: L2 }])
  assert.deepEqual(await one(`public.asn_relay_line_identity_find($1)`, [L1]), { user_id: null, auth_email: null })
  await assert.rejects(one(`public.asn_relay_line_identity_bind($1, $2::uuid, 'line-c@line.invalid')`, [L1, '33333333-3333-4333-8333-333333333333']), /foreign key|violates/)
})
