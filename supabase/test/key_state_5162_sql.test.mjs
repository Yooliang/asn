import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readMigration } from '../tools/schema-lib.mjs'
import { dmFixture, one, W1, W2, WEB, CLD, U1 } from './_dm_fixture.mjs'

closeAtEnd()
const FILE = '20261226481000_revoked_key_mark.sql'
const down = readMigration(`../rollback/${FILE.replace('.sql', '_down.sql')}`)
const { open, skip } = await dmFixture()
const world = async opts => {
  const w = await open(opts)
  return { ...w, state: hash => w.rpc('asn_relay_key_state', { p_key_hash: hash }) }
}

test('#5162 移除設備、撤銷雲端代理之後，舊金鑰查得到是被撤銷的；沒看過的、還在用的都不是', { skip }, async () => {
  const w = await world()
  for (const k of ['k3', 'k6', '沒看過']) assert.equal(await w.state(k), 'unknown')
  assert.equal(await w.rpc('asn_relay_leave', { p_node: W1 }), true)
  await w.rpc('asn_cloud_node_revoke', { p_user: U1, p_node: CLD })
  assert.deepEqual([await w.state('k3'), await w.state('k6'), await w.state('k4'), await w.state('沒看過')], ['revoked', 'revoked', 'unknown', 'unknown'])
  assert.match(await one(w.db, 'select key_hash from relay.nodes where id = $1', [W1]), /^revoked:/, '現用金鑰照舊換掉')
})

test('#5162 停用、換金鑰、網頁登出都不算撤銷；重新加入後舊的那把還是說撤銷', { skip }, async () => {
  const w = await world()
  await w.db.query(`update relay.nodes set status = 'disabled' where id = $1`, [W1])
  await w.db.query(`update relay.nodes set key_hash = 'k4-new' where id = $1`, [W2])
  await w.db.query(`update relay.nodes set status = 'revoked' where id = $1`, [WEB])
  for (const k of ['k3', 'k4', 'web:k5']) assert.equal(await w.state(k), 'unknown', k)
  await w.rpc('asn_relay_leave', { p_node: W2 })
  await w.db.query(`update relay.nodes set status = 'active', key_hash = 'k4-back' where id = $1`, [W2])
  assert.deepEqual([await w.state('k4-new'), await w.state('k4-back')], ['revoked', 'unknown'])
})

test('#5162 舊金鑰的記號只有後台服務讀得到，觸發函式外面叫不到', { skip }, async () => {
  const w = await world()
  for (const role of ['anon', 'authenticated']) {
    await w.db.exec(`set role ${role}`)
    await assert.rejects(() => w.db.query(`select public.asn_relay_key_state('k3')`), /permission denied/, role)
    await assert.rejects(() => w.db.query('select revoked_key_hash from relay.nodes'), /permission denied/, role)
    await w.db.exec('reset role')
    assert.equal(await one(w.db, `select has_function_privilege('${role}', 'relay.keep_revoked_key()', 'execute')`), false, role)
  }
  await w.db.exec('set role service_role')
  assert.equal(await w.state('k3'), 'unknown')
  await w.db.exec('reset role')
})

test('#5162 還原驗證：拿掉記住舊金鑰那一步就認不出撤銷；回復檔退得乾淨又能再套一次', { skip }, async () => {
  const cut = await world({ upto: FILE, mutate: { [FILE]: s => s.replace('new.revoked_key_hash := old.key_hash;', 'null;') } })
  await cut.rpc('asn_relay_leave', { p_node: W1 })
  assert.equal(await cut.state('k3'), 'unknown')
  const w = await world()
  await w.db.exec(down)
  await assert.rejects(() => w.state('k3'), /does not exist/)
  assert.equal(await w.rpc('asn_relay_leave', { p_node: W1 }), true)
  await w.db.exec(readMigration(FILE))
  await w.rpc('asn_relay_leave', { p_node: W2 })
  assert.equal(await w.state('k4'), 'revoked')
})
