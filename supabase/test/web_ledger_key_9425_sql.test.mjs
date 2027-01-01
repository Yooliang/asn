import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { destructiveParts } from '../../release/migration_risk.mjs'

closeAtEnd()
const F = '20261231162000_web_ledger_key.sql'
const files = migrationFiles()
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)

test('#9425 靜態：版本號沒撞、可自動套用；表和內部函式不給前端，只有後台能要密碼；回復檔全部拿掉', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.deepEqual(destructiveParts(mig), [])
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  assert.deepEqual([...mig.matchAll(/^grant .*$/gm)].map(m => m[0]), ['grant execute on function public.asn_relay_web_ledger_key(uuid, uuid, text) to service_role;'])
  for (const fn of ['public.asn_relay_web_ledger_key(uuid, uuid, text)', 'relay.web_ledger_key_drop()', 'relay.tenant_off_drop_ledger_keys()']) {
    assert.ok(mig.includes(`revoke all on function ${fn} from public, anon, authenticated;`), fn)
    assert.ok(down.includes(`drop function if exists ${fn};`), fn)
  }
  assert.ok(mig.includes('revoke all on relay.web_ledger_keys from public, anon, authenticated;'))
  assert.ok(down.includes('drop table if exists relay.web_ledger_keys;'))
})

