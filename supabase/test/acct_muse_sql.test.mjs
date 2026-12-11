import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261211080000_acct_muse.sql'
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'))
const mig = read(F)
const down = rd(fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const quotaFail = read('20261209200000_acct_quota_fail.sql')
const dropBad = read('20261129400000_acct_report_drop_bad_entry.sql')
const latest = read('20261120120000_acct_quota_latest_per_window.sql')
const subState = read('20261122200000_acct_sub_state.sql')
const unnamed = read('20261124100000_unnamed_device_label.sql')
const lapsed = read('20261122210000_acct_sub_lapsed_notice.sql')
const usable = read('20261115100000_acct_usable_at.sql')
const share = read('20261110100000_acct_quota_share.sql')
const dropExp = read('20261113100000_acct_quota_drop_missing_expired.sql')
const simplify = read('20261113000000_acct_quota_rules_simplify.sql')
const wk = read('20261111200000_acct_quota_week_confirm.sql')
const gem = read('20261029130000_acct_roster_gemini.sql')
const flags = read('20261031100000_acct_login_flags.sql')
const reset = read('20261030100000_acct_reset_times.sql')
const roster = read('20261029100000_acct_roster.sql')
const lock = read('20261029110000_acct_roster_lock_lower.sql')
const base = read('20261021040000_asn_account_switch.sql').replace(/irori_relay_/g, 'asn_relay_').split('-- 90 天清理')[0] + 'commit;'
const priorMigs = ['20261023160000_acct_report_vendors.sql', '20261024130000_acct_switch_signed.sql', '20261024200000_acct_report_quota.sql', '20261026200000_acct_vendor_grok.sql'].map(read)

const FNS = {
  asn_relay_acct_windows_clean: 'asn_relay_acct_windows_clean(text, jsonb, text, timestamptz)',
  asn_relay_acct_roster_report: 'asn_relay_acct_roster_report(text, jsonb)',
  asn_relay_acct_roster: 'asn_relay_acct_roster(text, uuid)',
}
const bodyOf = (sql, full) => { const s = sql.toLowerCase().indexOf(`create or replace function ${full}(`); assert.ok(s >= 0, full); return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11) }
const body = (sql, name) => bodyOf(sql, `public.${name}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const withoutBodies = (sql, names) => names.reduce((t, n) => t.replace(body(sql, n), ''), sql)
const withMuseClean = s => s
  .replace("('claude', 'codex', 'gemini', 'grok', 'minimax')", "('claude', 'codex', 'gemini', 'grok', 'minimax', 'muse')")
  .replace("    continue when p_vendor = 'grok' and v_name <> 'weekly';\n", "$&    continue when p_vendor = 'muse' and v_name <> 'weekly';\n")
const withMuseReport = s => s
  .replace("array['claude', 'codex', 'grok', 'gemini', 'minimax']", "array['claude', 'codex', 'grok', 'gemini', 'minimax', 'muse']")
  .replaceAll("in ('gemini', 'minimax')", "in ('gemini', 'minimax', 'muse')")
const withMuseRoster = s => s.replace("u.vendor in ('gemini', 'minimax')", "u.vendor in ('gemini', 'minimax', 'muse')")

test('靜態：編號在最新之後；三支函式只改該改的地方；只授權 service_role；回復檔換回原版', () => {
  const files = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.equal(files.filter(f => f.startsWith('20261211080000_')).length, 1, '版本號沒撞')
  assert.ok(files.indexOf(F) > files.indexOf('20261209300000_app_crash_notice.sql'), '編號比現有最新的大')
  assert.equal(code(mig), mig, '新 migration 沒有註釋行')
  assert.equal(code(down), down, '新回滾檔沒有註釋行')
  assert.equal((mig.match(/create or replace function/gi) ?? []).length, 3)
  assert.doesNotMatch(mig, /create or replace function public\.asn_relay_acct_(row_reason|row_ident|quota|iso|report|legacy_windows)/i, '其他函式沒動')
  assert.doesNotMatch(mig, /drop function|create table|drop table|create policy|truncate/i)
  assert.equal((mig.match(/alter table/gi) ?? []).length, 2, '改表只有廠牌限制的兩句')
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)/)
  assert.doesNotMatch(mig, /token|credential|secret|password/i)
  for (const f of [mig, down]) {
    for (const sig of Object.values(FNS)) {
      assert.ok(f.includes(`revoke all on function public.${sig} from public, anon, authenticated;`), sig)
      assert.ok(f.includes(`grant execute on function public.${sig} to service_role;`), sig)
    }
    assert.match(f, /^begin;$/m); assert.match(f, /^commit;$/m)
  }
  assert.match(mig, /add constraint asn_user_accounts_vendor_check check \(vendor in \('claude', 'codex', 'grok', 'gemini', 'minimax', 'muse'\)\);/)
  assert.match(down, /add constraint asn_user_accounts_vendor_check check \(vendor in \('claude', 'codex', 'grok', 'gemini', 'minimax'\)\);/)
  assert.match(down, /delete from relay\.asn_user_accounts where vendor = 'muse';/)
  assert.equal((withoutBodies(down, Object.keys(FNS)).match(/delete from/gi) ?? []).length, 1, '函式本體以外只刪 muse 的列')
  assert.equal((withoutBodies(mig, Object.keys(FNS)).match(/delete from/gi) ?? []).length, 0, '寫入函式本體以外不刪資料')
  assert.equal(code(body(mig, 'asn_relay_acct_windows_clean')), code(withMuseClean(body(latest, 'asn_relay_acct_windows_clean'))), '清理：上一版加 muse 與每週窗限制')
  assert.equal(code(body(mig, 'asn_relay_acct_roster_report')), code(withMuseReport(body(dropBad, 'asn_relay_acct_roster_report'))), '寫入：上一版加 muse 與兩處 nodes')
  assert.equal(code(body(mig, 'asn_relay_acct_roster')), code(withMuseRoster(body(quotaFail, 'asn_relay_acct_roster'))), '讀出：上一版加 muse 的 nodes 分支')
  assert.equal(code(body(down, 'asn_relay_acct_windows_clean')), code(body(latest, 'asn_relay_acct_windows_clean')), '回復檔：清理換回原版')
  assert.equal(code(body(down, 'asn_relay_acct_roster_report')), code(body(dropBad, 'asn_relay_acct_roster_report')), '回復檔：寫入換回原版')
  assert.equal(code(body(down, 'asn_relay_acct_roster')), code(body(quotaFail, 'asn_relay_acct_roster')), '回復檔：讀出換回原版')
})

test('靜態：muse 只收每週窗；寫入兩處記 nodes；讀出 muse 走帳號自己記的 nodes', () => {
  const clean = body(mig, 'asn_relay_acct_windows_clean')
  assert.ok(clean.includes("continue when p_vendor = 'muse' and v_name <> 'weekly';"), 'muse 只收 weekly')
  const rep = body(mig, 'asn_relay_acct_roster_report')
  assert.equal((rep.match(/in \('gemini', 'minimax', 'muse'\)/g) ?? []).length, 2, '寫入兩處都含 muse')
  assert.ok(rep.includes("array['claude', 'codex', 'grok', 'gemini', 'minimax', 'muse']"), '寫入收 muse 的列')
  const ros = body(mig, 'asn_relay_acct_roster')
  assert.ok(ros.includes("case when u.vendor in ('gemini', 'minimax', 'muse')"), '讀出 muse 走 u.nodes 分支')
  assert.ok(ros.includes("from jsonb_array_elements(u.nodes) e"), '讀出從帳號自己記的 nodes 取')
})

let PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
closeAtEnd()
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const U1 = '11111111-1111-1111-1111-111111111111'

async function setup(stage = 'mig') {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.tenants(id uuid primary key, owner_user uuid);
    create table relay.nodes(id text primary key, tenant_id uuid, status text default 'active', role text default 'member', owner_user uuid, bell_topic text, name text, kind text, platform text, unique (tenant_id, id));
    create table relay.asn_presence(node text, updated_at timestamptz default now());
    create function public.asn_user_owns_node(p_user uuid, p_node text) returns boolean language sql stable security definer set search_path = '' as $$
      select p_user is not null and exists (select 1 from relay.nodes n join relay.tenants t on t.id = n.tenant_id
        where n.id = p_node and n.status = 'active' and n.owner_user = p_user and t.owner_user = p_user) $$;
    insert into relay.tenants values ('${T1}', '${U1}');
    insert into relay.nodes(id, tenant_id, role, owner_user, bell_topic, name) values ('W', '${T1}', 'member', '${U1}', 'bell-W', '工作機'), ('Q', '${T1}', 'member', '${U1}', 'bell-Q', null), ('H', '${T1}', 'owner', '${U1}', 'bell-H', '家用');
    create table relay.sent(id uuid default gen_random_uuid(), node text, topic text, body text, at timestamptz default now());
    create function public.asn_relay_send_notice(p_node text, p_topic text, p_body text, p_limit integer default 3, p_window interval default interval '1 hour') returns jsonb language plpgsql as $$
      declare v_id uuid; begin
        insert into relay.sent(node, topic, body) values (p_node, p_topic, p_body) returning id into v_id;
        return jsonb_build_object('ok', true, 'notify', 'sent', 'bell_topics', jsonb_build_array('bell-' || p_node), 'send', jsonb_build_object('id', v_id)); end $$;`)
  await db.exec(base)
  for (const p of priorMigs) await db.exec(p)
  for (const f of [roster, lock, gem, reset, flags, share, wk, simplify, dropExp, usable, latest, subState, lapsed]) await db.exec(f)
  await db.exec(bodyOf(unnamed, 'relay.device_label'))
  await db.exec(dropBad)
  await db.exec(quotaFail)
  if (stage === 'mig' || stage === 'down') await db.exec(mig)
  if (stage === 'down') await db.exec(down)
  return db
}
const fnDef = async (db, name) => (await db.query(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = $1`, [name])).rows.map(r => r.d).join('\n')
const report = async (db, node, rows) => (await db.query('select public.asn_relay_acct_roster_report($1, $2::jsonb) r', [node, JSON.stringify(rows)])).rows[0].r
const rosterOf = async db => (await db.query('select public.asn_relay_acct_roster($1, $2::uuid) r', ['H', U1])).rows[0].r
const rows = async db => (await db.query('select vendor, account, plan, windows, seen_node from relay.asn_user_accounts order by vendor, account')).rows
const iso = ms => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
const NOW = Date.now()
const H = 3600_000, D = 24 * H
const AT = iso(NOW - 60_000)
const MUSE = { vendor: 'muse', email: 'muse@nc47a65bc.asn.local', plan: 'free', current: true }
const MINI = { vendor: 'minimax', email: 'mm@x.test', plan: 'pro', current: true }
const win = (name, left_pct, resets_at, read_at) => ({ name, left_pct, resets_at, read_at })
const privs = async db => {
  const out = {}
  for (const [name, sig] of Object.entries(FNS)) {
    const p = (await db.query(`select prosecdef, proconfig from pg_proc where proname = $1`, [name])).rows[0]
    out[name] = { definer: p.prosecdef, config: p.proconfig }
    for (const role of ['anon', 'authenticated', 'service_role']) out[name][role] = (await db.query(`select has_function_privilege($1, $2, 'execute') v`, [role, `public.${sig}`])).rows[0].v
  }
  return out
}
const scrub = x => Array.isArray(x) ? x.map(scrub) : (x && typeof x === 'object')
  ? Object.fromEntries(Object.entries(x).filter(([k]) => !['now', 'seen_at', 'reported_at'].includes(k)).map(([k, v]) => [k, scrub(v)])) : x

test('實跑：套之前 muse 整份不收；套之後同一份回報 muse 與 minimax，讀回兩邊都有 nodes', { skip }, async () => {
  const db0 = await setup('prev')
  const r0 = await report(db0, 'W', [{ ...MUSE, windows: [win('weekly', 95, iso(NOW + 7 * D), AT)] }, { ...MINI, windows: [win('weekly', 80, iso(NOW + 7 * D), AT)] }])
  assert.equal(r0.count, 1, '套之前只收 minimax')
  assert.deepEqual(r0.dropped, ['muse/muse@nc47a65bc.asn.local'])
  assert.deepEqual(r0.dropped_reasons, ['bad_vendor'])
  assert.deepEqual((await rosterOf(db0)).accounts.map(a => a.vendor), ['minimax'])
  const db = await setup()
  const r = await report(db, 'W', [{ ...MUSE, windows: [win('weekly', 95, iso(NOW + 7 * D), AT)] }, { ...MINI, windows: [win('weekly', 80, iso(NOW + 7 * D), AT)] }])
  assert.deepEqual(r, { ok: true, count: 2, skipped: [] })
  const mine = await rosterOf(db)
  const muse = mine.accounts.find(a => a.vendor === 'muse')
  const mini = mine.accounts.find(a => a.vendor === 'minimax')
  assert.deepEqual(scrub(muse.nodes), [{ node: 'W', current: true, login_failed: false, login_incomplete: false, sub_state: 'unknown' }])
  assert.deepEqual(scrub(mini.nodes), [{ node: 'W', current: true, login_failed: false, login_incomplete: false, sub_state: 'unknown' }])
  assert.deepEqual(muse.windows.map(w => [w.name, w.left_pct]), [['weekly', 95]])
  assert.equal(muse.seen_node, 'W')
})

test('實跑：muse 只收每週窗；只帶五小時窗就一窗都不剩', { skip }, async () => {
  const db = await setup()
  const r = await report(db, 'W', [{ ...MUSE, windows: [win('five_hour', 50, iso(NOW + 5 * H), AT), win('weekly', 95, iso(NOW + 7 * D), AT)] }])
  assert.equal(r.count, 1)
  assert.deepEqual((await rows(db))[0].windows.map(w => w.name), ['weekly'])
  const db2 = await setup()
  await report(db2, 'W', [{ ...MUSE, windows: [win('five_hour', 50, iso(NOW + 5 * H), AT)] }])
  assert.deepEqual((await rows(db2))[0].windows, [])
})

test('實跑：權限、definer、search_path 跟套之前一樣；可重跑', { skip }, async () => {
  const db0 = await setup('prev')
  const before = await privs(db0)
  const db = await setup()
  const after = await privs(db)
  assert.deepEqual(after, before)
  for (const [name, p] of Object.entries(after)) {
    assert.deepEqual([p.anon, p.authenticated, p.service_role], [false, false, true], name)
    assert.ok(p.config.some(x => /^search_path=(""|)$/.test(x)), `${name} ${p.config}`)
  }
  assert.equal(after.asn_relay_acct_roster_report.definer, true)
  assert.equal(after.asn_relay_acct_roster.definer, true)
  await report(db, 'W', [{ ...MUSE, windows: [win('weekly', 95, iso(NOW + 7 * D), AT)] }])
  await db.exec(mig)
  assert.equal((await rows(db)).length, 1, '重跑不壞、資料還在')
})

test('實跑：回滾：有 muse 列時回滾成功，函式換回原版、muse 列刪掉、約束不再收 muse', { skip }, async () => {
  const db0 = await setup('prev')
  const defs0 = {}
  for (const n of Object.keys(FNS)) defs0[n] = await fnDef(db0, n)
  const db = await setup()
  await report(db, 'W', [{ ...MUSE, windows: [win('weekly', 95, iso(NOW + 7 * D), AT)] }, { vendor: 'claude', email: 'a@x.test', plan: 'max', current: true, windows: [win('weekly', 50, iso(NOW + 7 * D), AT)] }])
  assert.deepEqual((await rows(db)).map(x => x.vendor), ['claude', 'muse'])
  await db.exec(down)
  for (const n of Object.keys(FNS)) assert.equal(code(await fnDef(db, n)), code(defs0[n]), n)
  assert.deepEqual(await privs(db), await privs(db0))
  assert.deepEqual((await rows(db)).map(x => x.vendor), ['claude'], 'muse 列刪掉、別的留著')
  await assert.rejects(db.query(`insert into relay.asn_user_accounts (user_id, vendor, account) values ('${U1}', 'muse', 'muse@nc47a65bc.asn.local')`))
  const r = await report(db, 'W', [{ ...MUSE, windows: [win('weekly', 95, iso(NOW + 7 * D), AT)] }])
  assert.equal(r.count, 0, '回滾後 muse 不收')
  assert.deepEqual(r.dropped_reasons, ['bad_vendor'])
  await db.exec(mig)
  assert.equal((await report(db, 'W', [{ ...MUSE, windows: [win('weekly', 95, iso(NOW + 7 * D), AT)] }])).count, 1, '回滾後重套照收')
})
