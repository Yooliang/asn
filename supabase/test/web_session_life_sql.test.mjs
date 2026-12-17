import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261217300000_web_session_life.sql'
const files = migrationFiles()
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const squash = s => code(s).replace(/\s+/g, ' ').trim().toLowerCase()
const body = (sql, qname) => {
  const low = sql.toLowerCase()
  const s = low.indexOf(`create or replace function ${qname}(`)
  assert.ok(s >= 0, qname)
  return sql.slice(s, low.indexOf('$function$;', low.indexOf('$function$', s) + 10) + 11)
}

const REPLACED = { 'public.asn_relay_web_touch': '20261119200000_web_sessions.sql', 'public.asn_relay_web_sessions_list': '20261119200000_web_sessions.sql' }
const NEW_PUBLIC = ['public.asn_relay_web_logout_one(uuid, text)', 'public.asn_relay_web_session_valid(uuid)', 'public.asn_relay_device_web_sessions(uuid, text)', 'public.asn_relay_device_web_logout(uuid, text, text)']
const NEW_RELAY = ['relay.web_idle_timeout()', 'relay.web_end_sessions(uuid, uuid[], text)']

test('靜態：版本號沒撞；被換掉的兩支函式上一版是誰；回復檔逐字等於上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 15))).length, 1, '版本號沒撞')
  for (const [fn, prev] of Object.entries(REPLACED)) {
    const defines = files.filter(f => f < F && readMigration(f).toLowerCase().includes(`create or replace function ${fn}(`))
    assert.equal(defines.at(-1), prev, `${fn} 本張之前最後一次定義`)
    assert.equal(squash(body(down, fn)), squash(body(readMigration(prev), fn)), `${fn} 回復檔逐字＝上一版`)
  }
})

test('靜態：新函式只授權 service_role；回復檔拿掉全部新函式；閒置時間只寫在一處常數', () => {
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(code(sql), /grant [^;]*to (anon|authenticated|public)/i)
    assert.doesNotMatch(code(sql), /drop table|truncate|alter table|delete from/i)
  }
  for (const sig of [...NEW_PUBLIC, ...NEW_RELAY]) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(down.includes(`drop function if exists ${sig};`), `回復檔拿掉 ${sig}`)
  }
  for (const sig of NEW_PUBLIC) assert.ok(mig.includes(`grant execute on function ${sig} to service_role;`), sig)
  assert.equal(code(mig).match(/interval '\d+ days?'/g).length, 1, '閒置時間只有一處')
  assert.equal(code(mig).match(/relay\.web_idle_timeout\(\)/g).length >= 5, true)
  assert.equal(squash(body(mig, 'relay.web_idle_timeout')).match(/interval '(\d+ \w+)'/)[1], '7 days')
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111'
const U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const H1 = 'a'.repeat(64)
const H2 = 'b'.repeat(64)
const S = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

async function boot(include = f => f <= F) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(include)) await db.exec(runnable(readMigration(f)))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '別人');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('pc1', '工作機', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('pc2', '別台', 'k2', 'bell-pc2', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows');`)
  const one = async (sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
  const touch = (s, h = H1, u = U1) => one(`public.asn_relay_web_touch($1::uuid, $2::uuid, $3, '瀏覽器', true)`, [u, s, h])
  const ok = async (s, h = H1, u = U1) => (await touch(s, h, u)).error ?? 'ok'
  const nodeOf = async s => (await db.query(`select node_id from relay.web_sessions where session_id = $1`, [s])).rows[0].node_id
  const idle = (s, ago) => db.query(`update relay.web_sessions set last_seen_at = now() - $2::interval where session_id = $1`, [s, ago])
  return { db, one, touch, ok, nodeOf, idle }
}
const OLD = f => f < F

test('實跑 1：同一個瀏覽器新登入，舊登入失效；別的瀏覽器不受影響；舊程式上舊登入還能用（會紅）', { skip }, async () => {
  const run = async include => {
    const b = await boot(include)
    await b.touch(S(1), H1); await b.touch(S(3), H2); await b.touch(S(2), H1)
    return [await b.ok(S(1), H1), await b.ok(S(2), H1), await b.ok(S(3), H2)]
  }
  assert.deepEqual(await run(), ['signed_out', 'ok', 'ok'])
  assert.deepEqual(await run(OLD), ['ok', 'ok', 'ok'])
})

test('實跑 1：被取代的網頁節點撤銷、留一筆登出紀錄；別人的同一個瀏覽器代號不會被取代', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1), H1); await b.touch(S(9), H1, U2); await b.touch(S(2), H1)
  const n1 = await b.nodeOf(S(1))
  assert.equal((await b.db.query(`select status from relay.nodes where id = $1`, [n1])).rows[0].status, 'revoked')
  const ev = (await b.db.query(`select detail from relay.account_events where event = 'web_logout' and user_id = $1`, [U1])).rows
  assert.deepEqual(ev.map(e => [e.detail.reason, e.detail.nodes]), [['replaced', [n1]]])
  assert.equal(await b.ok(S(9), H1, U2), 'ok')
})

test('實跑 2：閒置超過常數就失效（節點撤銷、清單標登出）；沒超過照常；舊程式上閒置的還能用（會紅）', { skip }, async () => {
  const run = async include => {
    const b = await boot(include)
    await b.touch(S(1)); await b.touch(S(2), H2)
    await b.idle(S(1), '7 days 1 minute'); await b.idle(S(2), '6 days 23 hours')
    return { b, got: [await b.ok(S(1)), await b.ok(S(2), H2)] }
  }
  const { b, got } = await run()
  assert.deepEqual(got, ['signed_out', 'ok'])
  assert.equal((await b.db.query(`select status from relay.nodes where id = $1`, [await b.nodeOf(S(1))])).rows[0].status, 'revoked')
  assert.deepEqual((await run(OLD)).got, ['ok', 'ok'])
})

