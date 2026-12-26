import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { handleAttachAction } from '../functions/_shared/attachments.ts'

closeAtEnd()
const F = '20261226770000_attach_mb_limits.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const before = files.filter(f => f < F)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const MB = 1024 * 1024
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const N1 = 'wrk9b2', N1B = 'phn7a1', N2 = 'oth3c4'

function fnText(sql, name) {
  const i = sql.indexOf(`create or replace function ${name}(`)
  assert.ok(i >= 0, name)
  return sql.slice(i, sql.indexOf('$function$;', i) + '$function$;'.length)
}
const lastDefinition = (name, list) => list.filter(f => readMigration(f).includes(`create or replace function ${name}(`)).pop()

test('#6718 靜態：只動上限表、兩支讀上限的函式、申請上傳與改值；授權只給 service_role；回復檔逐字還原上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.deepEqual([...mig.matchAll(/create or replace function ([\w.]+)\(/g)].map(m => m[1]),
    ['relay.attach_mb_total', 'relay.attach_mb_ai', 'public.asn_relay_attach_init', 'public.asn_relay_limit_set'])
  assert.doesNotMatch(mig, /create table/)
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)/)
  for (const f of ['relay.attach_mb_total(uuid)', 'relay.attach_mb_ai(uuid)']) {
    assert.ok(mig.includes(`revoke all on function ${f} from public, anon, authenticated;`), f)
    assert.ok(mig.includes(`grant execute on function ${f} to service_role;`), f)
  }
  assert.equal(fnText(down, 'public.asn_relay_limit_set'), fnText(readMigration(lastDefinition('public.asn_relay_limit_set', before)), 'public.asn_relay_limit_set'))
  assert.equal(fnText(down, 'public.asn_relay_attach_init'), fnText(readMigration(lastDefinition('public.asn_relay_attach_init', before)), 'public.asn_relay_attach_init'))
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--/)
  }
})

