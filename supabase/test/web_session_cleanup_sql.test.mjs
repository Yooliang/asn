import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261218100000_web_session_retired.sql'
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


const age = (b, s) => b.db.query(`update relay.web_sessions set signed_out_at = now() - interval '91 days' where session_id = $1`, [s])
const isWeb = (b, s) => b.one('public.asn_relay_web_session_is_web($1::uuid)', [s])

test('清理舊登入紀錄後規則照舊；對照舊程式會紅', { skip }, async () => {
  const run = async include => {
    const b = await boot(include)
    await b.touch(S(1), H1); await b.touch(S(2), H1)
    await age(b, S(1))
    await b.one('public.asn_relay_web_sessions_purge()', [])
    const rows = (await b.db.query('select 1 from relay.web_sessions where session_id = $1', [S(1)])).rows.length
    return { rows, web: await isWeb(b, S(1)), again: await b.ok(S(1), H1), current: await b.ok(S(2), H1) }
  }
  assert.deepEqual(await run(), { rows: 0, web: true, again: 'signed_out', current: 'ok' })
  assert.deepEqual(await run(OLD), { rows: 0, web: false, again: 'ok', current: 'signed_out' })
})

test('節點被刪掉而連帶清掉的登入紀錄也一樣', { skip }, async () => {
  const b = await boot()
  await b.touch(S(1), H1)
  const node = await b.nodeOf(S(1))
  await b.db.query('delete from relay.messages where from_node = $1 or to_node = $1', [node])
  await b.db.query('delete from relay.nodes where id = $1', [node])
  assert.deepEqual([await isWeb(b, S(1)), await b.ok(S(1), H1), await b.ok(S(3), H2)], [true, 'signed_out', 'ok'])
})

test('回復檔套回上一版、可以再套一次；新表開 RLS、外部角色讀不到', { skip }, async () => {
  const b = await boot()
  const rls = (await b.db.query(`select relrowsecurity r, has_table_privilege('authenticated', oid, 'select') s from pg_class where oid = 'relay.web_session_retired'::regclass`)).rows[0]
  assert.deepEqual([rls.r, rls.s], [true, false])
  await b.db.exec(runnable(down))
  assert.equal((await b.db.query(`select count(*)::int n from pg_trigger where tgname = 'web_session_retire'`)).rows[0].n, 0)
  assert.equal(await b.ok(S(1), H1), 'ok')
  await b.db.exec(runnable(mig))
})