test('實跑 2：清單裡沒被碰過的閒置登入也標成已登出；新登入前先清掉閒置的，不被 10 個上限卡住（舊程式會卡）', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.idle(S(1), '8 days')
  const list = await b.one(`public.asn_relay_web_sessions_list($1::uuid, null)`, [U1])
  assert.equal(list.length, 1); assert.ok(list[0].signed_out_at, '閒置的標成已登出')
  const cap = async include => {
    const c = await boot(include)
    for (let i = 1; i <= 10; i++) { await c.touch(S(i), String(i % 10).repeat(64)); await c.idle(S(i), '8 days') }
    return await c.ok(S(11), 'f'.repeat(64))
  }
  assert.equal(await cap(), 'ok')
  assert.equal(await cap(OLD), 'too_many')
})

test('實跑 3、4：登出一筆只影響那一筆；別人帳號的那筆一律 not_found 且照常可用；重複登出不出錯', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.touch(S(2), H2); await b.touch(S(9), H1, U2)
  const r = await b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, await b.nodeOf(S(1))])
  assert.equal(r.count, 1); assert.equal(r.bell_topics.length, 1)
  assert.deepEqual([await b.ok(S(1)), await b.ok(S(2), H2)], ['signed_out', 'ok'])
  assert.deepEqual(await b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, await b.nodeOf(S(9))]), { error: 'not_found' })
  assert.equal(await b.ok(S(9), H1, U2), 'ok')
  assert.deepEqual(await b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, await b.nodeOf(S(1))]), { count: 0, bell_topics: [] })
})

test('實跑 5：電腦與手機用自己的節點叫得到清單、登出一筆與全部；別人的節點、網頁節點叫不到', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.touch(S(2), H2)
  const list = await b.one(`public.asn_relay_device_web_sessions($1::uuid, 'pc1')`, [U1])
  assert.deepEqual(list.sessions.map(s => s.node).sort(), [await b.nodeOf(S(1)), await b.nodeOf(S(2))].sort())
  assert.deepEqual(await b.one(`public.asn_relay_device_web_sessions($1::uuid, 'pc2')`, [U1]), { error: 'not_found' })
  assert.deepEqual(await b.one(`public.asn_relay_device_web_sessions($1::uuid, $2)`, [U1, await b.nodeOf(S(1))]), { error: 'not_found' })
  assert.deepEqual(await b.one(`public.asn_relay_device_web_logout($1::uuid, $2, $3)`, [U1, await b.nodeOf(S(2)), await b.nodeOf(S(1))]), { error: 'not_found' })
  const one = await b.one(`public.asn_relay_device_web_logout($1::uuid, 'pc1', $2)`, [U1, await b.nodeOf(S(1))])
  assert.equal(one.count, 1)
  assert.deepEqual([await b.ok(S(1)), await b.ok(S(2), H2)], ['signed_out', 'ok'])
  const all = await b.one(`public.asn_relay_device_web_logout($1::uuid, 'pc1', null)`, [U1])
  assert.equal(all.count, 1)
  assert.equal(await b.ok(S(2), H2), 'signed_out')
})

test('實跑 6：登入有效判斷：有效、單一登出後、被取代後、閒置後、不認識、空值', { skip }, async () => {
  const b = await boot()
  const valid = s => b.one(`public.asn_relay_web_session_valid($1::uuid)`, [s])
  await b.touch(S(1)); await b.touch(S(2), H2); await b.touch(S(3), 'c'.repeat(64))
  assert.equal(await valid(S(1)), true)
  await b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, await b.nodeOf(S(1))])
  assert.equal(await valid(S(1)), false, '登出後')
  await b.touch(S(4), H2)
  assert.equal(await valid(S(2)), false, '被取代後')
  await b.idle(S(3), '7 days 1 minute')
  assert.equal(await valid(S(3)), false, '閒置後（還沒被碰過也算）')
  assert.equal(await valid(S(4)), true)
  assert.equal(await valid(S(99)), false)
  assert.equal(await b.one(`public.asn_relay_web_session_valid(null)`), false)
})

test('實跑：新函式 anon／authenticated 叫不到', { skip }, async () => {
  const b = await boot()
  for (const sig of [...NEW_PUBLIC, ...NEW_RELAY]) {
    for (const role of ['anon', 'authenticated']) assert.equal(await b.one(`has_function_privilege('${role}', '${sig}', 'execute')`), false, `${role} ${sig}`)
  }
  for (const sig of NEW_PUBLIC) assert.equal(await b.one(`has_function_privilege('service_role', '${sig}', 'execute')`), true, sig)
})

test('實跑：套回復檔後兩支函式回到上一版、新函式都拿掉；登入照舊能用', { skip }, async () => {
  const defOf = async (db, fn) => squash((await db.query(`select pg_get_functiondef('${fn}'::regproc) d`)).rows[0].d)
  const before = await boot(OLD)
  const after = await boot()
  await after.db.exec(down)
  for (const fn of Object.keys(REPLACED)) assert.equal(await defOf(after.db, fn), await defOf(before.db, fn), fn)
  for (const sig of [...NEW_PUBLIC, ...NEW_RELAY]) {
    assert.equal(await after.one(`to_regprocedure('${sig}') is null`), true, sig)
  }
  assert.equal(await after.ok(S(1)), 'ok')
})
