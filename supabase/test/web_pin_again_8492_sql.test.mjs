import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { relayWorld, sha, tokenOf, WEB_ORIGIN, withEnv } from './_relay_entry.mjs'
import { createBackend } from '../../app/ui/lib/web/web-backend.mjs'
import { createWebSession } from '../../app/ui/lib/web/web-session.mjs'
import { createWebHost } from '../../app/ui/lib/web/web-host.mjs'
import { makeWebSessionsApi } from '../../app/ui/lib/core/tauri.mjs'
import { WEB_PIN_SET_TEXT, createWebPinSet, newWebPinState } from '../../app/ui/lib/device/web-pin-set.mjs'
import { OFFLINE_TEXT } from '../../app/ui/lib/notice/plain-errors.mjs'

const MIG = '20261227570000_web_pin_again.sql'
const DOWN = runnable(readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`))
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001', T2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const S = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const K1 = '0b8c8c1e-5f0a-4c55-9d0e-7a3f1f2d6c10', K2 = '7f2d9a44-31c6-4e1b-8a52-c0de5b7a9e31'
const A = '482913', B = '739105', C = '260847', X = '915374'
const OK = [200, { ok: true }]
const wrong = left => [403, { error: 'pin_wrong', left }]

closeAtEnd()

async function boot(t, { files = () => true, first = A } = {}) {
  withEnv(t, { ASN_WEB_PIN: '1' })
  const db = track(await PGlite.after([SUPABASE_STUBS, ...migrationFiles().filter(files).map(f => runnable(readMigration(f))), `
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '阿明'), ('${T2}', '${U2}', '阿華');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('phone1', '手機', '${sha('k-phone1')}', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機');`]))
  const w = await relayWorld(db)
  const browser = (n, user = U1) => ({ user, web: { device: `browser-device-${String(n).padStart(4, '0')}`, session: S(n) } })
  const send = async (n, action, body, user = U1) => { const r = await w.call(action, { ...browser(n, user), body }); return [r.status, r.body] }
  const change = (pin, old, client_id, n = 1, user = U1) => send(n, 'web_pin_set', { pin, ...(old ? { old } : {}), ...(client_id === undefined ? {} : { client_id }) }, user)
  const opens = async (pin, n = 9) => { await send(n, 'whoami', {}); return (await send(n, 'web_pin_open', { pin }))[0] === 200 }
  const row = async (user = U1) => (await db.query('select pin_hash, failed, locked_until, set_key, set_key_at from relay.web_pins where user_id = $1', [user])).rows[0]
  const logged = async () => (await db.query(`select event from relay.account_events where event like 'web_pin%' order by id`)).rows.map(r => r.event)
  await send(1, 'whoami', {})
  if (first) assert.deepEqual(await change(first), OK)
  return { db, w, browser, send, change, opens, row, logged }
}

test('#8492 同一次改 PIN 重送：回原本的成功，不扣次數，也不多記一筆、不動別的', { skip }, async t => {
  const s = await boot(t)
  assert.deepEqual(await s.change(B, A, K1), OK)
  const was = [await s.row(), await s.logged()]
  for (let i = 0; i < 6; i++) assert.deepEqual(await s.change(B, A, K1), OK)
  assert.deepEqual([await s.row(), await s.logged()], was)
  assert.equal(await s.opens(B), true)
})

test('#8492 重送不會把鎖住的網頁打開', { skip }, async t => {
  const s = await boot(t)
  await s.change(B, A, K1)
  await s.send(1, 'web_lock', {})
  assert.deepEqual(await s.change(B, A, K1), OK)
  assert.equal((await s.send(1, 'inbox_peek', {}))[1].error, 'web_pin')
})

test('#8492 舊的 PIN 給錯：帶不帶編號都說不對、照樣扣次數，五次後要等；沒改成的編號不記', { skip }, async t => {
  const s = await boot(t)
  for (const [i, key] of [K1, K1, undefined, K2].entries()) assert.deepEqual(await s.change(B, X, key), wrong(4 - i))
  assert.equal((await s.row()).set_key, null)
  assert.deepEqual(await s.change(B, X, K1), [429, { error: 'pin_wait', seconds: 900 }])
})

