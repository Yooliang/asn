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
const squash = s => code(s).replace(/\s+/g, ' ').trim()
const body = (sql, qname) => {
  const low = sql.toLowerCase()
  const s = low.indexOf(`create or replace function ${qname}(`)
  assert.ok(s >= 0, qname)
  return sql.slice(s, low.indexOf('$function$;', low.indexOf('$function$', s) + 10) + 11)
}

const PREV = '20261119200000_web_sessions.sql'
const REPLACED = { 'public.asn_relay_web_touch': PREV, 'public.asn_relay_web_sessions_list': PREV, 'public.asn_relay_web_sessions_purge': PREV }
const NEW_PUBLIC = ['public.asn_relay_web_logout_one(uuid, text)', 'public.asn_relay_web_session_valid(uuid)', 'public.asn_relay_device_web_sessions(uuid, text)', 'public.asn_relay_device_web_logout(uuid, text, text, boolean)']
const NEW_RELAY = ['relay.web_idle_timeout()', 'relay.web_end_sessions(uuid, uuid[], text)']

test('靜態：版本號沒撞；被換掉的三支函式上一版是誰；回復檔除了刪掉的註釋行，逐字等於上一版', () => {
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
    const rest = code(sql).replace(body(sql, 'public.asn_relay_web_sessions_purge'), '')
    assert.doesNotMatch(rest, /drop table|truncate|alter table|delete from/i)
  }
  assert.equal(code(mig).match(/delete from/g).length, 1, '只有清理函式原本那句 90 天的刪除')
  for (const sig of [...NEW_PUBLIC, ...NEW_RELAY]) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(down.includes(`drop function if exists ${sig};`), `回復檔拿掉 ${sig}`)
  }
  for (const sig of [...NEW_PUBLIC, 'public.asn_relay_web_sessions_purge()']) assert.ok(mig.includes(`grant execute on function ${sig} to service_role;`), sig)
  const purge = body(mig, 'public.asn_relay_web_sessions_purge')
  assert.equal(code(mig).replace(purge, '').match(/interval '\d+ days?'/g).length, 1, '閒置時間只有一處（清理函式裡的 90 天是原本的保留期）')
  assert.equal(squash(purge).match(/interval '(\d+ \w+)'/g).join(), "interval '90 days'")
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

test('議題第 1 項：同一個瀏覽器新登入，舊登入失效；別的瀏覽器不受影響；對照舊程式，被取代的登入還能用（證明舊程式會紅）', { skip }, async () => {
  const run = async include => {
    const b = await boot(include)
    await b.touch(S(1), H1); await b.touch(S(3), H2); await b.touch(S(2), H1)
    return [await b.ok(S(1), H1), await b.ok(S(2), H1), await b.ok(S(3), H2)]
  }
  assert.deepEqual(await run(), ['signed_out', 'ok', 'ok'])
  assert.deepEqual(await run(OLD), ['ok', 'ok', 'ok'])
})

test('議題第 1 項：被取代的網頁節點撤銷、留一筆登出紀錄；別人帳號的同一個瀏覽器代號不會被取代', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1), H1); await b.touch(S(9), H1, U2); await b.touch(S(2), H1)
  const n1 = await b.nodeOf(S(1))
  assert.equal((await b.db.query(`select status from relay.nodes where id = $1`, [n1])).rows[0].status, 'revoked')
  const ev = (await b.db.query(`select detail from relay.account_events where event = 'web_logout' and user_id = $1`, [U1])).rows
  assert.deepEqual(ev.map(e => [e.detail.reason, e.detail.nodes]), [['replaced', [n1]]])
  assert.equal(await b.ok(S(9), H1, U2), 'ok')
})

test('議題第 2 項：閒置超過常數就失效（節點撤銷）；沒超過照常；對照舊程式，閒置的還能用（證明舊程式會紅）', { skip }, async () => {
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

test('議題第 2 項：清單裡沒被碰過的閒置登入也標成已登出；新登入前先清掉閒置的，不被 10 個上限卡住（對照舊程式會卡）', { skip }, async () => {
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

test('議題第 3、4 項：登出一筆只影響那一筆；別人帳號的那筆一律 not_found 且照常可用；重複登出不出錯', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.touch(S(2), H2); await b.touch(S(9), H1, U2)
  const r = await b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, await b.nodeOf(S(1))])
  assert.equal(r.count, 1); assert.equal(r.bell_topics.length, 1)
  assert.deepEqual([await b.ok(S(1)), await b.ok(S(2), H2)], ['signed_out', 'ok'])
  assert.deepEqual(await b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, await b.nodeOf(S(9))]), { error: 'not_found' })
  assert.equal(await b.ok(S(9), H1, U2), 'ok')
  assert.deepEqual(await b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, await b.nodeOf(S(1))]), { count: 0, bell_topics: [] })
})

