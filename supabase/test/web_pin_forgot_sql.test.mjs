import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261225320000_web_pin_forgot.sql'
const files = migrationFiles()
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PREV = '20261225310000_web_pin.sql'
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const T2 = 'bbbbbbbb-0000-4000-8000-000000000002'
const H = n => String(n).repeat(64)
const S = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const PIN = 'a1'.repeat(32)
const NEW = 'b2'.repeat(32)
const BAD = 'c3'.repeat(32)

async function boot(last = F) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(f => f <= last)) await db.exec(runnable(readMigration(f)))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '別人');
    insert into relay.nodes(id, name, key_hash, bell_topic, status, tenant_id, owner_user, machine)
      values ('npc1', '電腦', 'k1', 'b1', 'active', '${T1}', '${U1}', 'm'), ('npc2', '別人的電腦', 'k2', 'b2', 'active', '${T2}', '${U2}', 'm');`)
  const one = async (sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
  const touch = (s, h = H(1), u = U1, pin = true) => one(`public.asn_relay_web_touch($1::uuid, $2::uuid, $3, '瀏覽器', true, $4)`, [u, s, h, pin])
  const pinOf = async (...a) => { const r = await touch(...a); return r.error ?? r.pin ?? 'open' }
  const said = r => { const { nodes, notice, ...rest } = r; return rest }
  const raw = (s, o, hash = null, old = null, u = U1) => one(`public.asn_relay_web_pin($1::uuid, $2::uuid, $3, $4, $5)`, [u, s, o, hash, old])
  const op = async (...a) => said(await raw(...a))
  const aged = (s, ago) => db.query(`update relay.web_sessions set first_seen_at = now() - $2::interval where session_id = $1`, [s, ago])
  const events = async () => (await db.query(`select event from relay.account_events where user_id = '${U1}' and event like 'web_pin%' order by id`)).rows.map(r => r.event)
  return { db, one, touch, pinOf, op, raw, aged, events }
}

test('#7891 忘記 PIN 靜態：新函式只給後台；回復檔把函式逐字換回上一版', () => {
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)/i)
  const old = readMigration(PREV), i = old.indexOf('create or replace function public.asn_relay_web_pin(')
  assert.ok(down.includes(old.slice(i, old.indexOf('$function$;', i))))
})

test('#7891 實跑：剛重新登入的那一筆可以直接設新的 PIN；錯太多次在等的也行；舊的不能用、別的網頁都鎖住', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.op(S(1), 'set', PIN)
  const other = (await b.touch(S(2), H(2))).node.id; await b.op(S(2), 'open', PIN)
  const mine = (await b.touch(S(3), H(3))).node.id
  for (let i = 0; i < 5; i++) await b.op(S(3), 'open', BAD)
  assert.equal((await b.touch(S(3), H(3))).pin, 'wait')
  const r = await b.raw(S(3), 'forgot', NEW)
  assert.equal(r.ok, true); assert.ok(r.nodes.includes(other)); assert.equal(r.notice.notify, 'sent')
  assert.equal(await b.pinOf(S(3), H(3)), 'open')
  assert.equal(await b.pinOf(S(1)), 'enter'); assert.equal(await b.pinOf(S(2), H(2)), 'enter')
  assert.deepEqual(await b.op(S(2), 'open', PIN), { error: 'pin_wrong', left: 4 })
  assert.deepEqual(await b.op(S(2), 'open', NEW), { ok: true })
  assert.deepEqual(await b.events(), ['web_pin_set', 'web_pin_wait', 'web_pin_reset'])
  const mail = (await b.db.query(`select to_node, body from relay.messages where kind = 'notice:web_login' and body like '%PIN 重設了%'`)).rows
  const told = mail.map(m => m.to_node)
  assert.ok(told.includes('npc1') && told.includes(other)); assert.ok(!told.includes(mine)); assert.match(mail[0].body, /如果不是你/)
})

test('#7891 實跑：鎖住的畫面不能直接重設，要重新登入：打開過的、登入超過 10 分鐘的都不收，PIN 不變', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.op(S(1), 'set', PIN); await b.op(S(1), 'lock')
  assert.deepEqual(await b.op(S(1), 'forgot', NEW), { error: 'pin_stale' })
  await b.touch(S(2), H(2)); await b.op(S(2), 'open', PIN); await b.op(S(2), 'lock')
  assert.deepEqual(await b.op(S(2), 'forgot', NEW), { error: 'pin_stale' })
  await b.touch(S(3), H(3)); await b.aged(S(3), '10 minutes 1 second')
  assert.deepEqual(await b.op(S(3), 'forgot', NEW), { error: 'pin_stale' })
  assert.deepEqual(await b.op(S(3), 'open', PIN), { ok: true })
  await b.touch(S(4), H(4)); await b.aged(S(4), '9 minutes')
  assert.deepEqual(await b.op(S(4), 'forgot', NEW), { ok: true })
})

test('#7891 實跑：還沒有 PIN 時等於建立；別人的登入、LINE 的帳號、同時帶舊的都不收；原本的改法照舊', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1))
  assert.deepEqual(await b.op(S(1), 'forgot', PIN, NEW), { error: 'bad_request' })
  assert.deepEqual(await b.op(S(1), 'forgot', null), { error: 'bad_request' })
  assert.deepEqual(await b.op(S(1), 'forgot', NEW, null, U2), { error: 'not_found' })
  assert.deepEqual(await b.raw(S(1), 'forgot', PIN), { ok: true, nodes: [] })
  assert.deepEqual(await b.op(S(1), 'set', NEW), { error: 'pin_exists' })
  assert.deepEqual(await b.op(S(1), 'set', NEW, BAD), { error: 'pin_wrong', left: 4 })
  assert.deepEqual(await b.op(S(1), 'set', NEW, PIN), { ok: true })
  await b.db.query(`insert into relay.line_identities(line_user_id, user_id, auth_email) values ($1, $2, 'l@line.invalid')`, ['U' + 'a'.repeat(32), U2])
  await b.touch(S(9), H(9), U2)
  assert.deepEqual(await b.op(S(9), 'forgot', PIN, null, U2), { error: 'pin_free' })
})

test('#7891 實跑：升級前就打開著的登入不能重設；回復檔套回去就沒有這條路，原本的照常', { skip }, async () => {
  const b = await boot(PREV)
  await b.touch(S(1)); await b.op(S(1), 'set', PIN)
  await b.db.exec(runnable(mig))
  assert.deepEqual(await b.op(S(1), 'forgot', NEW), { error: 'pin_stale' })
  await b.db.exec(runnable(down))
  assert.deepEqual(await b.op(S(1), 'forgot', NEW), { error: 'bad_request' })
  assert.deepEqual(await b.op(S(1), 'open', PIN), { ok: true })
})
