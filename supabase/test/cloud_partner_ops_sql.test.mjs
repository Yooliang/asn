import { closeAtEnd } from './_pglite_close.mjs'
import { boot as bootBase, files, one, P, PC, PC2, read, rows, S, skip, T1, U1 } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

closeAtEnd()
const F = '20261230150000_cloud_partner_ops.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const boot = () => bootBase(f => f <= F)
const capsOf = async db => (await rows(db, "select p.prosrc s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'asn_relay_set_node_caps'"))[0].s
const sourceOf = async db => (await rows(db, "select p.prosrc s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'asn_relay_partner_op'"))[0].s
const NARROW = "if p_op <> 'info' and v_l is null then"
const WIDE = "if p_op <> 'info' and v_l is null and not (p_op = 'rename' and relay.cloud_takes_ops(p_node)) then"

test('靜態：不整支重寫別人也在改的函式；對外權限不變', () => {
  assert.equal(files.filter(f => f.startsWith('20261230150000_')).length, 1)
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

test('實跑：雲端夥伴、回報過會收操作、而且是改名才放行，少一樣、太久沒回報都照舊退回', { skip }, async () => {
  const db = await boot()
  const id = P(2), { kind: plain } = (await db.query(`select kind from relay.nodes where id = '${PC}'`)).rows[0]
  await db.exec(`
    insert into relay.partners(partner_id, tenant_id, node, current_name, current_session, engine) values ('${id}', '${T1}', '${PC2}', '小雲', '${S(2)}', 'claude');
    insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('${PC2}', '小雲', '0.5.0', 'online', now());
    insert into relay.roster(node, name, engine, seen_at) values ('${PC2}', '小雲', 'claude', now());`)
  const ask = async (kind, caps, op) => {
    await db.query(`update relay.nodes set kind = $1, launcher = null where id = '${PC2}'`, [kind])
    await db.exec('delete from relay.partner_ops')
    assert.deepEqual(await one(db, 'public.asn_relay_set_node_caps($1, $2::jsonb)', [PC2, JSON.stringify(caps)]), { ok: true })
    return (await one(db, 'public.asn_relay_partner_op($1, $2, $3, $4, $5, $6, null, null, $7)', [PC, U1, PC2, null, op, op === 'rename' ? '小雲二號' : null, id])).error ?? 'ok'
  }
  assert.equal(await ask('cloud', { partner_ops: 1 }, 'rename'), 'ok')
  assert.equal(await ask(plain, { partner_ops: 1 }, 'rename'), 'no_launcher', '不是雲端夥伴')
  assert.equal(await ask('cloud', { cloud_presence: 1 }, 'rename'), 'no_launcher', '沒回報會收操作')
  assert.equal(await ask('cloud', { partner_ops: 1 }, 'close'), 'no_launcher', '不是改名')
  assert.equal(await ask('cloud', { partner_ops: 1 }, 'rename'), 'ok')
  await db.exec(`delete from relay.partner_ops; update relay.nodes set caps_at = now() - interval '1 day' where id = '${PC2}'`)
  assert.equal((await one(db, 'public.asn_relay_partner_op($1, $2, $3, $4, $5, $6, null, null, $7)', [PC, U1, PC2, null, 'rename', '小雲二號', id])).error, 'no_launcher', '太久沒回報')
})
