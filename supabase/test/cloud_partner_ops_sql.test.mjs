import { closeAtEnd } from './_pglite_close.mjs'
import { boot as bootBase, files, one, read, rows, skip, PC } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

closeAtEnd()
const F = '20261228110100_cloud_partner_ops.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const boot = () => bootBase(f => f <= F)
const capsOf = async db => (await rows(db, "select p.prosrc s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'asn_relay_set_node_caps'"))[0].s
const sourceOf = async db => (await rows(db, "select p.prosrc s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'asn_relay_partner_op'"))[0].s
const NARROW = "if p_op <> 'info' and v_l is null then"
const WIDE = "if p_op <> 'info' and v_l is null and not (p_op = 'rename' and relay.cloud_takes_ops(p_node)) then"

test('靜態：不整支重寫別人也在改的函式；對外權限不變', () => {
  assert.equal(files.filter(f => f.startsWith('20261228110100_')).length, 1)
  for (const sql of [mig, down]) {
    assert.doesNotMatch(sql, /^\s*--/m)
    assert.doesNotMatch(sql, /function public\.asn_relay_set_node_caps\([^)]*\)\s+returns/)
    assert.doesNotMatch(sql, /grant execute[^;]*to (anon|authenticated|public)/)
    assert.doesNotMatch(sql, /delete |truncate |drop table/i)
  }
  assert.match(mig, /revoke all on function relay\.cloud_takes_ops\(text\) from public, anon, authenticated;/)
})

test('實跑：下令的函式只換那一行，重套一次不變；回復後一字不差，能力也不收了', { skip }, async () => {
  const db = await boot()
  const now = await sourceOf(db)
  const caps = await capsOf(db)
  assert.equal(now.split(WIDE).length, 2)
  assert.match(caps, /'partner_ops'/)
  assert.match(caps, /'dm_sync'/)
  await db.exec(mig)
  assert.equal(await sourceOf(db), now)
  await one(db, 'public.asn_relay_set_node_caps($1, $2::jsonb)', [PC, '{"partner_ops":1,"cloud_presence":1,"dm_sync":1}'])
  await db.exec(down)
  assert.equal(await sourceOf(db), now.replace(WIDE, NARROW))
  assert.deepEqual((await rows(db, 'select caps from relay.nodes where id = $1', [PC]))[0].caps, { cloud_presence: 1, dm_sync: 1 })
  assert.equal(await capsOf(db), caps.replace("'partner_ops', ", ''))
  assert.deepEqual(await one(db, 'public.asn_relay_set_node_caps($1, $2::jsonb)', [PC, '{"partner_ops":1}']), { error: 'bad_request' })
  await db.exec(mig)
  assert.deepEqual(await one(db, 'public.asn_relay_set_node_caps($1, $2::jsonb)', [PC, '{"partner_ops":1}']), { ok: true })
})