test('#8492 編號對、新的 PIN 不一樣：照一般流程，扣次數，那個編號也不再算數', { skip }, async t => {
  const s = await boot(t)
  await s.change(B, A, K1)
  assert.deepEqual(await s.change(C, A, K1), wrong(4))
  assert.equal((await s.row()).set_key, null)
  assert.deepEqual(await s.change(B, A, K1), wrong(3))
  assert.deepEqual(await s.change(C, B, K1), OK)
  assert.equal(await s.opens(C), true)
})

test('#8492 編號對、沒帶舊的：說已經有 PIN，不當成重送', { skip }, async t => {
  const s = await boot(t)
  await s.change(B, A, K1)
  assert.deepEqual(await s.change(B, null, K1), [409, { error: 'pin_exists' }])
})

test('#8492 只認最後一次改的編號：之後又改過、手機重設過、忘記重設過，之前的編號都不算數', { skip }, async t => {
  const later = {
    又改一次: async s => { assert.deepEqual(await s.change(C, B, K2), OK); assert.deepEqual(await s.change(B, C, K2), OK) },
    沒帶編號改兩次: async s => { await s.change(C, B); await s.change(B, C) },
    手機重設成同一組: async s => { assert.equal((await s.w.call('device_web_pin_set', { as: 'k-phone1', user: U1, body: { pin: B } })).status, 200) },
    忘記重設成同一組: async s => { await s.send(5, 'whoami', {}); assert.deepEqual(await s.send(5, 'web_pin_set', { pin: B, forgot: true }), OK) },
  }
  for (const [name, then] of Object.entries(later)) {
    const s = await boot(t)
    await s.change(B, A, K1)
    await s.db.exec(`update relay.web_pins set set_at = set_at - interval '1 minute', set_key_at = set_key_at - interval '1 minute'`)
    await then(s)
    assert.deepEqual(await s.change(B, A, K1), wrong(4), name)
  }
})

test('#8492 編號只有十分鐘有效', { skip }, async t => {
  const s = await boot(t)
  await s.change(B, A, K1)
  const back = m => s.db.exec(`update relay.web_pins set set_at = set_at - interval '${m}', set_key_at = set_key_at - interval '${m}'`)
  await back('9 minutes')
  assert.deepEqual(await s.change(B, A, K1), OK)
  await back('1 minute')
  assert.deepEqual(await s.change(B, A, K1), wrong(4))
})

test('#8492 別人的編號對自己沒有用，也看不出有沒有這個編號', { skip }, async t => {
  const s = await boot(t)
  await s.change(B, A, K1)
  await s.send(2, 'whoami', {}, U2)
  assert.deepEqual(await s.change(C, null, undefined, 2, U2), OK)
  assert.deepEqual(await s.change(B, A, K1, 2, U2), wrong(4))
  assert.deepEqual(await s.change(B, A, K2, 2, U2), wrong(3))
  const same = { p_user: U2, p_session: S(2), p_op: 'set', p_hash: (await s.row()).pin_hash, p_old: '0'.repeat(64), p_key: K1 }
  assert.deepEqual((await s.w.rpc('asn_relay_web_pin', same)).data, { error: 'pin_wrong', left: 2 })
  assert.deepEqual(await s.change(B, A, K1), OK)
})

test('#8492 沒帶編號、格式不對的編號：跟以前一樣，重送還是照舊的 PIN 比', { skip }, async t => {
  for (const key of [undefined, null, '', '1', 'x'.repeat(36), 5, {}]) {
    const s = await boot(t)
    assert.deepEqual(await s.change(B, A, key), OK)
    assert.equal((await s.row()).set_key, null)
    assert.deepEqual(await s.change(B, A, key), wrong(4))
  }
})

