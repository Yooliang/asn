import { U1, boot, files, one as call, read, skip } from './_partner_sync_boot.mjs'
import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()

const F = '20261231061000_setup_login_grok_minimax.sql'
const mig = read(F)
const down = fs.readFileSync(new URL('../rollback/20261231061000_setup_login_grok_minimax_down.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PC = 'wrk9b2', PHONE = 'pho1n1'
const RID = 'A'.repeat(22), KEY = 'B'.repeat(43), SIG = 'C'.repeat(86)
const NAMES = "'asn_setup_request', 'asn_relay_setup_poll', 'asn_relay_setup_code_put', 'asn_relay_set_node_caps', 'setup_kind_version_ok'"

const payload = (vendor, rid = RID) => JSON.stringify({ v: 'asn-device-login-req-v1', rid, t_node: PC, p_node: PHONE, vendor, p_eph_pub: KEY, exp: Math.floor(Date.now() / 1000) + 600 })
const ask = (db, kind, text = payload(kind)) => call(db, 'public.asn_setup_request($1, $2, $3, $4, $5, $6)', [U1, PC, kind, text, text && SIG, text && PHONE])
const poll = db => call(db, 'public.asn_relay_setup_poll($1, $2)', [PC, '0.9.0'])
const put = db => call(db, 'public.asn_relay_setup_code_put($1, $2, $3, $4, $5)', [PC, RID, KEY, 'D'.repeat(64), SIG])
const defs = async db => (await db.query(`select proname, pg_get_functiondef(oid) d from pg_proc where proname in (${NAMES}) order by proname`)).rows
const checks = async db => (await db.query("select conname, pg_get_constraintdef(oid) d from pg_constraint where conname in ('setup_requests_kind_check', 'setup_requests_device_ck') order by conname")).rows
const kinds = async db => (await db.query('select kind, status from relay.setup_requests')).rows

async function ready() {
  const db = await boot(f => f < F)
  await db.exec(`
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform)
      values ('${PHONE}', '手機', 'k9', 'bell-ph', 'member', 'aaaaaaaa-0000-0000-0000-000000000001', '${U1}', 'active', '手機', 'android');
    insert into relay.device_keys(node, tenant_id, sign_pub) values ('${PHONE}', 'aaaaaaaa-0000-0000-0000-000000000001', '${KEY}');
    insert into relay.asn_presence(node, window_name, status, version, updated_at) values ('${PC}', 'w', 'online', '0.9.0', now());`)
  return db
}
const caps = (db, c) => call(db, 'public.asn_relay_set_node_caps($1, $2::jsonb)', [PC, JSON.stringify(c)])
const letIn = async db => assert.deepEqual(await caps(db, { login_phone: 1, login_grok: 1, login_minimax: 1 }), { ok: true })

test('#9226 靜態：兩支都在交易裡、不動權限；版本號沒撞', () => {
  for (const f of [mig, down]) { assert.match(f, /^begin;$/m); assert.match(f, /^commit;$/m); assert.doesNotMatch(f, /truncate |drop table|grant /i) }
  assert.doesNotMatch(mig, /delete /i)
  assert.equal(files.filter(f => f.startsWith('20261231061000_')).length, 1)
})

test('#9226 實跑：套用後收得下 MiniMax 和 Grok；電腦沒說它會，一律回版本太舊，什麼都不留', { skip }, async () => {
  const db = await ready()
  assert.equal((await ask(db, 'minimax')).error, 'bad_request')
  assert.equal((await caps(db, { login_minimax: 1 })).error, 'bad_request')
  await db.exec(mig)
  assert.equal((await ask(db, 'minimax')).error, 'asn_outdated')
  for (const [able, kind] of [[{ login_phone: 1 }, 'minimax'], [{ login_grok: 1 }, 'minimax'], [{ login_minimax: 1 }, 'grok']]) {
    await caps(db, able)
    assert.equal((await ask(db, kind)).error, 'asn_outdated', `會 ${Object.keys(able)} 不等於會 ${kind}`)
  }
  await letIn(db)
  await db.exec(`update relay.asn_presence set version = '0.4.99' where node = '${PC}'`)
  for (const kind of ['minimax', 'grok']) assert.equal((await ask(db, kind)).error, 'asn_outdated', `${kind}：說會也不行，版本要 0.5.0 以上`)
  assert.deepEqual(await kinds(db), [])
  assert.equal((await ask(db, 'gemini')).error, 'bad_request', '沒開放的廠牌照舊不收')
})

for (const kind of ['minimax', 'grok']) {
  test(`#9226 實跑：電腦說它會登入 ${kind}，要求帶著簽章交給電腦、代碼放得進去；沒帶簽章的不收`, { skip }, async () => {
    const db = await ready()
    await db.exec(mig)
    await letIn(db)
    assert.equal((await ask(db, kind, null)).error, 'bad_request')
    assert.equal((await ask(db, kind, payload('codex'))).error, 'bad_request', '簽的是別家')
    assert.deepEqual(await ask(db, kind), { ok: true, already: false, state: 'pending' })
    const got = await poll(db)
    assert.deepEqual([got.requested, got.kind, got.rid, got.sig, got.p_node, got.p_sign_pub], [true, kind, RID, SIG, PHONE, KEY])
    assert.deepEqual(await put(db), { ok: true })
    assert.equal((await put(db)).error, 'not_found', '同一筆只放一次')
  })
}

test('#9226 實跑：Codex 和 Claude 照舊；重套不變；回復後五支函式和兩條規則跟原本一字不差，MiniMax、Grok 的要求清掉', { skip }, async () => {
  const db = await ready()
  const before = [await defs(db), await checks(db)]
  await db.exec(mig)
  const after = [await defs(db), await checks(db)]
  assert.equal(after[0].length, 5)
  after[0].forEach((f, i) => assert.notEqual(f.d, before[0][i].d, f.proname))
  await db.exec(mig)
  assert.deepEqual([await defs(db), await checks(db)], after)
  assert.equal((await ask(db, 'codex')).state, 'pending')
  assert.equal((await poll(db)).rid, RID)
  assert.deepEqual(await put(db), { ok: true })
  await db.exec('delete from relay.setup_requests')
  assert.equal((await ask(db, 'claude', null)).state, 'pending')
  assert.deepEqual(await poll(db), { requested: true, requested_by: U1, kind: 'claude', mode: 'install' })
  await db.exec('delete from relay.setup_requests')
  await letIn(db)
  assert.equal((await ask(db, 'minimax')).state, 'pending')
  await db.exec(down)
  assert.deepEqual(await kinds(db), [])
  assert.deepEqual((await db.query(`select caps from relay.nodes where id = '${PC}'`)).rows[0].caps, { login_phone: 1 })
  assert.deepEqual([await defs(db), await checks(db)], before)
})
