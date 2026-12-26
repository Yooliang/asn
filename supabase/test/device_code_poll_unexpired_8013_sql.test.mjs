import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { relayWorld } from './_relay_entry.mjs'

const MIG = '20261226495000_device_code_poll_unexpired.sql'
const PREV = '20261225813000_device_code_poll_retry.sql'
const NEXT = '20261226630000_device_code_poll_tenant_inactive.sql'
const down = (f) => runnable(readMigration(`../rollback/${f.replace('.sql', '_down.sql')}`))
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-4111-8111-111111111111'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001'

closeAtEnd()

const pick = (sql, name) => {
  const at = sql.indexOf(`create or replace function public.${name}(`)
  return at < 0 ? '' : sql.slice(at, sql.indexOf('$function$;', at))
}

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
  async function join() {
    const s = await w.call('device_code_start', { body: {} })
    assert.equal(s.status, 200, JSON.stringify(s.body))
    const a = await w.call('device_code_approve', { user: U1, body: { user_code: s.body.user_code, name: '阿明的主機' } })
    assert.equal(a.status, 200, JSON.stringify(a.body))
    const first = await poll(s.body.device_code)
    assert.equal(first.body.status, 'approved', JSON.stringify(first.body))
    return { dc: s.body.device_code, id: a.body.id, key: first.body.key }
  }
  const expireCode = () => db.exec(`update relay.device_codes set expires_at = now() - interval '1 second' where status = 'consumed'`)
  return { db, w, keyHash, poll, works, join, expireCode }
}

test('#8013 後續：交出後還在一分鐘內、但裝置碼已過期，再問回已過期，金鑰不被換掉', { skip }, async () => {
  const s = await boot()
  const j = await s.join()
  const kept = await s.keyHash(j.id)
  await s.expireCode()
  const late = await s.poll(j.dc)
  assert.deepEqual([late.status, late.body], [410, { error: 'expired' }])
  assert.equal(await s.keyHash(j.id), kept)
})

test('#8013 後續：裝置碼還沒到期時，一分鐘內再問照樣拿到同一個節點', { skip }, async () => {
  const s = await boot()
  const j = await s.join()
  const again = await s.poll(j.dc)
  assert.deepEqual([again.status, again.body.status, again.body.id], [200, 'approved', j.id])
})

test('#8013 後續：節點狀態已不是使用中、金鑰雜湊仍正常，再問回已過期，節點不被改回來', { skip }, async () => {
  const s = await boot()
  const j = await s.join()
  const kept = await s.keyHash(j.id)
  assert.doesNotMatch(kept, /^(revoked|pending):/)
  await s.db.exec(`update relay.nodes set status = 'left' where id = '${j.id}'`)
  const late = await s.poll(j.dc)
  assert.deepEqual([late.status, late.body], [410, { error: 'expired' }])
  const row = (await s.db.query(`select status, key_hash from relay.nodes where id = $1`, [j.id])).rows[0]
  assert.deepEqual(row, { status: 'left', key_hash: kept })
})

test('#8013 後續：拿掉這支 migration，裝置碼過期了一分鐘內再問仍會給（修正前的樣子）', { skip }, async () => {
  const s = await boot(migrationFiles().filter((f) => f !== MIG && f !== NEXT))
  const j = await s.join()
  await s.expireCode()
  const again = await s.poll(j.dc)
  assert.deepEqual([again.status, again.body.status], [200, 'approved'])
})

test('#8013 後續：回復檔逐字換回上一版的輪詢，套回來又正常', { skip }, async () => {
  assert.equal(pick(down(MIG), 'asn_device_code_poll'), pick(readMigration(PREV), 'asn_device_code_poll'))
  assert.match(down(MIG), /^begin;\n[\s\S]*\ncommit;\n$/)
  const s = await boot()
  await s.db.exec(down(MIG))
  const old = await s.join()
  await s.expireCode()
  assert.equal((await s.poll(old.dc)).body.status, 'approved')
  await s.db.exec(down(PREV))
  await s.db.exec(runnable(readMigration(PREV)))
  await s.db.exec(runnable(readMigration(MIG)))
  const j = await s.join()
  await s.expireCode()
  assert.equal((await s.poll(j.dc)).status, 410)
})
