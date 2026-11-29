// 帳號回報帶剩餘額度（#228，20261024200000_acct_report_quota.sql）：
// 1. 靜態：編號比 20261024190000 大、只動 asn_relay_acct_report 與新工具函式、只授權 service_role、沒有權杖類字樣。
// 2. 實跑（有安裝 @electric-sql/pglite 時；pglite 測試不要加 --test-force-exit）：
//    重現——舊版把額度欄位丟掉；新版保留合格欄位、壞欄位單獨丟掉、codex 不收額度、舊式回報照舊。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = f => fs.readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const mig = read('20261024200000_acct_report_quota.sql')
const vendors = read('20261023160000_acct_report_vendors.sql')
const base = read('20261021040000_asn_account_switch.sql').replace(/irori_relay_/g, 'asn_relay_').split('-- 90 天清理')[0] + 'commit;'

test('靜態：編號排在最新 migration 之後，只動報告函式與額度工具，只授權 service_role', () => {
  const files = fs.readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.ok('20261024200000_acct_report_quota.sql' > '20261024190000_group_read_receipts.sql')
  // 原本守的是「額度那段邏輯不會被後來重新定義 asn_relay_acct_report 的 migration 蓋掉」（原寫法是：不准有更新的、檔名含 acct_report 的 migration）。
  // #2510 要正當地再改一次這支函式，所以守門改成直接檢查結果：之後每個重新定義它的 migration 都要保留額度呼叫、名單層級的 20 筆上限與授權。
  const redefs = files.filter(f => f > '20261024200000_acct_report_quota.sql' &&
    /create or replace function public\.asn_relay_acct_report\(/i.test(fs.readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8')))
  assert.ok(redefs.length >= 1, '至少有一個後來的定義（#2510 等）；沒有的話這條守門失去對象')
  for (const f of redefs) {
    const t = fs.readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    assert.match(t, /case when v_row->>'vendor' = 'claude' then public\.asn_relay_acct_quota\(v_row\)/, `${f} 不能丟掉額度呼叫`)
    assert.ok(t.includes('jsonb_array_length(p_accounts) > 20'), `${f} 名單 20 筆上限還在`)
    assert.match(t, /grant execute on function public\.asn_relay_acct_report\(text, jsonb\) to service_role;/, `${f} 授權還在`)
  }
  assert.deepEqual([...mig.matchAll(/create or replace function public\.(\w+)\(/g)].map(m => m[1]), ['asn_relay_acct_quota', 'asn_relay_acct_report'])
  assert.doesNotMatch(mig, /irori_relay_|grant execute[^;]*to (anon|authenticated|public)/)
  assert.doesNotMatch(mig, /token|credential|secret|password/i)
  assert.match(mig, /grant execute on function public\.asn_relay_acct_report\(text, jsonb\) to service_role;/)
  assert.match(mig, /grant execute on function public\.asn_relay_acct_quota\(jsonb\) to service_role;/)
  assert.match(mig, /^begin;$/m); assert.match(mig, /^commit;$/m)
})

test('靜態：額度只對 claude 那幾列呼叫，且報告函式其餘驗證與上一版相同', () => {
  assert.match(mig, /case when v_row->>'vendor' = 'claude' then public\.asn_relay_acct_quota\(v_row\)/)
  for (const must of ["v_row->>'vendor' not in ('claude', 'codex')", 'asn_relay_acct_email_ok(v_row->>\'email\')', "char_length(v_row->>'plan') > 30", 'jsonb_array_length(p_accounts) > 20']) {
    assert.ok(vendors.includes(must) && mig.includes(must), `缺少原本的檢查：${must}`)
  }
})

let PGlite = null
PGlite = await fastPGlite() // 沒裝回 null（略過實跑）；其他錯誤照丟，整支失敗、不會無聲略過
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const T = 'aaaaaaaa-0000-0000-0000-000000000001'
async function setup(withQuota) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.tenants(id uuid primary key);
    create table relay.nodes(id text primary key, tenant_id uuid, status text default 'active', role text default 'member', bell_topic text, unique (tenant_id, id));
    create table relay.asn_presence(node text, updated_at timestamptz default now());
    insert into relay.tenants values ('${T}');
    insert into relay.nodes(id, tenant_id, role, bell_topic) values ('H', '${T}', 'owner', 'bell-H'), ('W', '${T}', 'member', 'bell-W');
    insert into relay.asn_presence(node) values ('W');`)
  await db.exec(base)
  await db.exec(vendors)
  if (withQuota) await db.exec(mig)
  return db
}
const rep = async (db, rows) => (await db.query('select public.asn_relay_acct_report($1, $2::jsonb) r', ['W', JSON.stringify(rows)])).rows[0].r
const saved = async db => (await db.query(`select accounts from relay.asn_accounts where node = 'W'`)).rows[0]?.accounts
const AT = new Date(Date.now() - 5 * 60_000).toISOString().replace(/\.\d+Z$/, 'Z')
const C = { vendor: 'claude', email: 'a@x.test', plan: 'max', current: true }

test('實跑（pglite）：重現——舊版丟掉額度；新版保留合格欄位並轉成整數與 UTC 時間', { skip }, async () => {
  const q = { ...C, five_hour_pct: 61.6, weekly_pct: 80, reset_at: '2026-10-24T23:00:00+08:00', at: AT }
  const old = await setup(false)
  await rep(old, [q])
  assert.deepEqual(await saved(old), [C], '舊版不認得額度（重現）')
  const db = await setup(true)
  assert.deepEqual(await rep(db, [q]), { ok: true, count: 1 })
  assert.deepEqual(await saved(db), [{ ...C, five_hour_pct: 62, weekly_pct: 80, reset_at: '2026-10-24T15:00:00Z', at: AT }])
})

test('實跑（pglite）：壞欄位單獨丟掉、沒有 at 或沒有百分比就整組不收、codex 不收額度、權杖類欄位不入庫', { skip }, async () => {
  const db = await setup(true)
  for (const [bad, want] of [
    [{ five_hour_pct: 101, at: AT }, C], [{ five_hour_pct: -1, at: AT }, C], [{ five_hour_pct: '50', at: AT }, C],
    [{ five_hour_pct: 50 }, C], [{ five_hour_pct: 50, at: '壞掉' }, C], [{ weekly_pct: 50, at: '2099-01-01T00:00:00Z' }, C],
    [{ five_hour_pct: 30, weekly_pct: 500, reset_at: '壞掉', at: AT }, { ...C, five_hour_pct: 30, at: AT }],
  ]) {
    assert.deepEqual(await rep(db, [{ ...C, ...bad }]), { ok: true, count: 1 }, JSON.stringify(bad))
    assert.deepEqual(await saved(db), [want], JSON.stringify(bad))
  }
  const X = { vendor: 'codex', email: 'c@x.test', plan: 'plus', current: true }
  await rep(db, [{ ...X, five_hour_pct: 5, at: AT }, { ...C, five_hour_pct: 9, at: AT, accessToken: 'SECRET', refresh_token: 'SECRET' }])
  const rows = await saved(db)
  assert.deepEqual(rows[0], X)
  assert.deepEqual(rows[1], { ...C, five_hour_pct: 9, at: AT })
  assert.ok(!JSON.stringify(rows).includes('SECRET'))
})

test('實跑（pglite）：舊式回報（不帶額度）、壞 email、超過 20 筆行為不變', { skip }, async () => {
  const db = await setup(true)
  assert.deepEqual(await rep(db, [C]), { ok: true, count: 1 })
  assert.deepEqual(await saved(db), [C])
  for (const bad of [[{ ...C, email: 'bad' }], [{ ...C, vendor: 'gemini' }], Array.from({ length: 21 }, () => C)]) {
    assert.deepEqual(await rep(db, bad), { error: 'bad_request' })
  }
})

// 全部測試都登記完才掛收尾（檔案前面若有 top-level await，太早掛會在測試開跑前就執行）
closeAtEnd()
