import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224381000_web_logout_all_nodes.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const T2 = 'bbbbbbbb-0000-4000-8000-000000000002'
const S = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

async function boot() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles().filter(f => f <= F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '別人');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('pc1', '工作機', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows');`)
  const one = async (sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
  const login = async (n, u = U1) => (await one(`public.asn_relay_web_touch($1::uuid, $2::uuid, $3, '瀏覽器', true)`, [u, S(n), String(n).repeat(64)])).node.id
  const signedOut = (n, ago) => db.query('update relay.web_sessions set signed_out_at = now() - $2::interval where session_id = $1', [S(n), ago])
  return { db, one, login, signedOut, logoutAll: () => one('public.asn_relay_web_logout_all($1::uuid)', [U1]) }
}

test('#6212 靜態：全部登出的函式只給後台，回復檔逐字是上一版', () => {
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;\n[\s\S]*\ncommit;\n$/)
    assert.match(sql, /revoke all on function public\.asn_relay_web_logout_all\(uuid\) from public, anon, authenticated;\ngrant execute on function public\.asn_relay_web_logout_all\(uuid\) to service_role;/)
  }
  assert.ok(readMigration('20261119200000_web_sessions.sql').includes(down.slice('begin;\n\n'.length, -'\n\ncommit;\n'.length)))
})

test('#6212 實跑：全部登出回這次登出的網頁節點，不含電腦、別人的；其他欄位跟以前一樣；設備頁那支也帶出來', { skip }, async () => {
  const b = await boot()
  const mine = [await b.login(1), await b.login(2)].sort()
  await b.login(3, U2)
  const { bell_topics, ...r } = await b.one('public.asn_relay_device_web_logout($1::uuid, $2, null, true)', [U1, 'pc1'])
  assert.deepEqual([bell_topics.length, r], [2, { count: 2, nodes: mine }])
  assert.equal((await b.db.query(`select status from relay.nodes where id = 'pc1'`)).rows[0].status, 'active')
})

test('#6212 實跑：剛登出、連線可能還在的（35 分鐘內）也在清單裡，但不算進這次登出的數量；更早的不在', { skip }, async () => {
  const b = await boot()
  const [live, recent] = [await b.login(1), await b.login(2)]
  await b.login(4)
  await b.signedOut(2, '32 minutes')
  await b.signedOut(4, '36 minutes')
  const r = await b.logoutAll()
  assert.deepEqual([r.count, r.nodes], [1, [live, recent].sort()])
})

test('#6212 實跑：沒有網頁登入時回空清單；回復檔套回去就不帶清單', { skip }, async () => {
  const b = await boot()
  assert.deepEqual(await b.logoutAll(), { count: 0, bell_topics: [], nodes: [] })
  await b.db.exec(runnable(down))
  assert.deepEqual(await b.logoutAll(), { count: 0, bell_topics: [] })
})
