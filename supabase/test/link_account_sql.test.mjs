import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224330000_link_account.sql'
const PGlite = await fastPGlite()
const T = n => `aaaaaaaa-0000-0000-0000-00000000000${n}`

test('#6216 實跑：帳號旗標恰好是 true、節點在用才算開；沒設、字串、停用、不存在的節點都是關；只開給 service_role；回復檔拿得掉', { skip: PGlite ? false : '沒有安裝 @electric-sql/pglite' }, async () => {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
  await db.exec(`
    insert into relay.tenants(id, features) values ('${T(1)}', '{"link_push": true}'), ('${T(2)}', '{}'), ('${T(3)}', '{"link_push": "true"}');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, status) values
      ('on', '開', 'k1', 'b1', 'member', '${T(1)}', 'active'), ('dead', '停', 'k2', 'b2', 'member', '${T(1)}', 'revoked'),
      ('off', '關', 'k3', 'b3', 'member', '${T(2)}', 'active'), ('text', '字', 'k4', 'b4', 'member', '${T(3)}', 'active');`)
  const on = async node => (await db.query('select public.asn_relay_link_account($1) as v', [node])).rows[0].v
  assert.deepEqual([await on('on'), await on('dead'), await on('off'), await on('text'), await on('none')], [true, false, false, false, false])
  const can = async role => (await db.query(`select has_function_privilege('${role}', 'public.asn_relay_link_account(text)', 'execute') as v`)).rows[0].v
  assert.deepEqual([await can('anon'), await can('authenticated'), await can('service_role')], [false, false, true])
  await db.exec(runnable(readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)))
  await assert.rejects(on('on'))
})