test('#8492 第一次建立 PIN 不記編號；忘記、打開帶了編號也不理', { skip }, async t => {
  const s = await boot(t, { first: null })
  assert.deepEqual(await s.change(A, null, K1), OK)
  assert.deepEqual(await s.change(A, null, K1), [409, { error: 'pin_exists' }])
  assert.deepEqual(await s.send(1, 'web_pin_open', { pin: X, client_id: K1 }), wrong(4))
  await s.send(5, 'whoami', {})
  assert.deepEqual(await s.send(5, 'web_pin_set', { pin: B, forgot: true, client_id: K1 }), OK)
  assert.equal((await s.row()).set_key, null)
})

test('#8492 資料庫還沒更新時，帶編號照樣改得成', { skip }, async t => {
  const s = await boot(t, { files: f => f < MIG })
  assert.deepEqual(await s.change(B, A, K1), OK)
  assert.equal(await s.opens(B), true)
})

test('#8492 還原：函式和欄位跟套用前一樣；新函式只有後台能執行', { skip }, async t => {
  const look = async s => (await s.db.query(`select pg_get_functiondef(p.oid) d, p.proacl::text a from pg_proc p where p.proname = 'asn_relay_web_pin'
    union all select column_name, data_type from information_schema.columns where table_schema = 'relay' and table_name = 'web_pins' order by 1`)).rows
  const before = await boot(t, { files: f => f < MIG })
  const s = await boot(t, { files: f => f <= MIG })
  const [fn] = (await look(s)).filter(r => r.d.startsWith('CREATE'))
  assert.doesNotMatch(fn.a, /anon|authenticated|(^|[{,])=/)
  assert.deepEqual(await s.change(B, A, K1), OK)
  await s.db.exec(DOWN)
  assert.deepEqual(await look(s), await look(before))
  assert.equal(await s.opens(B), true)
})

test('#8492 設備頁：存的時候斷線，照同樣內容再按就說改好了；不留 PIN 和編號在記錄裡', { skip }, async t => {
  const s = await boot(t)
  const lines = []
  for (const k of ['log', 'info', 'warn', 'error']) t.mock.method(console, k, (...a) => { lines.push(a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')) })
  const net = { lost: 0, sent: [] }
  const m = new Map(), storage = { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } }
  const session = createWebSession({ storage })
  session.setToken(tokenOf(U1, S(1)))
  const fetchFn = async (url, init = {}) => {
    const headers = { ...init.headers, origin: WEB_ORIGIN, 'x-asn-web': s.browser(1).web.device }
    net.sent.push(JSON.parse(init.body))
    const r = await s.w.handle(new Request(url, { ...init, headers }))
    if (net.lost > 0) { net.lost--; throw new TypeError('Failed to fetch') }
    return r
  }
  const host = createWebHost({ storage, backend: createBackend({ base: 'http://relay.test/relay', session, fetchFn, log: (...a) => lines.push(a.join(' ')) }), base: 'http://relay.test/relay', fetchFn })
  const state = newWebPinState()
  const flow = createWebPinSet({ state, needOld: true, api: makeWebSessionsApi((cmd, args) => host.invoke(cmd, args)) })
  const fill = (old, fresh) => { flow.start(); flow.type('old', old); flow.type('fresh', fresh); flow.type('again', fresh) }
  fill(A, B)
  net.lost = 2
  for (let i = 0; i < 2; i++) { assert.equal(await flow.save(), false); assert.match(state.error, new RegExp(OFFLINE_TEXT)) }
  assert.equal(await flow.save(), true)
  assert.equal(state.note, WEB_PIN_SET_TEXT.doneWeb)
  const key = net.sent[0].client_id
  assert.deepEqual(net.sent, Array(3).fill({ pin: B, old: A, client_id: key }))
  assert.equal((await s.row()).failed, 0)
  fill(A, C)
  assert.equal(await flow.save(), false)
  assert.equal(state.error, 'PIN 不對，還可以試 4 次')
  assert.notEqual(net.sent[3].client_id, key)
  for (const secret of [A, B, C, key, net.sent[3].client_id]) assert.ok(!lines.join('\n').includes(secret))
  assert.ok(lines.length > 0)
})
