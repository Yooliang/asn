import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { handleAttachAction } from '../functions/_shared/attachments.ts'

closeAtEnd()
const F = '20261226771000_attach_keep_days.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const before = files.filter(f => f < F)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const N1 = 'wrk9b2', N2 = 'oth3c4'

function fnText(sql, name) {
  const i = sql.indexOf(`create or replace function ${name}(`)
  assert.ok(i >= 0, name)
  return sql.slice(i, sql.indexOf('$function$;', i) + '$function$;'.length)
}
const previous = name => fnText(readMigration(before.filter(f => readMigration(f).includes(`create or replace function ${name}(`)).pop()), name)

test('#6719 靜態：只多一支讀天數的函式；申請上傳跟上一版只差寫入到期時間；回復檔逐字還原上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.deepEqual([...mig.matchAll(/create or replace function ([\w.]+)\(/g)].map(m => m[1]), ['relay.attach_keep_days', 'public.asn_relay_attach_init', 'public.asn_relay_limit_set'])
  const without = fnText(mig, 'public.asn_relay_attach_init').replace('sender_kind, expires_at)', 'sender_kind)')
    .replace('v_kind,\n      now() + make_interval(days => relay.attach_keep_days(v_owner)))', 'v_kind)')
  assert.equal(without, previous('public.asn_relay_attach_init'))
  for (const name of ['public.asn_relay_attach_init', 'public.asn_relay_limit_set']) assert.equal(fnText(down, name), previous(name), name)
  assert.ok(mig.includes('revoke all on function relay.attach_keep_days(uuid) from public, anon, authenticated;'))
  assert.ok(mig.includes('grant execute on function relay.attach_keep_days(uuid) to service_role;'))
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)|update relay\.attachments|create table/)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--/)
  }
})

async function world(apply = true) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of before) await db.exec(runnable(readMigration(f)))
  if (apply) await db.exec(mig)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '甲'), ('${T2}', '${U2}', '乙');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${N1}', '家用機', 'k1', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${N2}', '別人的', 'k3', 'bell-o1', 'member', '${T2}', '${U2}', 'active', '別台');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const set = (value, user = null, key = 'attach_keep_days') => rpc('asn_relay_limit_set', { p_key: key, p_value: value, p_user: user })
  const removed = []
  const storage = { signUpload: async p => `https://s.example/${p}`, info: async () => null, signDownload: async p => `https://s.example/${p}`, remove: async ps => { removed.push(...ps); return true }, read: async () => null }
  const deps = { storage, rpc: async (fn, args) => ({ data: await rpc(fn, args), error: null }) }
  const upload = async (node = N1, user = null) => {
    const r = await handleAttachAction(deps, { id: node }, 'attach_init', { kind: 'file', mime: 'application/pdf', name: 'a.pdf', bytes: 5 }, user)
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.body
  }
  const days = async id => (await db.query(`select extract(epoch from expires_at - created_at)::float8 / 86400 d from relay.attachments where id = $1`, [id])).rows[0].d
  const expiry = async id => (await db.query('select expires_at from relay.attachments where id = $1', [id])).rows[0].expires_at.toISOString()
  return { db, rpc, set, deps, upload, days, expiry, removed }
}

test('#6719 沒有覆寫的帳號仍是剛好 30 天，跟套用前一樣；本人與 AI 傳的都一樣', { skip }, async () => {
  const old = await world(false)
  assert.equal(await old.days((await old.upload()).id), 30)
  const w = await world()
  for (const user of [null, U1]) assert.equal(await w.days((await w.upload(N1, user)).id), 30)
  assert.equal(await w.days((await w.upload(N2)).id), 30)
})

test('#6719 設成別的天數：新上傳的照新天數、回給用戶端的到期時間就是存下的那一個；舊檔不變；別的帳號不變', { skip }, async () => {
  const w = await world()
  const first = await w.upload()
  const firstAt = await w.expiry(first.id)
  assert.deepEqual(await w.set(90, U1), { ok: true })
  const longer = await w.upload(), other = await w.upload(N2)
  assert.equal(await w.days(longer.id), 90)
  assert.equal(new Date(longer.expires_at).toISOString(), await w.expiry(longer.id))
  assert.equal(await w.days(other.id), 30)
  assert.deepEqual(await w.set(7, U1), { ok: true })
  const shorter = await w.upload()
  assert.equal(await w.days(shorter.id), 7)
  assert.deepEqual(await w.set(null, U1), { ok: true })
  assert.equal(await w.days((await w.upload()).id), 30)
  assert.equal(await w.expiry(first.id), firstAt)
  assert.deepEqual([await w.days(first.id), await w.days(longer.id), await w.days(shorter.id)], [30, 90, 7])
})

