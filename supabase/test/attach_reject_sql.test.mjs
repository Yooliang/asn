import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222410000_attach_reject.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()

test('#5957 靜態：新增一支只給 service_role 的作廢函式，不動既有函式；回復檔整支拿掉', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.ok(files.includes(F))
  assert.equal(files.filter(f => f < F && /asn_relay_attach_reject/.test(readMigration(f))).length, 0)
  assert.deepEqual([...mig.matchAll(/create or replace function\s+([\w.]+)\s*\(/g)].map(m => m[1]), ['public.asn_relay_attach_reject'])
  assert.match(mig, /security definer\s+set search_path to ''/)
  assert.match(mig, /revoke all on function public\.asn_relay_attach_reject\(text, uuid\) from public, anon, authenticated;/)
  assert.match(mig, /grant execute on function public\.asn_relay_attach_reject\(text, uuid\) to service_role;/)
  assert.match(mig, /where id = p_id and owner_node = p_node and status = 'pending';/)
  assert.match(down, /drop function if exists public\.asn_relay_attach_reject\(text, uuid\);/)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const N1 = 'wrk9b2', N2 = 'phn7a1'

async function world(apply = true) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
  if (apply) await db.exec(mig)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '主持人');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${N1}', '家用機', 'k1', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${N2}', '手機', 'k2', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const init = (node = N1, thumb = null) => rpc('asn_relay_attach_init', { p_node: node, p_kind: 'image', p_mime: 'image/webp', p_name: 'a.webp', p_bytes: 100, p_width: null, p_height: null, p_thumb: thumb, p_sha256: null, p_quota_bytes: 1000, p_quota_count: 2 })
  const reject = (id, node = N1) => rpc('asn_relay_attach_reject', { p_node: node, p_id: id })
  const commit = (id, node = N1) => rpc('asn_relay_attach_commit', { p_node: node, p_id: id, p_bytes: 100, p_mime: 'image/webp' })
  const statusOf = async id => (await db.query('select status from relay.attachments where id = $1', [id])).rows[0].status
  const thumbOf = async id => (await db.query('select thumb from relay.attachments where id = $1', [id])).rows[0].thumb
  return { db, rpc, init, reject, commit, statusOf, thumbOf }
}

const scenarios = {
  async '被退回的那一筆作廢後不再佔額度，下一張照樣能申請'(w) {
    const a = await w.init(N1, 'data:image/webp;base64,UklGRg=='), b = await w.init()
    assert.equal(await w.thumbOf(a.id), 'data:image/webp;base64,UklGRg==')
    assert.equal((await w.init()).error, 'quota_exceeded')
    assert.deepEqual(await w.reject(a.id), { ok: true })
    assert.equal(await w.statusOf(a.id), 'expired')
    assert.equal(await w.thumbOf(a.id), null)
    assert.ok((await w.init()).id)
    assert.equal(await w.statusOf(b.id), 'pending')
  },
  async '只有上傳那台、只有還在 pending 的才作廢'(w) {
    const a = await w.init(), b = await w.init()
    assert.deepEqual(await w.reject(a.id, N2), { error: 'not_found' })
    assert.equal(await w.statusOf(a.id), 'pending')
    assert.deepEqual(await w.commit(b.id), { ok: true, path: (await w.db.query('select storage_path p from relay.attachments where id = $1', [b.id])).rows[0].p })
    assert.deepEqual(await w.reject(b.id), { error: 'not_found' })
    assert.equal(await w.statusOf(b.id), 'ready')
  },
  async '作廢的那一筆交給清理（attach_sweep）收掉'(w) {
    const a = await w.init()
    await w.reject(a.id)
    const swept = await w.rpc('asn_relay_attach_sweep', { p_limit: 10 })
    assert.deepEqual(swept.map(r => r.id), [a.id])
  },
}

for (const [name, run] of Object.entries(scenarios)) {
  test(`#5957 ${name}`, { skip }, async () => run(await world()))
}

test('#5957 還原驗證：沒有這份 migration 時，找不到作廢函式，退回的那一筆照舊佔額度', { skip }, async () => {
  const w = await world(false)
  const a = await w.init(); await w.init()
  assert.equal(await w.statusOf(a.id), 'pending')
  assert.equal((await w.init()).error, 'quota_exceeded')
  await assert.rejects(w.reject('00000000-0000-0000-0000-000000000000'), /asn_relay_attach_reject/)
})

test('#5957 回復檔：跑完回復檔後函式不在，其他附件函式照舊', { skip }, async () => {
  const w = await world()
  await w.db.exec(down)
  await assert.rejects(w.reject('00000000-0000-0000-0000-000000000000'), /asn_relay_attach_reject/)
  const a = await w.init()
  assert.deepEqual(Object.keys(await w.commit(a.id)).sort(), ['ok', 'path'])
})