test('#6718 靜態：後台函式的程式裡沒有第二份容量數字', () => {
  const dir = new URL('../functions/', import.meta.url)
  const code = fs.readdirSync(dir, { recursive: true }).map(String).filter(f => f.endsWith('.ts') && !f.endsWith('_test.ts'))
  assert.ok(code.some(f => f.endsWith('attachments.ts')))
  const hits = code.filter(f => /\b(500|300) \* (1024 \* 1024|1048576|MB)\b|\b(524288000|314572800|524_288_000|314_572_800)\b/.test(fs.readFileSync(new URL(f.replaceAll('\\', '/'), dir), 'utf8')))
  assert.deepEqual(hits, [])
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
      ('${N1B}', '手機', 'k2', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${N2}', '別人的', 'k3', 'bell-o1', 'member', '${T2}', '${U2}', 'active', '別台');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const set = (key, value, user = null) => rpc('asn_relay_limit_set', { p_key: key, p_value: value, p_user: user })
  const fill = async (node, bytes, kind = 'owner') => {
    let left = bytes
    while (left > 0) {
      const n = Math.min(left, 25 * MB)
      await db.query(`insert into relay.attachments (tenant_id, owner_node, kind, mime, name, bytes, storage_path, status, sender_kind, created_at)
        select tenant_id, id, 'file', 'application/pdf', 'a.pdf', $2, 'p', 'ready', $3, now() - interval '1 hour' from relay.nodes where id = $1`, [node, n, kind])
      left -= n
    }
  }
  const clear = () => db.exec('delete from relay.attachments')
  return { db, rpc, set, fill, clear }
}

const OLD_EDGE = { p_quota_bytes: 500 * MB, p_quota_count: 50000, p_ai_quota_bytes: 300 * MB, p_ai_quota_count: 50000 }
const NEW_EDGE = { p_quota_count: 50000, p_ai_quota_count: 50000 }
const ask = (edge, node, bytes, user) => ({
  p_node: node, p_kind: 'file', p_mime: 'application/pdf', p_name: 'a.pdf', p_bytes: bytes, p_width: null, p_height: null, p_thumb: null, p_sha256: null,
  ...edge, ...(user ? { p_signed_user: user } : {}),
})

async function edgeInit(w, node, bytes, user = null) {
  const storage = {
    signUpload: async p => `https://s.example/${p}`, info: async () => null, signDownload: async () => null, remove: async () => true, read: async () => null,
  }
  const deps = { storage, rpc: async (fn, args) => ({ data: await w.rpc(fn, args), error: null }) }
  return handleAttachAction(deps, { id: node }, 'attach_init', { kind: 'file', mime: 'application/pdf', name: 'a.pdf', bytes }, user)
}

const verdict = r => (r.error ? { error: r.error, scope: r.scope, used_bytes: r.used_bytes, used_count: r.used_count } : { ok: true, days: Math.round((Date.parse(r.expires_at) - Date.now()) / 86400_000) })

async function boundaryRun(w, edge) {
  const out = []
  const step = async (node, bytes, user) => out.push(verdict(await w.rpc('asn_relay_attach_init', ask(edge, node, bytes, user))))
  await w.fill(N1, 499 * MB)
  await step(N1, MB, U1)
  await step(N1, 1, U1)
  await step(N1, 1, null)
  await step(N1B, 1, null)
  await w.clear()
  await w.fill(N1, 299 * MB, 'agent')
  await step(N1, MB, null)
  await step(N1, 1, null)
  await step(N1, 1, U1)
  await step(N1, 1, U2)
  await step('nobody', 1, U1)
  await w.clear()
  return out
}

test('#6718 沒有覆寫的帳號：500 MB、300 MB 的邊界與回應跟套用前完全一樣，新舊兩版後台函式都一樣', { skip }, async () => {
  const old = await boundaryRun(await world(false), OLD_EDGE)
  assert.deepEqual(old.map(r => r.scope ?? r.error ?? 'ok'), ['ok', 'device', 'device', 'ok', 'ok', 'agent', 'ok', 'agent', 'forbidden'])
  const w = await world()
  assert.deepEqual(await boundaryRun(w, OLD_EDGE), old)
  assert.deepEqual(await boundaryRun(w, NEW_EDGE), old)
})

test('#6718 替單一帳號調高調低都立刻生效，該帳號每台設備都算，別的帳號不變；拿掉覆寫就回到預設', { skip }, async () => {
  const w = await world()
  const tryOne = async (node, user) => { const r = await edgeInit(w, node, 1, user); return r.status === 200 ? 'ok' : r.body.scope }
  for (const n of [N1, N1B]) await w.fill(n, 500 * MB)
  await w.fill(N2, 500 * MB)
  assert.deepEqual([await tryOne(N1, U1), await tryOne(N1B, U1), await tryOne(N2, U2)], ['device', 'device', 'device'])
  assert.deepEqual(await w.set('attach_mb_total', 10240, U1), { ok: true })
  assert.deepEqual([await tryOne(N1, U1), await tryOne(N1B, U1), await tryOne(N2, U2)], ['ok', 'ok', 'device'])
  assert.deepEqual(await w.set('attach_mb_total', 100, U1), { ok: true })
  assert.deepEqual([await tryOne(N1, U1), await tryOne(N2, U2)], ['device', 'device'])
  await w.clear()
  await w.fill(N1, 200 * MB)
  assert.equal(await tryOne(N1, U1), 'device')
  assert.deepEqual(await w.set('attach_mb_total', null, U1), { ok: true })
  assert.equal(await tryOne(N1, U1), 'ok')
})

test('#6718 AI 那一桶也能替單一帳號調高調低，本人的上傳不受影響', { skip }, async () => {
  const w = await world()
  const scope = async (node, user = null) => { const r = await edgeInit(w, node, 1, user); return r.status === 200 ? 'ok' : r.body.scope }
  await w.fill(N1, 300 * MB, 'agent')
  assert.equal(await scope(N1), 'agent')
  await w.set('attach_mb_ai', 400, U1)
  assert.equal(await scope(N1), 'ok')
  await w.set('attach_mb_ai', 10, U1)
  assert.deepEqual([await scope(N1), await scope(N1, U1)], ['agent', 'ok'])
  await w.fill(N2, 11 * MB, 'agent')
  assert.equal(await scope(N2), 'ok')
})

test('#6718 改全站預設對沒有覆寫的帳號生效；設定列被清空時退回 500 與 300，不會變成不限', { skip }, async () => {
  const w = await world()
  await w.set('attach_mb_total', 50)
  await w.set('attach_mb_total', 80, U2)
  await w.fill(N1, 60 * MB)
  await w.fill(N2, 60 * MB)
  assert.equal((await edgeInit(w, N1, 1, U1)).status, 413)
  assert.equal((await edgeInit(w, N2, 1, U2)).status, 200)
  await w.db.exec('delete from relay.site_limits; delete from relay.account_limits')
  const row = (await w.db.query(`select relay.attach_mb_total($1) t, relay.attach_mb_ai($1) a, relay.attach_mb_total(null) n`, [U1])).rows[0]
  assert.deepEqual(row, { t: 500, a: 300, n: 500 })
})

test('#6718 超額的回應帶該帳號實際的上限', { skip }, async () => {
  const w = await world()
  await w.fill(N1, 20 * MB, 'agent')
  await w.set('attach_mb_total', 20, U1)
  const dev = await edgeInit(w, N1, 1, U1)
  assert.deepEqual([dev.status, dev.body], [413, { error: 'quota_exceeded', scope: 'device', used_bytes: 20 * MB, used_count: 1, quota_bytes: 20 * MB, quota_count: 50000 }])
  await w.set('attach_mb_total', 10240, U1)
  await w.set('attach_mb_ai', 15, U1)
  const ai = await edgeInit(w, N1, 1)
  assert.deepEqual([ai.status, ai.body], [413, { error: 'quota_exceeded', scope: 'agent', used_bytes: 20 * MB, used_count: 1, quota_bytes: 10240 * MB, quota_count: 50000, ai_quota_bytes: 15 * MB }])
})

test('#6718 部署順序：資料庫先套、後台函式還是舊版時，舊版帶來的容量數字不會蓋過帳號的設定', { skip }, async () => {
  const w = await world()
  await w.set('attach_mb_total', 600, U1)
  await w.fill(N1, 550 * MB)
  assert.ok((await w.rpc('asn_relay_attach_init', ask(OLD_EDGE, N1, 1, U1))).id)
  await w.set('attach_mb_total', 100, U1)
  assert.equal((await w.rpc('asn_relay_attach_init', ask(OLD_EDGE, N1, 1, U1))).scope, 'device')
  assert.ok((await w.rpc('irori_relay_attach_init', ask({ p_quota_bytes: 500 * MB, p_quota_count: 50000 }, N2, 1))).id)
})

test('#6718 部署順序顛倒：舊資料庫不認得新版後台函式的呼叫，直接失敗，不會變成不限容量', { skip }, async () => {
  const w = await world(false)
  await assert.rejects(() => w.rpc('asn_relay_attach_init', ask(NEW_EDGE, N1, 1, U1)), /does not exist/)
})

test('#6718 沒帶張數上限就擋下，不當成不限', { skip }, async () => {
  const w = await world()
  assert.deepEqual(await w.rpc('asn_relay_attach_init', ask({}, N1, 1, U1)), { error: 'bad_request' })
})

test('#6718 改值照各個鍵自己的範圍：容量 1 到 102400 MB，設備數仍是 1 到 1000；資料表自己也擋', { skip }, async () => {
  const w = await world()
  for (const k of ['attach_mb_total', 'attach_mb_ai']) {
    for (const v of [1, 10240, 102400]) assert.deepEqual(await w.set(k, v, U1), { ok: true }, `${k} ${v}`)
    for (const v of [0, -1, 102401]) assert.deepEqual(await w.set(k, v, U1), { error: 'bad_request' }, `${k} ${v}`)
    assert.deepEqual(await w.set(k, null), { error: 'bad_request' })
  }
  for (const k of ['node_cap_total', 'node_cap_cloud']) {
    assert.deepEqual(await w.set(k, 1000, U1), { ok: true })
    assert.deepEqual(await w.set(k, 1001, U1), { error: 'bad_request' })
  }
  for (const k of ['沒有這個鍵', '', null]) assert.deepEqual(await w.set(k, 5, U1), { error: 'bad_request' })
  for (const [k, v] of [['attach_mb_total', 102401], ['attach_mb_ai', 0], ['node_cap_total', 1001], ['別的鍵', 5]]) {
    await assert.rejects(() => w.db.query('insert into relay.site_limits (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value', [k, v]), /site_limits_value_check/)
    await assert.rejects(() => w.db.query('insert into relay.account_limits (user_id, key, value) values ($1, $2, $3)', [U2, k, v]), /account_limits_value_check/)
  }
})

test('#6718 已經存在的設備上限設定不動；重跑一次不會蓋掉改過的值；申請上傳只有一個版本、前端角色不能呼叫', { skip }, async () => {
  const w = await world(false)
  await w.set('node_cap_total', 77)
  await w.set('node_cap_cloud', 9, U2)
  await w.db.exec(mig)
  await w.set('attach_mb_total', 700)
  await w.db.exec(mig)
  assert.deepEqual((await w.db.query('select key, value from relay.site_limits order by key')).rows, [
    { key: 'attach_mb_ai', value: 300 }, { key: 'attach_mb_total', value: 700 }, { key: 'node_cap_cloud', value: 30 }, { key: 'node_cap_total', value: 77 }])
  assert.deepEqual((await w.db.query('select user_id, key, value from relay.account_limits')).rows, [{ user_id: U2, key: 'node_cap_cloud', value: 9 }])
  const rows = (await w.db.query(`select p.oid::regprocedure::text f, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, has_function_privilege('service_role', p.oid, 'execute') s
    from pg_proc p where p.proname in ('asn_relay_attach_init', 'attach_mb_total', 'attach_mb_ai', 'asn_relay_limit_set')`)).rows
  assert.equal(rows.length, 4)
  for (const r of rows) assert.deepEqual([r.a, r.u, r.s], [false, false, true], r.f)
})

test('#6718 回復檔：退回上一版後舊版後台函式照常，容量設定清掉，設備上限的設定與範圍還在；可以再套回來', { skip }, async () => {
  const w = await world()
  await w.set('node_cap_total', 77, U1)
  await w.set('attach_mb_total', 5000, U1)
  await w.db.exec(down)
  assert.deepEqual((await w.db.query('select key, value from relay.account_limits')).rows, [{ key: 'node_cap_total', value: 77 }])
  assert.deepEqual((await w.db.query('select key from relay.site_limits order by key')).rows.map(r => r.key), ['node_cap_cloud', 'node_cap_total'])
  assert.deepEqual(await w.set('attach_mb_total', 5, U1), { error: 'bad_request' })
  await assert.rejects(() => w.db.query(`insert into relay.site_limits values ('attach_mb_total', 5)`), /site_limits_key_check/)
  assert.deepEqual((await boundaryRun(w, OLD_EDGE)).map(r => r.scope ?? r.error ?? 'ok'), ['ok', 'device', 'device', 'ok', 'ok', 'agent', 'ok', 'agent', 'forbidden'])
  await w.db.exec(mig)
  assert.equal((await edgeInit(w, N1, 1, U1)).status, 200)
})