test('#6719 全站預設可改，帳號覆寫優先；設定列被清空時退回 30 天', { skip }, async () => {
  const w = await world()
  await w.set(14)
  await w.set(60, U2)
  assert.deepEqual([await w.days((await w.upload()).id), await w.days((await w.upload(N2)).id)], [14, 60])
  await w.db.exec('delete from relay.site_limits; delete from relay.account_limits')
  assert.deepEqual([await w.days((await w.upload()).id), await w.days((await w.upload(N2)).id)], [30, 30])
})

test('#6719 既有的到期清理與下載照每個檔自己的到期時間走：短的先清、長的還能下載', { skip }, async () => {
  const w = await world()
  await w.set(7, U1)
  await w.set(90, U2)
  const short = await w.upload(), long = await w.upload(N2)
  await w.db.exec(`update relay.attachments set status = 'ready', created_at = created_at - interval '40 days', expires_at = expires_at - interval '40 days'`)
  const get = async (node, id) => (await handleAttachAction(w.deps, { id: node }, 'attach_url', { id })).status
  assert.deepEqual([await get(N1, short.id), await get(N2, long.id)], [410, 200])
  assert.equal((await w.rpc('asn_relay_attach_sweep', { p_limit: 50 })).map(r => r.id).join(), short.id)
  assert.equal(await get(N2, long.id), 200)
})

test('#6719 部署順序：資料庫先套、後台函式還是舊版時，用舊版的整組參數上傳也照帳號的天數', { skip }, async () => {
  const w = await world()
  await w.set(45, U1)
  const args = { p_node: N1, p_kind: 'file', p_mime: 'application/pdf', p_name: 'a.pdf', p_bytes: 5, p_width: null, p_height: null, p_thumb: null, p_sha256: null,
    p_quota_bytes: 524288000, p_quota_count: 50000, p_signed_user: U1, p_ai_quota_bytes: 314572800, p_ai_quota_count: 50000 }
  const r = await w.rpc('asn_relay_attach_init', args)
  assert.deepEqual(Object.keys(r).sort(), ['expires_at', 'id', 'path'])
  assert.equal(await w.days(r.id), 45)
})

test('#6719 天數範圍 1 到 3650；其他鍵的範圍不變；資料表自己也擋', { skip }, async () => {
  const w = await world()
  for (const v of [1, 3650]) assert.deepEqual(await w.set(v, U1), { ok: true })
  for (const v of [0, -5, 3651]) assert.deepEqual(await w.set(v, U1), { error: 'bad_request' }, String(v))
  assert.deepEqual(await w.set(null), { error: 'bad_request' })
  for (const [k, max] of [['node_cap_total', 1000], ['node_cap_cloud', 1000], ['attach_mb_total', 102400], ['attach_mb_ai', 102400]]) {
    assert.deepEqual(await w.set(max, U1, k), { ok: true }, k)
    assert.deepEqual(await w.set(max + 1, U1, k), { error: 'bad_request' }, k)
  }
  await assert.rejects(() => w.db.query(`insert into relay.account_limits values ($1, 'attach_keep_days', 3651)`, [U2]), /account_limits_value_check/)
  await assert.rejects(() => w.db.query(`update relay.site_limits set value = 0 where key = 'attach_keep_days'`), /site_limits_value_check/)
})

test('#6719 重跑不蓋掉改過的值；前端角色不能呼叫；回復後回到 30 天、容量設定還在，可以再套回來', { skip }, async () => {
  const w = await world()
  await w.set(20)
  await w.set(800, U1, 'attach_mb_total')
  await w.db.exec(mig)
  assert.equal(await w.days((await w.upload()).id), 20)
  const rows = (await w.db.query(`select has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, has_function_privilege('service_role', p.oid, 'execute') s
    from pg_proc p where p.proname in ('asn_relay_attach_init', 'attach_keep_days', 'asn_relay_limit_set')`)).rows
  assert.deepEqual(rows, [1, 2, 3].map(() => ({ a: false, u: false, s: true })))
  await w.set(9, U1)
  await w.db.exec(down)
  assert.equal(await w.days((await w.upload()).id), 30)
  assert.deepEqual((await w.db.query('select key, value from relay.account_limits')).rows, [{ key: 'attach_mb_total', value: 800 }])
  assert.deepEqual(await w.set(9, U1), { error: 'bad_request' })
  assert.deepEqual(await w.set(900, U1, 'attach_mb_total'), { ok: true })
  await w.db.exec(mig)
  assert.equal(await w.days((await w.upload()).id), 30)
})
