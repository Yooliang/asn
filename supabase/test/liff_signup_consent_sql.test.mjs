import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224140900_liff_signup_consent.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PHN = 'phn7a1'
const L1 = 'U' + 'a'.repeat(32), L2 = 'U' + 'b'.repeat(32)
const hash = s => createHash('sha256').update(s).digest('hex')

test('#4409 靜態：新的記身分函式與看邀請函式只授權 service_role；舊的三參數版拿掉；回復檔換回三參數版、拿掉新欄位', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  for (const fn of ['asn_relay_line_identity_bind(text, uuid, text, text)', 'asn_relay_group_invite_peek(text)']) {
    assert.ok(mig.includes(`revoke all on function public.${fn} from public, anon, authenticated;`), fn)
    assert.ok(mig.includes(`grant execute on function public.${fn} to service_role;`), fn)
    assert.ok(down.includes(`drop function if exists public.${fn};`), fn)
  }
  assert.ok(mig.includes('drop function if exists public.asn_relay_line_identity_bind(text, uuid, text);'))
  assert.ok(down.includes('grant execute on function public.asn_relay_line_identity_bind(text, uuid, text) to service_role;'))
  for (const col of ['consent_version', 'consent_at']) assert.ok(down.includes(`drop column if exists ${col};`), col)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /grant [^;]*to (anon|authenticated|public)/)
  }
})

async function boot(apply = true) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(x => x < F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '阿明');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機');`)
  await db.query(`insert into relay.line_identities (line_user_id, user_id, auth_email) values ($1, $2, 'line-old@line.invalid')`, [L2, U2])
  if (apply) await db.exec(runnable(mig))
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  return { db, rpc }
}

test('#4409 實跑：建帳號時記下同意版本與時間；沒帶同意或格式不對回 bad_request 不寫入；之前就有的帳號同意欄位留空', { skip }, async () => {
  const { db, rpc } = await boot()
  const bind = (v, line = L1) => rpc('asn_relay_line_identity_bind', { p_line_user_id: line, p_user_id: U1, p_auth_email: 'line-a@line.invalid', p_consent_version: v })
  for (const bad of [null, '', 'a b', 'x'.repeat(33), '版本']) assert.deepEqual(await bind(bad), { error: 'bad_request' }, String(bad))
  assert.equal((await db.query('select count(*)::int n from relay.line_identities where line_user_id = $1', [L1])).rows[0].n, 0)
  assert.deepEqual(await bind('4409-v1'), { user_id: U1, auth_email: 'line-a@line.invalid', created: true })
  const row = (await db.query('select consent_version v, consent_at is not null t, consent_at <= now() n from relay.line_identities where line_user_id = $1', [L1])).rows[0]
  assert.deepEqual(row, { v: '4409-v1', t: true, n: true })
  const old = (await db.query('select consent_version v, consent_at a from relay.line_identities where line_user_id = $1', [L2])).rows[0]
  assert.deepEqual(old, { v: null, a: null })
  await assert.rejects(db.query(`update relay.line_identities set consent_at = null where line_user_id = $1`, [L1]), /line_identities_consent_check/)
  await assert.rejects(rpc('asn_relay_line_identity_bind', { p_line_user_id: L1, p_user_id: U1, p_auth_email: 'line-a@line.invalid' }), /does not exist|function/)
})

test('#4409 實跑：同一個 LINE 使用者再記一次身分，原本的同意版本與時間不變，回原本的帳號', { skip }, async () => {
  const { db, rpc } = await boot()
  const bind = (v, user = U1) => rpc('asn_relay_line_identity_bind', { p_line_user_id: L1, p_user_id: user, p_auth_email: 'line-a@line.invalid', p_consent_version: v })
  assert.equal((await bind('4409-v1')).created, true)
  await db.query(`update relay.line_identities set consent_at = '2026-01-02 03:04:05+00' where line_user_id = $1`, [L1])
  const was = async () => (await db.query(`select consent_version v, consent_at::text a from relay.line_identities where line_user_id = $1`, [L1])).rows[0]
  const before = await was()
  assert.deepEqual(await bind('4409-v2'), { user_id: U1, auth_email: 'line-a@line.invalid', created: true })
  assert.deepEqual(await bind('4409-v3', U2), { user_id: U1, auth_email: 'line-a@line.invalid', created: false })
  assert.deepEqual(await was(), before)
  assert.equal(before.v, '4409-v1')
  assert.equal((await db.query('select count(*)::int n from relay.line_identities where line_user_id = $1', [L1])).rows[0].n, 1)
})

