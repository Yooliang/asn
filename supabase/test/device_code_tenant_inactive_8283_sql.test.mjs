import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { relayWorld } from './_relay_entry.mjs'

const MIG = '20261226630000_device_code_poll_tenant_inactive.sql'
const PREV = '20261226495000_device_code_poll_unexpired.sql'
const DOWN = runnable(readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`))
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-4111-8111-111111111111'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001'

closeAtEnd()

async function boot(files = migrationFiles()) {
  const db = track(await PGlite.after([SUPABASE_STUBS, ...files.map((f) => runnable(readMigration(f))), `
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '阿明');`]))
  const w = await relayWorld(db)
  const keyHash = async (id) => (await db.query(`select key_hash from relay.nodes where id = $1`, [id])).rows[0].key_hash
  const poll = async (deviceCode) => {
    await db.exec(`update relay.device_codes set last_poll_at = now() - interval '1 minute'`)
    return await w.call('device_code_poll', { body: { device_code: deviceCode } })
  }
  const works = async (key) => (await w.call('whoami', { as: key, method: 'GET' })).status === 200
  const tenant = (status) => db.exec(`update relay.tenants set status = '${status}' where id = '${T1}'`)
  async function approved() {
    const s = await w.call('device_code_start', { body: {} })
    assert.equal(s.status, 200, JSON.stringify(s.body))
    const a = await w.call('device_code_approve', { user: U1, body: { user_code: s.body.user_code, name: '阿明的主機' } })
    assert.equal(a.status, 200, JSON.stringify(a.body))
    return { dc: s.body.device_code, uc: s.body.user_code, id: a.body.id }
  }
  return { db, w, keyHash, poll, works, tenant, approved }
}

const INACTIVE = [403, { error: 'tenant_inactive' }]

test('#8283 核准後帳號停用：主機領取回帳號停用，不發金鑰，節點仍是不可用的待領狀態', { skip }, async () => {
  const s = await boot()
  const a = await s.approved()
  await s.tenant('suspended')
  const r = await s.poll(a.dc)
  assert.deepEqual([r.status, r.body], INACTIVE)
  assert.match(await s.keyHash(a.id), /^pending:/)
  assert.equal((await s.db.query(`select status from relay.device_codes where node_id = $1`, [a.id])).rows[0].status, 'approved')
})

test('#8283 帳號恢復後：同一個裝置碼照常領到金鑰，金鑰可用', { skip }, async () => {
  const s = await boot()
  const a = await s.approved()
  await s.tenant('suspended')
  assert.equal((await s.poll(a.dc)).status, 403)
  await s.tenant('active')
  const r = await s.poll(a.dc)
  assert.deepEqual([r.status, r.body.status, r.body.id], [200, 'approved', a.id])
  assert.equal(await s.works(r.body.key), true)
})

test('#8283 沒停用的帳號：核准後領取照舊拿到可用的金鑰', { skip }, async () => {
  const s = await boot()
  const a = await s.approved()
  const r = await s.poll(a.dc)
  assert.deepEqual([r.status, r.body.status, r.body.id], [200, 'approved', a.id])
  assert.equal(await s.works(r.body.key), true)
})

test('#8283 帳號停用中：核准那一步就回帳號停用（跟領取同一個代號）', { skip }, async () => {
  const s = await boot()
  const st = await s.w.call('device_code_start', { body: {} })
  await s.tenant('suspended')
  const a = await s.w.call('device_code_approve', { user: U1, body: { user_code: st.body.user_code, name: '阿明的主機' } })
  assert.deepEqual([a.status, a.body], INACTIVE)
})

test('#8283 交出後一分鐘內再問、但帳號已停用：回帳號停用，原本的金鑰不被換掉', { skip }, async () => {
  const s = await boot()
  const a = await s.approved()
  const first = await s.poll(a.dc)
  assert.equal(first.body.status, 'approved')
  const kept = await s.keyHash(a.id)
  await s.tenant('suspended')
  const again = await s.poll(a.dc)
  assert.deepEqual([again.status, again.body], INACTIVE)
  assert.equal(await s.keyHash(a.id), kept)
})

test('#8283 拿掉這支 migration：帳號停用時領取沒有回帳號停用（修正前的樣子）', { skip }, async () => {
  const s = await boot(migrationFiles().filter((f) => f !== MIG))
  const a = await s.approved()
  await s.tenant('suspended')
  const r = await s.poll(a.dc)
  assert.deepEqual([r.status, r.body.status], [200, 'approved'])
})

test('#8283 回復檔逐字等於上一版，實套 down→up', { skip }, async () => {
  assert.equal(readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`), readMigration(PREV))
  assert.match(DOWN, /^begin;\n[\s\S]*\ncommit;\n$/)
  const s = await boot()
  await s.db.exec(DOWN)
  const old = await s.approved()
  await s.tenant('suspended')
  assert.equal((await s.poll(old.dc)).body.status, 'approved')
  await s.tenant('active')
  await s.db.exec(runnable(readMigration(MIG)))
  const a = await s.approved()
  await s.tenant('suspended')
  const r = await s.poll(a.dc)
  assert.deepEqual([r.status, r.body], INACTIVE)
})
