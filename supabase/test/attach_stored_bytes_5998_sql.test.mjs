import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261223620000_attach_commit_stored_bytes.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const SHA = 'a'.repeat(64)

test('#5998 靜態：確認上傳改成多一個有預設值的存檔大小參數，先拿掉舊的四參數版本；只給 service_role；回復檔換回四參數', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.deepEqual([...mig.matchAll(/create or replace function\s+([\w.]+)\s*\(/g)].map(m => m[1]), ['public.asn_relay_attach_commit'])
  assert.match(mig, /drop function if exists public\.asn_relay_attach_commit\(text, uuid, integer, text\);/)
  assert.match(mig, /p_stored_bytes integer default null\)/)
  assert.match(mig, /security definer\s+set search_path to ''/)
  assert.match(mig, /revoke all on function public\.asn_relay_attach_commit\(text, uuid, integer, text, integer\) from public, anon, authenticated;/)
  assert.match(mig, /grant execute on function public\.asn_relay_attach_commit\(text, uuid, integer, text, integer\) to service_role;/)
  assert.match(down, /drop function if exists public\.asn_relay_attach_commit\(text, uuid, integer, text, integer\);/)
  assert.match(down, /grant execute on function public\.asn_relay_attach_commit\(text, uuid, integer, text\) to service_role;/)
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
  const init = (o = {}) => rpc('asn_relay_attach_init', { p_node: N1, p_kind: 'image', p_mime: 'image/webp', p_name: 'a.webp', p_bytes: 100, p_width: null, p_height: null, p_thumb: null, p_sha256: SHA, p_quota_bytes: 180, p_quota_count: 10, ...o })
  const commit = (id, o = {}) => rpc('asn_relay_attach_commit', { p_node: N1, p_id: id, p_bytes: 100, p_mime: 'image/webp', ...o })
  const row = async id => (await db.query('select status, bytes, sha256 from relay.attachments where id = $1', [id])).rows[0]
  return { db, rpc, init, commit, row }
}

const scenarios = {
  async '清掉拍攝資訊後的照片：用原檔大小比對申報，記下存檔大小、雜湊作廢，空出來的額度下一張用得到'(w) {
    const a = await w.init()
    assert.deepEqual(Object.keys(await w.commit(a.id, { p_stored_bytes: 50 })).sort(), ['ok', 'path'])
    assert.deepEqual(await w.row(a.id), { status: 'ready', bytes: 50, sha256: null })
    assert.ok((await w.init()).id)
  },
  async '沒有清東西：照舊四個參數就能確認，大小與雜湊不動；只查路徑也照舊'(w) {
    const a = await w.init()
    assert.equal((await w.commit(a.id, { p_bytes: null, p_mime: null })).status, 'pending')
    assert.equal((await w.commit(a.id)).ok, true)
    assert.deepEqual(await w.row(a.id), { status: 'ready', bytes: 100, sha256: SHA })
    assert.equal((await w.init()).error, 'quota_exceeded')
    const b = await w.init({ p_quota_bytes: 1000 })
    assert.equal((await w.commit(b.id, { p_stored_bytes: 100 })).ok, true)
    assert.deepEqual(await w.row(b.id), { status: 'ready', bytes: 100, sha256: SHA })
  },
  async '原檔大小跟申報不符：照舊作廢，不看存檔大小'(w) {
    const a = await w.init()
    assert.equal((await w.commit(a.id, { p_bytes: 99, p_stored_bytes: 50 })).error, 'size_mismatch')
    assert.deepEqual(await w.row(a.id), { status: 'expired', bytes: 100, sha256: SHA })
  },
  async '存檔大小只能變小、至少 1、只限照片；不合就不放行、留在 pending'(w) {
    const a = await w.init()
    for (const n of [0, 101]) assert.deepEqual(await w.commit(a.id, { p_stored_bytes: n }), { error: 'bad_request' })
    assert.equal((await w.row(a.id)).status, 'pending')
    const f = await w.init({ p_kind: 'file', p_mime: 'application/pdf', p_name: 'a.pdf', p_quota_bytes: 1000 })
    assert.deepEqual(await w.commit(f.id, { p_mime: 'application/pdf', p_stored_bytes: 50 }), { error: 'bad_request' })
    assert.equal((await w.row(f.id)).status, 'pending')
  },
  async '只有上傳那台能確認；舊名包裝照常'(w) {
    const a = await w.init()
    assert.deepEqual(await w.commit(a.id, { p_node: N2, p_stored_bytes: 50 }), { error: 'not_found' })
    assert.equal((await w.rpc('irori_relay_attach_commit', { p_node: N1, p_id: a.id, p_bytes: 100, p_mime: 'image/webp' })).ok, true)
    assert.equal((await w.row(a.id)).status, 'ready')
  },
}

for (const [name, run] of Object.entries(scenarios)) {
  test(`#5998 ${name}`, { skip }, async () => run(await world()))
}

test('#5998 還原驗證：沒有這份 migration 時，確認上傳不認得存檔大小，清掉後的照片只能退回', { skip }, async () => {
  const w = await world(false)
  const a = await w.init()
  await assert.rejects(w.commit(a.id, { p_stored_bytes: 50 }), /asn_relay_attach_commit/)
  assert.deepEqual(await w.row(a.id), { status: 'pending', bytes: 100, sha256: SHA })
})

test('#5998 回復檔：跑完回復檔後只剩四參數版本，確認上傳照舊', { skip }, async () => {
  const w = await world()
  await w.db.exec(down)
  const a = await w.init()
  await assert.rejects(w.commit(a.id, { p_stored_bytes: 50 }), /asn_relay_attach_commit/)
  assert.deepEqual(Object.keys(await w.commit(a.id)).sort(), ['ok', 'path'])
  assert.deepEqual(await w.row(a.id), { status: 'ready', bytes: 100, sha256: SHA })
})