async function world(apply = true) {
  const { db, rpc } = await boot(apply)
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [] })
  const invite = (c, extra = {}) => rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: PHN, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
    p_invitee: 'line', p_perm: null, p_ai_note: null, p_consent_version: null, ...extra,
  })
  const peek = c => rpc('asn_relay_group_invite_peek', { p_code_hash: hash(c) })
  return { db, rpc, g, invite, peek }
}

test('#4409 實跑：不需登入看邀請——有效的只回三個欄位（是否有效、邀請人、群組名），不回群組代號、成員、期限、權限', { skip }, async () => {
  const w = await world()
  await w.invite('c1')
  assert.deepEqual(await w.peek('c1'), { valid: true, inviter_name: '阿明', room_name: '案子' })
  await w.db.query(`insert into relay.roster(node, name, engine, seen_at) values ('${PHN}', 'p01', 'claude', now())`)
  await w.invite('c2', { p_kind: 'conversation', p_room: null, p_src_node: PHN, p_src_agent: 'p01', p_seed: 0 })
  assert.deepEqual(await w.peek('c2'), { valid: true, inviter_name: '阿明', room_name: null })
  assert.equal(JSON.stringify(await w.peek('c1')).includes(w.g.id), false)
})

test('#4409 實跑：不需登入看邀請——沒這個碼、已用、過期、撤銷都只回 valid=false，不分原因；雜湊格式不對 bad_request；看了不留痕跡', { skip }, async () => {
  const w = await world()
  for (const c of ['used', 'old', 'gone']) await w.invite(c)
  await w.db.query(`update relay.person_invites set used_at = now(), used_by_user = $1 where code_hash = $2`, [U2, hash('used')])
  await w.db.query(`update relay.person_invites set expires_at = now() - interval '1 second' where code_hash = $1`, [hash('old')])
  await w.db.query(`update relay.person_invites set revoked_at = now() where code_hash = $1`, [hash('gone')])
  for (const c of ['nope', 'used', 'old', 'gone']) assert.deepEqual(await w.peek(c), { valid: false }, c)
  for (const bad of [null, '', 'A'.repeat(64), 'a'.repeat(63)]) assert.deepEqual(await w.rpc('asn_relay_group_invite_peek', { p_code_hash: bad }), { error: 'bad_request' }, String(bad))
  const n = async t => (await w.db.query(`select count(*)::int n from ${t}`)).rows[0].n
  assert.equal(await n('relay.invite_attempts'), 0)
  assert.equal((await w.db.query(`select count(*)::int n from relay.person_invites where used_at is not null`)).rows[0].n, 1)
})

test('#4409 還原驗證：沒套本 migration 時沒有看邀請的函式、記身分還能不帶同意就建（就是這張要擋的）', { skip }, async () => {
  const w = await world(false)
  await w.invite('c1')
  await assert.rejects(w.peek('c1'), /does not exist|function/)
  const r = await w.rpc('asn_relay_line_identity_bind', { p_line_user_id: L1, p_user_id: U1, p_auth_email: 'line-a@line.invalid' })
  assert.equal(r.created, true)
})

test('#4409 實跑：回復檔套得上，套完回到三參數的記身分、沒有看邀請函式、同意欄位拿掉', { skip }, async () => {
  const { db, rpc } = await boot()
  await db.exec(runnable(down))
  assert.equal((await rpc('asn_relay_line_identity_bind', { p_line_user_id: L1, p_user_id: U1, p_auth_email: 'line-a@line.invalid' })).created, true)
  await assert.rejects(rpc('asn_relay_group_invite_peek', { p_code_hash: hash('c1') }), /does not exist|function/)
  const cols = (await db.query(`select column_name from information_schema.columns where table_schema = 'relay' and table_name = 'line_identities' and column_name like 'consent%'`)).rows
  assert.deepEqual(cols, [])
})
