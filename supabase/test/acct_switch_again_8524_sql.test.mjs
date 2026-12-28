import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { relayWorld, sha } from './_relay_entry.mjs'
import { sendAcctSwitch } from '../../app/ui/lib/core/client-id.mjs'

const MIG = '20261228173000_acct_switch_press_id.sql'
const DOWN = runnable(readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`))
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001', T2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const KEY = '0b8c8c1e-5f0a-4c55-9d0e-7a3f1f2d6c10'
const A = 'a@x.test', B = 'b@x.test'
const LIST = JSON.stringify([A, B].map(email => ({ vendor: 'claude', email, plan: 'max', current: false })))

closeAtEnd()

async function boot(files = () => true) {
  const db = track(await PGlite.after([SUPABASE_STUBS, ...migrationFiles().filter(files).map(f => runnable(readMigration(f))), `
    insert into auth.users(id, email) values ('${U1}', 'u1@x.y'), ('${U2}', 'u2@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '阿明'), ('${T2}', '${U2}', '阿華');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('phone1', '手機', '${sha('k-phone1')}', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('phone3', '另一支手機', '${sha('k-phone3')}', 'bell-p3', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('pc1', '工作機', '${sha('k-pc1')}', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '電腦'),
      ('pc3', '家用機', '${sha('k-pc3')}', 'bell-w3', 'member', '${T1}', '${U1}', 'active', '電腦'),
      ('phone2', '別人的手機', '${sha('k-phone2')}', 'bell-p2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('pc2', '別人的電腦', '${sha('k-pc2')}', 'bell-w2', 'member', '${T2}', '${U2}', 'active', '電腦');
    insert into relay.asn_presence(node, window_name, version, status) values ('pc1', 'ASN', '0.4.20', 'online'), ('pc2', 'ASN', '0.4.20', 'online'), ('pc3', 'ASN', '0.4.20', 'online');
    insert into relay.asn_accounts(node, accounts) values ('pc1', '${LIST}'), ('pc2', '${LIST}'), ('pc3', '${LIST}');`]))
  const w = await relayWorld(db)
  const net = { lost: 0 }
  const raw = (body = {}, as = 'phone1', user = U1) => w.call('acct_switch', { as: `k-${as}`, user, body: { node: 'pc1', vendor: 'claude', email: A, client_id: KEY, ...body } }).then(r => [r.status, r.body])
  const phone = async (action, body) => {
    const r = await w.call(action, { as: 'k-phone1', user: U1, body })
    if (net.lost > 0) { net.lost--; throw new Error(`${action} 連線失敗：Failed to fetch`) }
    if (r.status >= 400) throw new Error(`${action} HTTP ${r.status} ${r.body.error}`)
    return r.body
  }
  const pc = async (action, body) => (await w.call(action, { as: 'k-pc1', body })).body
  const press = email => sendAcctSwitch({ node: 'pc1', email }, b => phone('acct_switch', { vendor: 'claude', ...b }))
  const seen = async id => (await phone('acct_switch_status', { ids: [id] })).switches.map(x => x.status)
  const rows = async () => (await db.query('select id, email, status, client_id from relay.account_switches order by created_at')).rows
  const later = mins => db.exec(`update relay.account_switches set created_at = created_at - interval '${mins} minutes', taken_at = taken_at - interval '${mins} minutes'`)
  return { db, net, raw, pc, press, seen, rows, later }
}
const lost = p => assert.rejects(p, /Failed to fetch/)

test('#8524 送出時回應斷掉再按：接回原本那一筆、照常等到換好，那台只問一次', { skip }, async () => {
  const s = await boot()
  s.net.lost = 1
  await lost(s.press(A))
  const [first] = (await s.pc('acct_switch_pending')).requests
  const { id } = await s.press(A)
  assert.equal(id, first.id)
  assert.deepEqual(await s.seen(id), ['taken'])
  await s.pc('acct_switch_result', { id, status: 'ok' })
  assert.deepEqual(await s.seen(id), ['ok'])
  assert.equal((await s.rows()).length, 1)
  assert.notEqual((await s.press(A)).id, id)
  assert.equal((await s.rows()).length, 2)
})

test('#8524 斷線後改按別的帳號：照舊說那台還在處理前一個', { skip }, async () => {
  const s = await boot()
  s.net.lost = 1
  await lost(s.press(B))
  await assert.rejects(s.press(A), /busy/)
  assert.deepEqual((await s.rows()).map(r => r.email), [B])
})

test('#8524 三分鐘沒人取走才再按：另開一筆；那台看過、沒同意或逾時的，回原本那一筆的結果', { skip }, async () => {
  const s = await boot()
  const id = async () => (await s.raw())[1].id
  const old = await id()
  await s.later(4)
  const fresh = await id()
  assert.notEqual(fresh, old)
  assert.deepEqual((await s.rows()).map(r => [r.id, r.status, r.client_id]), [[old, 'failed', null], [fresh, 'pending', KEY]])
  await s.pc('acct_switch_pending')
  assert.equal(await id(), fresh)
  await s.pc('acct_switch_result', { id: fresh, status: 'denied' })
  assert.equal(await id(), fresh)
  assert.equal((await s.rows()).length, 2)
})

test('#8524 同一個編號換了設備、帳號或換一支手機送：不接回、也不多一筆；別人用同樣的編號各走各的', { skip }, async () => {
  const s = await boot()
  const [, { id }] = await s.raw()
  for (const [body, as] of [[{ email: B }], [{ node: 'pc3' }], [{}, 'phone3']]) {
    const [status, r] = await s.raw(body, as)
    assert.deepEqual([status, r.error], [400, 'bad_request'])
  }
  assert.equal((await s.rows()).length, 1)
  const [status, theirs] = await s.raw({ node: 'pc2' }, 'phone2', U2)
  assert.equal(status, 200)
  assert.notEqual(theirs.id, id)
})

test('#8524 舊版沒帶編號照舊：還沒弄完時再按同一個帳號接回原本那一筆，換別的帳號說還在處理中', { skip }, async () => {
  const s = await boot()
  const [, first] = await s.raw({ client_id: undefined })
  assert.deepEqual(await s.raw({ client_id: undefined }), [200, first])
  await s.pc('acct_switch_pending')
  assert.deepEqual(await s.raw({ client_id: undefined }), [200, first])
  const [status, r] = await s.raw({ client_id: undefined, email: B })
  assert.deepEqual([status, r.error], [409, 'busy'])
})

test('#8524 收到回應後又按同一個帳號，還沒弄完：編號是新的，也接回原本那一筆，不多問那台一次', { skip }, async () => {
  const s = await boot()
  const { id } = await s.press(A)
  assert.equal((await s.press(A)).id, id)
  assert.equal((await s.pc('acct_switch_pending')).requests.length, 1)
  assert.equal((await s.press(A)).id, id)
  assert.equal((await s.rows()).length, 1)
})

test('#8524 回復檔：函式回到前一版、新欄位拿掉，已有的紀錄都在，還能再套一次', { skip }, async () => {
  const def = async db => (await db.query(`select pg_get_functiondef(p.oid) d, p.proacl::text a from pg_proc p where p.proname = 'asn_relay_acct_switch'`)).rows
  const before = await boot(f => f < MIG)
  const s = await boot(f => f <= MIG)
  await s.raw()
  await s.db.exec(DOWN)
  assert.deepEqual(await def(s.db), await def(before.db))
  assert.equal((await s.db.query('select count(*)::int n from relay.account_switches')).rows[0].n, 1)
  await s.db.exec(runnable(readMigration(MIG)))
  assert.match((await def(s.db))[0].d, /p_client_id/)
})