test('議題第 5 項：電腦與手機用自己的節點叫得到清單、登出一筆與全部；別人的節點、網頁節點回 not_owner；登出一筆沒給節點、或全部又給節點都 bad_request', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1)); await b.touch(S(2), H2)
  const logout = (actor, node, all) => b.one(`public.asn_relay_device_web_logout($1::uuid, $2, $3, $4)`, [U1, actor, node, all])
  const list = await b.one(`public.asn_relay_device_web_sessions($1::uuid, 'pc1')`, [U1])
  assert.deepEqual(list.sessions.map(s => s.node).sort(), [await b.nodeOf(S(1)), await b.nodeOf(S(2))].sort())
  assert.deepEqual(await b.one(`public.asn_relay_device_web_sessions($1::uuid, 'pc2')`, [U1]), { error: 'not_owner' })
  assert.deepEqual(await b.one(`public.asn_relay_device_web_sessions($1::uuid, $2)`, [U1, await b.nodeOf(S(1))]), { error: 'not_owner' })
  assert.deepEqual(await logout(await b.nodeOf(S(2)), await b.nodeOf(S(1)), false), { error: 'not_owner' })
  assert.deepEqual(await logout('pc2', null, true), { error: 'not_owner' })
  assert.deepEqual(await logout('pc1', null, false), { error: 'bad_request' }, '登出一筆沒給節點，不會變成登出全部')
  assert.deepEqual(await logout('pc1', await b.nodeOf(S(1)), true), { error: 'bad_request' })
  assert.deepEqual(await logout('pc1', await b.nodeOf(S(1)), null), { error: 'bad_request' })
  assert.deepEqual([await b.ok(S(1)), await b.ok(S(2), H2)], ['ok', 'ok'], '上面的錯誤請求都沒登出任何一筆')
  const one = await logout('pc1', await b.nodeOf(S(1)), false)
  assert.equal(one.count, 1)
  assert.deepEqual([await b.ok(S(1)), await b.ok(S(2), H2)], ['signed_out', 'ok'])
  const all = await logout('pc1', null, true)
  assert.equal(all.count, 1)
  assert.equal(await b.ok(S(2), H2), 'signed_out')
})

test('議題第 2 項：每天的清理把沒人碰的閒置登入收掉（節點撤銷、留登出紀錄），90 天的刪除照舊；對照舊程式，閒置的節點還活著（證明舊程式會紅）', { skip }, async () => {
  const run = async include => {
    const b = await boot(include)
    await b.touch(S(1)); await b.touch(S(2), H2)
    await b.idle(S(1), '8 days')
    const n = await b.one(`public.asn_relay_web_sessions_purge()`)
    const st = async s => (await b.db.query(`select status from relay.nodes where id = $1`, [await b.nodeOf(S(s))])).rows[0].status
    const out = async s => (await b.db.query(`select signed_out_at is not null o from relay.web_sessions where session_id = $1`, [S(s)])).rows[0].o
    return { b, n, got: [await st(1), await out(1), await st(2), await out(2)] }
  }
  const { b, n, got } = await run()
  assert.equal(n, 0, '剛收掉的不刪（90 天內）')
  assert.deepEqual(got, ['revoked', true, 'active', false])
  const ev = (await b.db.query(`select detail from relay.account_events where event = 'web_logout' and user_id = $1`, [U1])).rows
  assert.deepEqual(ev.map(e => [e.detail.reason, e.detail.count]), [['idle', 1]])
  assert.deepEqual((await run(OLD)).got, ['active', false, 'active', false])
})

test('議題第 6 項：登入有效判斷：有效、單一登出後、被取代後、閒置後、不認識、空值', { skip }, async () => {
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

test('實跑：套回復檔後三支函式回到上一版、新函式都拿掉；登入照舊能用', { skip }, async () => {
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
