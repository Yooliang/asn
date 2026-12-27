import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { relayWorld, sha } from './_relay_entry.mjs'

const MIG = '20261225813000_device_code_poll_retry.sql'
const PREV = '20261216060000_device_key_bind_code.sql'
const NEXT = '20261226495000_device_code_poll_unexpired.sql'
const LATER = '20261226630000_device_code_poll_tenant_inactive.sql'
const DOWN = runnable(readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`))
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
  const nodes = async () => (await db.query(`select id, key_hash from relay.nodes where owner_user = $1 and status = 'active' order by id`, [U1])).rows
  const poll = async (deviceCode) => {
    await db.exec(`update relay.device_codes set last_poll_at = now() - interval '1 minute'`)
    return await w.call('device_code_poll', { body: { device_code: deviceCode } })
  }
  const works = async (key) => (await w.call('whoami', { as: key, method: 'GET' })).status === 200
  async function join(body = {}, name = '阿明的主機') {
    const s = await w.call('device_code_start', { body })
    assert.equal(s.status, 200, JSON.stringify(s.body))
    const a = await w.call('device_code_approve', { user: U1, body: { user_code: s.body.user_code, name } })
    assert.equal(a.status, 200, JSON.stringify(a.body))
    const first = await poll(s.body.device_code)
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.equal(first.body.status, 'approved')
    return { dc: s.body.device_code, id: a.body.id, key: first.body.key }
  }
  return { db, w, nodes, poll, works, join }
}

test('#8013 核准那次回應沒送到：同一台再問一次，拿到同一個節點和新金鑰；舊的那把不能用、新的能用；設備只多一台', { skip }, async () => {
  const s = await boot()
  const before = (await s.nodes()).length
  const lost = await s.join()
  const again = await s.poll(lost.dc)
  assert.equal(again.status, 200, JSON.stringify(again.body))
  assert.deepEqual([again.body.status, again.body.id], ['approved', lost.id])
  assert.ok(again.body.key && again.body.key !== lost.key, '要是一把新的金鑰')
  assert.equal((await s.nodes()).length, before + 1, '設備清單只多一台')
  assert.equal((await s.nodes()).find((n) => n.id === lost.id).key_hash, sha(again.body.key))
  assert.equal(await s.works(lost.key), false, '沒送到的那把作廢')
  assert.equal(await s.works(again.body.key), true, '這一台連得上')
})

test('#8013 金鑰用過就不再給：主機連上後再拿裝置碼來問，回已過期、金鑰不被換掉', { skip }, async () => {
  const s = await boot()
  const j = await s.join()
  assert.equal(await s.works(j.key), true)
  const late = await s.poll(j.dc)
  assert.deepEqual([late.status, late.body], [410, { error: 'expired' }])
  assert.equal(await s.works(j.key), true, '正在用的那把不受影響')
})

test('#8013 超過一分鐘不再給', { skip }, async () => {
  const s = await boot()
  const j = await s.join()
  const kept = (await s.nodes()).find((n) => n.id === j.id).key_hash
  await s.db.exec(`update relay.device_codes set consumed_at = consumed_at - interval '61 seconds'`)
  await s.db.exec(`update relay.nodes set last_seen_at = last_seen_at - interval '61 seconds' where id = '${j.id}'`)
  const late = await s.poll(j.dc)
  assert.deepEqual([late.status, late.body], [410, { error: 'expired' }])
  assert.equal((await s.nodes()).find((n) => n.id === j.id).key_hash, kept)
})

test('#8013 節點已撤銷不再給，也不會被救回來', { skip }, async () => {
  const s = await boot()
  const j = await s.join()
  await s.db.exec(`update relay.nodes set status = 'left', key_hash = 'revoked:x' where id = '${j.id}'`)
  const late = await s.poll(j.dc)
  assert.deepEqual([late.status, late.body], [410, { error: 'expired' }])
  const row = (await s.db.query(`select status, key_hash from relay.nodes where id = $1`, [j.id])).rows[0]
  assert.deepEqual(row, { status: 'left', key_hash: 'revoked:x' })
})

test('#8013 雲端代理的加入碼照舊只能用一次', { skip }, async () => {
  const s = await boot()
  const j = await s.join({ kind: 'cloud', name: '雲端一號' })
  const again = await s.poll(j.dc)
  assert.deepEqual([again.status, again.body], [410, { error: 'expired' }])
  assert.equal(await s.works(j.key), true)
})

test('#8013 拿掉這支 migration：再問一次就是已過期（修正前的樣子）', { skip }, async () => {
  const s = await boot(migrationFiles().filter((f) => f !== MIG && f !== NEXT && f !== LATER))
  const j = await s.join()
  const again = await s.poll(j.dc)
  assert.deepEqual([again.status, again.body], [410, { error: 'expired' }])
})

test('#8013 回復檔：換回上一版的輪詢、拿掉新欄位，套回來又正常', { skip }, async () => {
  assert.equal(pick(DOWN, 'asn_device_code_poll'), pick(readMigration(PREV), 'asn_device_code_poll'))
  assert.match(DOWN, /^begin;\n[\s\S]*\ncommit;\n$/)
  const s = await boot(migrationFiles().filter((f) => f !== NEXT))
  await s.db.exec(DOWN)
  assert.equal((await s.db.query(`select count(*)::int n from information_schema.columns where table_schema = 'relay' and table_name = 'device_codes' and column_name = 'consumed_at'`)).rows[0].n, 0)
  const old = await s.join()
  assert.equal((await s.poll(old.dc)).status, 410)
  await s.db.exec(runnable(readMigration(MIG)))
  const j = await s.join()
  assert.equal((await s.poll(j.dc)).body.status, 'approved')
})
