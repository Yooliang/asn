import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261225310000_web_pin.sql'
const files = migrationFiles()
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const before = { asn_relay_web_touch: '20261224380000_web_ended_nodes.sql', asn_relay_web_sessions_list: '20261221545000_web_idle_choice.sql', asn_relay_web_sessions_purge: '20261221545000_web_idle_choice.sql' }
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

async function boot() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(f => f <= F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '別人');
    insert into relay.nodes(id, name, key_hash, bell_topic, status, tenant_id, owner_user, machine)
      values ('npc1', '電腦', 'k1', 'b1', 'active', '${T1}', '${U1}', 'm'), ('npc2', '別人的電腦', 'k2', 'b2', 'active', '${T2}', '${U2}', 'm');`)
  const one = async (sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
  const touch = (s, h = H(1), u = U1, pin = true) => one(`public.asn_relay_web_touch($1::uuid, $2::uuid, $3, '瀏覽器', true, $4)`, [u, s, h, pin])
  const pinOf = async (...a) => { const r = await touch(...a); return r.error ?? r.pin ?? 'open' }
  const said = r => { const { nodes, ...rest } = r; return rest }
  const raw = (s, o, hash = null, old = null, u = U1) => one(`public.asn_relay_web_pin($1::uuid, $2::uuid, $3, $4, $5)`, [u, s, o, hash, old])
  const op = async (...a) => said(await raw(...a))
  const rawDevice = (hash, actor = 'npc1', u = U1) => one(`public.asn_relay_device_web_pin_set($1::uuid, $2, $3)`, [u, actor, hash])
  const device = async (...a) => said(await rawDevice(...a))
  const idle = (s, ago) => db.query(`update relay.web_sessions set last_seen_at = now() - $2::interval where session_id = $1`, [s, ago])
  const later = ago => db.query(`update relay.web_pins set locked_until = locked_until - $1::interval`, [ago])
  return { db, one, touch, pinOf, op, raw, rawDevice, device, idle, later }
}

test('#7891 靜態：新函式只給後台；回復檔把三個改過的函式逐字換回上一版', () => {
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)/i)
  for (const [name, file] of Object.entries(before)) {
    const old = readMigration(file), i = old.indexOf(`create or replace function public.${name}`)
    assert.ok(down.includes(old.slice(i, old.indexOf('$function$;', i))), name)
  }
})

test('#7891 實跑：還沒設 PIN 的登入要先建立；建立後這一筆就能用，別的瀏覽器要輸入', { skip }, async () => {
  const b = await boot()
  assert.equal(await b.pinOf(S(1)), 'create')
  assert.deepEqual(await b.op(S(1), 'lock'), { ok: true, pin: 'create' })
  assert.deepEqual(await b.op(S(1), 'set', PIN), { ok: true })
  assert.equal(await b.pinOf(S(1)), 'open')
  assert.equal(await b.pinOf(S(2), H(2)), 'enter')
  assert.deepEqual(await b.op(S(2), 'open', PIN), { ok: true })
  assert.equal(await b.pinOf(S(2), H(2)), 'open')
  assert.equal(await b.pinOf(S(9), H(9), U2), 'create')
})

test('#7891 實跑：鎖住後要重新輸入；重新登入也一樣要輸入，不會變成重新建立', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.op(S(1), 'set', PIN)
  assert.deepEqual(await b.op(S(1), 'lock'), { ok: true, pin: 'enter' })
  assert.equal(await b.pinOf(S(1)), 'enter')
  assert.equal(await b.pinOf(S(3)), 'enter')
  assert.deepEqual(await b.op(S(3), 'set', NEW), { error: 'pin_exists' })
  assert.deepEqual(await b.op(S(3), 'open', PIN), { ok: true })
})

test('#7891 實跑：太久沒用只鎖住、不登出；沒設 PIN 的照舊登出；排程清理也不收鎖住的', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.op(S(1), 'set', PIN); await b.touch(S(9), H(9), U2)
  await b.idle(S(1), '5 hours'); await b.idle(S(9), '5 hours')
  await b.one(`public.asn_relay_web_sessions_purge()`)
  assert.equal((await b.one(`public.asn_relay_web_sessions_list($1::uuid, null)`, [U1]))[0].signed_out_at, null)
  assert.equal(await b.pinOf(S(1)), 'enter')
  assert.equal(await b.pinOf(S(9), H(9), U2), 'signed_out')
  await b.db.query(`update relay.web_sessions set first_seen_at = now() - interval '15 days' where session_id = $1`, [S(1)])
  assert.equal(await b.pinOf(S(1)), 'signed_out')
})

test('#7891 實跑：錯 5 次要等 15 分鐘，等的時候連對的也不收，換一筆登入也一樣；時間到重新算', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.op(S(1), 'set', PIN); await b.op(S(1), 'lock'); await b.touch(S(2), H(2))
  for (const left of [4, 3, 2, 1]) assert.deepEqual(await b.op(S(left % 2 ? 1 : 2), 'open', BAD), { error: 'pin_wrong', left })
  assert.deepEqual(await b.op(S(1), 'open', BAD), { error: 'pin_wait', seconds: 900 })
  assert.equal((await b.op(S(2), 'open', PIN)).error, 'pin_wait')
  assert.equal((await b.touch(S(2), H(2))).pin, 'wait')
  await b.later('15 minutes 1 second')
  assert.equal(await b.pinOf(S(2), H(2)), 'enter')
  assert.deepEqual(await b.op(S(2), 'open', BAD), { error: 'pin_wrong', left: 4 })
  assert.deepEqual(await b.op(S(2), 'open', PIN), { ok: true })
  await b.op(S(2), 'lock')
  assert.deepEqual(await b.op(S(2), 'open', BAD), { error: 'pin_wrong', left: 4 })
})

test('#7891 實跑：改 PIN 要先給對舊的，改完別的瀏覽器都鎖住', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.op(S(1), 'set', PIN); await b.touch(S(2), H(2)); await b.op(S(2), 'open', PIN)
  assert.deepEqual(await b.op(S(1), 'set', NEW, BAD), { error: 'pin_wrong', left: 4 })
  assert.deepEqual(await b.op(S(1), 'set', NEW, PIN), { ok: true })
  assert.equal(await b.pinOf(S(1)), 'open')
  assert.equal(await b.pinOf(S(2), H(2)), 'enter')
  assert.deepEqual(await b.op(S(2), 'open', NEW), { ok: true })
})

test('#7891 實跑：手機或電腦可以直接設新的 PIN；不是本人的設備、網頁節點都不行', { skip }, async () => {
  const b = await boot()
  const web = (await b.touch(S(1))).node.id
  await b.op(S(1), 'set', PIN); await b.op(S(1), 'lock')
  for (let i = 0; i < 5; i++) await b.op(S(1), 'open', BAD)
  assert.deepEqual(await b.device(NEW, 'npc2'), { error: 'not_owner' })
  assert.deepEqual(await b.device(NEW, web), { error: 'not_owner' })
  assert.deepEqual(await b.device(NEW), { ok: true })
  assert.equal(await b.pinOf(S(1)), 'enter')
  assert.equal((await b.op(S(1), 'open', PIN)).error, 'pin_wrong')
  assert.deepEqual(await b.op(S(1), 'open', NEW), { ok: true })
  await b.device(PIN)
  assert.equal(await b.pinOf(S(1)), 'enter')
})

test('#7891 實跑：從 LINE 進來的帳號不用 PIN；別人的登入、登出的登入、格式不對都不收', { skip }, async () => {
  const b = await boot()
  await b.db.query(`insert into relay.line_identities(line_user_id, user_id, auth_email) values ($1, $2, 'l@line.invalid')`, ['U' + 'a'.repeat(32), U2])
  assert.equal(await b.pinOf(S(9), H(9), U2), 'open')
  assert.deepEqual(await b.op(S(9), 'lock', null, null, U2), { ok: true })
  await b.touch(S(1))
  assert.deepEqual(await b.op(S(1), 'set', PIN, null, U2), { error: 'not_found' })
  assert.deepEqual(await b.op(S(8), 'set', PIN), { error: 'not_found' })
  for (const bad of ['123456', '', null]) assert.deepEqual(await b.op(S(1), 'set', bad), { error: 'bad_request' })
  assert.deepEqual(await b.op(S(1), 'drop', PIN), { error: 'bad_request' })
  await b.one(`public.asn_relay_web_logout_all($1::uuid)`, [U1])
  assert.deepEqual(await b.op(S(1), 'set', PIN), { error: 'not_found' })
})

test('#7891 實跑：LINE 的帳號不能設 PIN，閒置照舊登出；先設好 PIN 才連上 LINE 的也一樣', { skip }, async () => {
  const b = await boot()
  const line = (u, c) => b.db.query(`insert into relay.line_identities(line_user_id, user_id, auth_email) values ($1, $2, $3)`, ['U' + c.repeat(32), u, `${c}@line.invalid`])
  await line(U2, 'a')
  assert.equal(await b.pinOf(S(9), H(9), U2), 'open')
  assert.deepEqual(await b.op(S(9), 'set', PIN, null, U2), { error: 'pin_free' })
  assert.deepEqual(await b.device(PIN, 'npc2', U2), { error: 'pin_free' })
  assert.equal((await b.db.query('select 1 from relay.web_pins')).rows.length, 0)
  await b.touch(S(1)); await b.op(S(1), 'set', PIN)
  await line(U1, 'b')
  assert.equal(await b.pinOf(S(1)), 'open')
  assert.deepEqual(await b.op(S(1), 'set', NEW, PIN), { error: 'pin_free' })
  for (const [s, h, u] of [[S(9), H(9), U2], [S(1), H(1), U1]]) {
    await b.idle(s, '8 days')
    assert.ok((await b.one(`public.asn_relay_web_sessions_list($1::uuid, $2::uuid)`, [u, s]))[0].signed_out_at)
    assert.equal(await b.pinOf(s, h, u), 'signed_out')
  }
})

test('#7891 實跑：後台沒打開時跟原本一樣：不回 PIN、閒置就登出；舊版後台少帶一個參數也照常', { skip }, async () => {
  const b = await boot()
  await b.device(PIN)
  assert.equal(await b.pinOf(S(1), H(1), U1, false), 'open')
  const r = await b.one(`public.asn_relay_web_touch(p_user => $1::uuid, p_session => $2::uuid, p_device_hash => $3, p_label => 'x', p_create => true)`, [U1, S(1), H(1)])
  assert.equal('pin' in r, false)
  await b.idle(S(1), '5 hours')
  assert.equal(await b.pinOf(S(1), H(1), U1, false), 'signed_out')
})

test('#7891 實跑：鎖住的瀏覽器佔滿 10 個時，新的登入會先收掉閒置的，不會進不來', { skip }, async () => {
  const b = await boot()
  await b.device(PIN)
  const hex = '0123456789abcdef'
  for (let i = 0; i < 10; i++) await b.touch(S(i + 1), hex[i].repeat(64))
  await b.idle(S(1), '5 hours')
  assert.equal(await b.pinOf(S(20), 'f'.repeat(64)), 'enter')
  assert.equal(await b.pinOf(S(1), H(0)), 'signed_out')
  assert.equal(await b.pinOf(S(21), 'e'.repeat(64)), 'too_many')
})

test('#7891 實跑：回復檔套回去就是原本的樣子', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.op(S(1), 'set', PIN)
  await b.db.exec(runnable(down))
  const r = await b.one(`public.asn_relay_web_touch($1::uuid, $2::uuid, $3, 'x', true)`, [U1, S(1), H(1)])
  assert.equal(r.created, false)
  await b.idle(S(1), '5 hours')
  assert.equal((await b.one(`public.asn_relay_web_touch($1::uuid, $2::uuid, $3, 'x', true)`, [U1, S(1), H(1)])).error, 'signed_out')
  assert.equal((await b.db.query(`select count(*)::int n from pg_proc where proname like '%web_pin%'`)).rows[0].n, 0)
})

test('#7891 實跑：鎖住的那幾筆交回節點，讓常駐層關連線；本來就鎖著的不重複交', { skip }, async () => {
  const b = await boot()
  const n1 = (await b.touch(S(1))).node.id, n2 = (await b.touch(S(2), H(2))).node.id
  await b.op(S(1), 'set', PIN); await b.op(S(2), 'open', PIN)
  assert.deepEqual((await b.raw(S(1), 'lock')).nodes, [n1]); assert.deepEqual((await b.raw(S(1), 'lock')).nodes, [])
  await b.op(S(1), 'open', PIN)
  assert.deepEqual((await b.raw(S(1), 'set', NEW, PIN)).nodes, [n2])
  await b.op(S(2), 'open', NEW)
  assert.deepEqual((await b.rawDevice(PIN)).nodes, [n1, n2].sort())
  await b.op(S(1), 'open', PIN); await b.idle(S(1), '5 hours')
  const r = await b.touch(S(1)); assert.equal(r.pin, 'enter'); assert.deepEqual(r.ended, { tenant: T1, nodes: [n1] })
  assert.equal('ended' in await b.touch(S(1)), false)
})
