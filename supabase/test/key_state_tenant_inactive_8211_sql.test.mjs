import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { refusedKey } from '../functions/_shared/key_state.ts'
import { readMigration } from '../tools/schema-lib.mjs'
import { dmFixture, all, PC, PHN, W1, T1 } from './_dm_fixture.mjs'

closeAtEnd()
const FILE = '20261229082000_key_state_tenant_inactive.sql'
const down = readMigration(`../rollback/${FILE.replace('.sql', '_down.sql')}`)
const { open, skip } = await dmFixture()
const world = async opts => {
  const w = await open(opts)
  const rpc = async (fn, args) => ({ data: await w.rpc(fn, args), error: null })
  return {
    ...w,
    tenant: status => w.db.query('update relay.tenants set status = $2 where id = $1', [T1, status]),
    async enter(hash) {
      const nodes = await all(w.db, 'select id from public.asn_relay_auth($1)', [hash])
      return nodes.length ? nodes[0].id : (await refusedKey(rpc, hash)).body
    },
  }
}
const NO = { error: 'unauthorized', reason: 'unknown' }
const PAUSED = { ...NO, code: 'tenant_inactive' }

test('#8211 桌面與手機的金鑰：沒停用照常進得去，停用說停用，恢復後同一把直接能用', { skip }, async () => {
  const w = await world()
  for (const [hash, id] of [['k2', PC], ['k1', PHN]]) {
    assert.equal(await w.enter(hash), id)
    for (const status of ['suspended', 'deleting']) {
      await w.tenant(status)
      assert.deepEqual(await w.enter(hash), PAUSED, `${id} ${status}`)
    }
    await w.tenant('active')
    assert.equal(await w.enter(hash), id, '恢復')
  }
})

test('#8211 停用時別人的帳號不受影響；沒看過的、已撤銷的、設備本身停用的都不說成帳號停用', { skip }, async () => {
  const w = await world()
  await w.rpc('asn_relay_leave', { p_node: W1 })
  await w.db.query(`update relay.nodes set status = 'disabled' where id = $1`, [PC])
  await w.tenant('suspended')
  assert.equal(await w.enter('k7'), 'oth3c4')
  assert.deepEqual([await w.enter('沒看過'), await w.enter('k3'), await w.enter('k2')], [NO, { ...NO, reason: 'revoked' }, NO])
})

test('#8211 剛換過金鑰、舊的那把還在寬限內也說停用；過了寬限就是不認得', { skip }, async () => {
  const w = await world()
  await w.tenant('suspended')
  await w.db.query(`update relay.nodes set key_hash = 'k1-new', prev_key_hash = 'k1', prev_key_until = now() + interval '1 hour' where id = $1`, [PHN])
  assert.deepEqual([await w.enter('k1-new'), await w.enter('k1')], [PAUSED, PAUSED])
  await w.db.query(`update relay.nodes set prev_key_until = now() - interval '1 second' where id = $1`, [PHN])
  assert.deepEqual(await w.enter('k1'), NO)
})

test('#8211 還原驗證：退回去就只說不認得，再套一次又分得出來；外面的角色叫不到', { skip }, async () => {
  const w = await world()
  await w.tenant('suspended')
  await w.db.exec(down)
  assert.deepEqual(await w.enter('k2'), NO)
  await w.db.exec(readMigration(FILE))
  assert.deepEqual(await w.enter('k2'), PAUSED)
  for (const role of ['anon', 'authenticated']) {
    await w.db.exec(`set role ${role}`)
    await assert.rejects(() => w.db.query(`select public.asn_relay_key_state('k2')`), /permission denied/, role)
    await w.db.exec('reset role')
  }
})
