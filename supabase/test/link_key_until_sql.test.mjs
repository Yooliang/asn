import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { LINK_KEY_GRACE_SECONDS } from '../functions/_shared/link_token.ts'

closeAtEnd()
const F = '20261226500000_link_key_until.sql'
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const T = 'aaaaaaaa-0000-0000-0000-000000000001'
const OLD = 'a'.repeat(64), NEW = 'b'.repeat(64)

test('#6187 實跑：現用的鑰匙、寬限中的舊鑰匙各回什麼；寬限過了、別台的、停用的都是空的；只開給 service_role；回復檔拿得掉', { skip }, async () => {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into relay.tenants(id) values ('${T}');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, status) values
      ('pc', '電腦', '${OLD}', 'b1', 'member', '${T}', 'active'), ('dead', '停', 'k2', 'b2', 'member', '${T}', 'revoked');`)
  const ask = async (node, hash) => (await db.query('select public.asn_relay_link_key_until($1, $2) as v', [node, hash])).rows[0]?.v ?? null
  const left = async () => (await db.query(`select floor(extract(epoch from prev_key_until))::int n, extract(epoch from prev_key_until - now())::float s from relay.nodes where id = 'pc'`)).rows[0]
  assert.deepEqual([await ask('pc', OLD), await ask('pc', NEW), await ask('dead', 'k2'), await ask('none', OLD)], [{ current: true }, {}, null, null])
  await db.query('select public.asn_relay_node_rotate_key($1, $2, $3)', ['pc', NEW, '00000000-0000-4000-8000-000000000001'])
  const { n, s } = await left()
  assert.deepEqual([await ask('pc', OLD), await ask('pc', NEW)], [{ until: n }, { current: true }])
  assert.ok(s > LINK_KEY_GRACE_SECONDS - 60 && s <= LINK_KEY_GRACE_SECONDS, `後台查不到時用的上限要跟換鑰寬限一樣長：${s}`)
  await db.exec(`update relay.nodes set prev_key_until = now() - interval '1 second' where id = 'pc'`)
  assert.deepEqual(await ask('pc', OLD), {})
  const can = async role => (await db.query(`select has_function_privilege('${role}', 'public.asn_relay_link_key_until(text, text)', 'execute') as v`)).rows[0].v
  assert.deepEqual([await can('anon'), await can('authenticated'), await can('service_role')], [false, false, true])
  await db.exec(runnable(readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)))
  await assert.rejects(ask('pc', NEW))
})
