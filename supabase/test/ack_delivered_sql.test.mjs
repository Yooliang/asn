import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224320000_ack_delivered.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const T = 'aaaaaaaa-0000-0000-0000-000000000001'
const PUSHED = 'bbbbbbbb-0000-0000-0000-000000000001', PULLED = 'bbbbbbbb-0000-0000-0000-000000000002', OTHER = 'bbbbbbbb-0000-0000-0000-000000000003'

test('#6215 靜態：回復檔只差補送達時間那一段，兩份都只開給 service_role', () => {
  assert.equal(mig.replace(', delivered_at = coalesce(delivered_at, now())', ''), down)
  assert.notEqual(mig, down)
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.doesNotMatch(mig, /grant execute[^;]*to (anon|authenticated|public)/)
})

test('#6215 實跑：推送直接顯示的信沒經過拉信，確認時補上送達時間；拉過的信送達時間不動；別的節點的信動不了；套回復檔就不補', { skip }, async () => {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files) await db.exec(runnable(readMigration(f)))
  await db.exec(`
    insert into relay.tenants(id) values ('${T}');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, status) values
      ('web1', '網頁', 'k1', 'b1', 'member', '${T}', 'active'), ('wrk1', '工作機', 'k2', 'b2', 'member', '${T}', 'active');
    insert into relay.messages(id, tenant_id, from_node, to_node, to_agent, body, delivered_at) values
      ('${PUSHED}', '${T}', 'wrk1', 'web1', '網頁', '推送來的', null),
      ('${PULLED}', '${T}', 'wrk1', 'web1', '網頁', '拉回來的', '2026-12-24T00:00:00Z'),
      ('${OTHER}', '${T}', 'web1', 'wrk1', null, '別人的', null);`)
  const ack = async () => (await db.query('select public.asn_relay_ack($1, $2::uuid[]) as n', ['web1', [PUSHED, PULLED, OTHER]])).rows[0].n
  const rows = async () => Object.fromEntries((await db.query('select id, delivered_at, acked_at from relay.messages')).rows.map(r => [r.id, r]))
  assert.equal(await ack(), 2)
  const after = await rows()
  assert.ok(after[PUSHED].acked_at && after[PUSHED].delivered_at)
  assert.equal(new Date(after[PULLED].delivered_at).toISOString(), '2026-12-24T00:00:00.000Z')
  assert.deepEqual([after[OTHER].delivered_at, after[OTHER].acked_at], [null, null])
  await db.exec(`update relay.messages set acked_at = null, delivered_at = null where id = '${PUSHED}'`)
  await db.exec(runnable(down))
  assert.equal(await ack(), 1)
  assert.equal((await rows())[PUSHED].delivered_at, null)
})
