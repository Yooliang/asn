import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { relayWorld } from './_relay_entry.mjs'

const MIG = '20261227540000_device_code_approve_again.sql'
const DOWN = runnable(readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`))
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const T2 = 'aaaaaaaa-0000-4000-8000-000000000002'

closeAtEnd()

async function boot(extra = '') {
  const db = track(await PGlite.after([SUPABASE_STUBS, ...migrationFiles().map((f) => runnable(readMigration(f))), `
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '阿明'), ('${T2}', '${U2}', '阿華');
    ${extra}`]))
  const w = await relayWorld(db)
  const count = async (t) => (await db.query(`select count(*)::int n from ${t}`)).rows[0].n
  const start = async (body = {}) => (await w.call('device_code_start', { body })).body
  const approve = async (code, { user = U1, ...body } = {}) => {
    const r = await w.call('device_code_approve', { user, body: { user_code: code, name: '阿明的主機', ...body } })
    return [r.status, r.body]
  }
  const poll = (code) => w.call('device_code_poll', { body: { device_code: code } })
  return { db, w, count, start, approve, poll }
}

const same = async (s, code, opts) => {
  const first = await s.approve(code, opts)
  assert.equal(first[0], 200, JSON.stringify(first))
  const was = [await s.count('relay.nodes'), await s.count('relay.account_events')]
  assert.deepEqual(await s.approve(code, opts), first)
  assert.deepEqual([await s.count('relay.nodes'), await s.count('relay.account_events')], was)
  return first
}

test('#8460 同一個人在期限內重按核准：回原本那一台，不多一台；主機領走金鑰以後重按也一樣，金鑰照用', { skip }, async () => {
  const s = await boot()
  const c = await s.start()
  const first = await same(s, c.user_code)
  const got = await s.poll(c.device_code)
  assert.deepEqual([got.body.status, got.body.id], ['approved', first[1].id])
  assert.deepEqual(await s.approve(c.user_code), first)
  assert.equal((await s.w.call('whoami', { as: got.body.key, method: 'GET' })).status, 200)
  assert.equal(await s.count('relay.nodes'), 1)
  assert.equal(await s.count('relay.device_code_attempts'), 0)
})

test('#8460 配對雲端重按：回同一位雲端夥伴，還說得出綁的是哪個帳號', { skip }, async () => {
  const s = await boot()
  const c = await s.start({ kind: 'cloud', name: '雲端阿明' })
  const [, body] = await same(s, c.user_code, { bind: { vendor: 'claude', email: 'a@x.y' } })
  assert.equal(body.kind, 'cloud')
})

test('#8460 別人拿同一組碼、過期的、那一台已經移除的：照舊說不行，也算一次猜錯', { skip }, async () => {
  const s = await boot()
  const c = await s.start()
  const [, { id }] = await s.approve(c.user_code)
  const no = [404, { error: 'invalid_code' }]
  assert.deepEqual(await s.approve(c.user_code, { user: U2 }), no)
  await s.db.query(`update relay.nodes set status = 'revoked' where id = $1`, [id])
  assert.deepEqual(await s.approve(c.user_code), no)
  await s.db.query(`update relay.nodes set status = 'active' where id = $1`, [id])
  await s.db.exec(`update relay.device_codes set expires_at = now() - interval '1 second'`)
  assert.deepEqual(await s.approve(c.user_code), no)
  assert.equal(await s.count('relay.device_code_attempts'), 3)
  assert.equal(await s.count('relay.nodes'), 1)
})

test('#8460 核准後帳號停用再重按：說帳號停用，不說成功', { skip }, async () => {
  const s = await boot()
  const c = await s.start()
  await s.approve(c.user_code)
  await s.db.exec(`update relay.tenants set status = 'suspended' where id = '${T1}'`)
  assert.deepEqual(await s.approve(c.user_code), [403, { error: 'tenant_inactive' }])
})

test('#8460 還原：換回原本的函式，重按又說碼不對', { skip }, async () => {
  const s = await boot(DOWN)
  const c = await s.start()
  assert.equal((await s.approve(c.user_code))[0], 200)
  assert.equal((await s.approve(c.user_code))[1].error, 'invalid_code')
})