test('#9425 靜態：碰密碼那張表之前先拿帳號鎖，要密碼和帳號停用同一把，不會互相卡住；兩邊都限時等鎖', () => {
  const lock = "perform pg_advisory_xact_lock(hashtext('web_touch:' || "
  for (const [fn, who] of [['public.asn_relay_web_ledger_key', 'p_user'], ['relay.tenant_off_drop_ledger_keys', 'new.owner_user']]) {
    const body = mig.slice(mig.indexOf(`create or replace function ${fn}(`)).split('$function$')[1]
    const at = body.indexOf(`${lock}${who}::text));`)
    assert.ok(at > 0 && at < body.indexOf('relay.web_ledger_keys', body.indexOf('begin')), fn)
  }
  for (const sql of [mig, down]) assert.match(sql, /^begin;\nset local lock_timeout = '5s';$/m)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001', T2 = 'bbbbbbbb-0000-4000-8000-000000000002'
const S = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const H = n => String(n).repeat(64)
const K = c => c.repeat(43)

async function boot() {
  const db = track(await PGlite.after([SUPABASE_STUBS, ...files.filter(f => f <= F).map(f => runnable(readMigration(f)))]))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '阿明'), ('${T2}', '${U2}', '阿華');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('pc1', '工作機', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows');`)
  const one = async (sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
  const login = async (s, h = H(1), u = U1, pin = false) => { const r = await one(`public.asn_relay_web_touch($1::uuid, $2::uuid, $3, '瀏覽器', true, $4)`, [u, s, h, pin]); assert.ok(r.node?.id, JSON.stringify(r)); return r.node.id }
  const key = (s, k = K('a'), u = U1) => one('public.asn_relay_web_ledger_key($1::uuid, $2::uuid, $3)', [u, s, k])
  const left = async () => (await db.query('select s.session_id from relay.web_ledger_keys k join relay.web_sessions s on s.id = k.web_session order by 1')).rows.map(r => r.session_id)
  return { db, one, login, key, left, set: (sql, args) => db.query(sql, args) }
}

test('#9425 同一筆登入每次拿到同一把；每個瀏覽器各一把，後來帶來的不會蓋掉', { skip }, async () => {
  const b = await boot()
  await b.login(S(1)); await b.login(S(2), H(2))
  const first = await b.key(S(1), K('a'))
  assert.equal(first.key, K('a'))
  assert.deepEqual(await b.key(S(1), K('b')), first)
  assert.deepEqual((await b.db.query(`select relrowsecurity r from pg_class where oid = 'relay.web_ledger_keys'::regclass`)).rows, [{ r: true }])
  const other = await b.key(S(2), K('c'))
  assert.equal(other.key, K('c'))
  assert.notEqual(other.id, first.id)
})

test('#9425 不是本人、沒有這筆登入、格式不對、電腦的登入：都不給，也不留下東西', { skip }, async () => {
  const b = await boot()
  await b.login(S(1))
  assert.deepEqual(await b.key(S(1), K('a'), U2), { error: 'not_found' })
  assert.deepEqual(await b.key(S(9)), { error: 'not_found' })
  for (const bad of [null, '', 'a'.repeat(42), 'a'.repeat(44), '+'.repeat(43)]) assert.deepEqual(await b.key(S(1), bad), { error: 'bad_request' })
  await b.set(`update relay.nodes set status = 'revoked' where kind = 'web'`)
  assert.deepEqual(await b.key(S(1)), { error: 'forbidden' })
  assert.deepEqual(await b.left(), [])
})

const ENDS = {
  '自己按登出、從清單登出一筆': async (b, node) => b.one('public.asn_relay_web_logout_one($1::uuid, $2)', [U1, node]),
  '電腦或手機的設備頁登出一筆': async (b, node) => b.one(`public.asn_relay_device_web_logout($1::uuid, 'pc1', $2, false)`, [U1, node]),
  '同一個瀏覽器重新登入': async b => b.login(S(3), H(1)),
  '閒置到期、每天的清理': async b => { await b.set(`update relay.web_sessions set last_seen_at = now() - interval '8 days' where session_id = $1`, [S(1)]); return b.one('public.asn_relay_web_sessions_purge()') },
  '登入滿 14 天': async b => { await b.set(`update relay.web_sessions set first_seen_at = now() - interval '15 days' where session_id = $1`, [S(1)]); return b.one(`public.asn_relay_web_touch($1::uuid, $2::uuid, $3, '瀏覽器', true, false)`, [U1, S(1), H(1)]) },
}
for (const [name, end] of Object.entries(ENDS)) {
  test(`#9425 ${name}：那一把當場刪掉，別的瀏覽器不受影響，之後要不到`, { skip }, async () => {
    const b = await boot()
    const node = await b.login(S(1))
    await b.login(S(2), H(2))
    await b.key(S(1)); await b.key(S(2))
    await end(b, node)
    assert.deepEqual(await b.left(), [S(2)])
    assert.deepEqual(await b.key(S(1)), { error: 'not_found' })
  })
}

test('#9425 登出全部：全部刪掉；別的帳號不動', { skip }, async () => {
  const b = await boot()
  await b.login(S(1)); await b.login(S(2), H(2)); await b.login(S(5), H(5), U2)
  await b.key(S(1)); await b.key(S(2)); await b.key(S(5), K('e'), U2)
  await b.one('public.asn_relay_web_logout_all($1::uuid)', [U1])
  assert.deepEqual(await b.left(), [S(5)])
})

test('#9425 帳號停用：刪掉，停用中要不到；恢復後是新的一把；別的帳號不動', { skip }, async () => {
  const b = await boot()
  await b.login(S(1)); await b.login(S(5), H(5), U2)
  const before = await b.key(S(1)); await b.key(S(5), K('e'), U2)
  await b.set(`update relay.tenants set status = 'suspended' where id = $1`, [T1])
  assert.deepEqual(await b.left(), [S(5)])
  assert.deepEqual(await b.key(S(1)), { error: 'forbidden' })
  await b.set(`update relay.tenants set status = 'active' where id = $1`, [T1])
  assert.notEqual((await b.key(S(1), K('z'))).id, before.id)
})

test('#9425 PIN 鎖住：不給，但留著；打開後拿回同一把', { skip }, async () => {
  const b = await boot()
  const pin = 'a1'.repeat(32)
  await b.login(S(1), H(1), U1, true)
  await b.set('insert into relay.web_pins(user_id, pin_hash) values ($1, $2)', [U1, pin])
  assert.deepEqual(await b.key(S(1)), { error: 'locked' })
  await b.set('update relay.web_sessions set opened_at = now() where session_id = $1', [S(1)])
  const got = await b.key(S(1))
  assert.equal(got.key, K('a'))
  await b.one('relay.web_lock_sessions($1::uuid, null, false)', [U1])
  assert.deepEqual(await b.key(S(1)), { error: 'locked' })
  assert.deepEqual(await b.left(), [S(1)])
  await b.set('update relay.web_sessions set opened_at = now() where session_id = $1', [S(1)])
  assert.deepEqual(await b.key(S(1), K('q')), got)
})

test('#9425 套兩次不出錯；回復檔套得上、拿得乾淨，登出照常', { skip }, async () => {
  const b = await boot()
  await b.db.exec(runnable(mig))
  const node = await b.login(S(1))
  await b.key(S(1))
  await b.db.exec(runnable(down))
  assert.equal(await b.one(`to_regclass('relay.web_ledger_keys')`), null)
  assert.equal((await b.one('public.asn_relay_web_logout_one($1::uuid, $2)', [U1, node])).count, 1)
})
