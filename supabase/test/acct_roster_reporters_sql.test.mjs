import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261214040000_acct_roster_reporters.sql'
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'))
const mig = read(F)
const down = rd(fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const muse = read('20261211080000_acct_muse.sql')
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
  asn_relay_acct_roster_report: 'asn_relay_acct_roster_report(text, jsonb)',
  asn_relay_acct_roster: 'asn_relay_acct_roster(text, uuid)',
}
const FULL3 = 'public.asn_relay_acct_roster_report(p_node text, p_accounts jsonb, p_complete boolean)'
const FULL2 = 'public.asn_relay_acct_roster_report(p_node text, p_accounts jsonb)'
const defOf = (sql, head) => { const s = sql.indexOf(`create or replace function ${head}`); assert.ok(s >= 0, head); return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 5) + 11) }
const bodyOf = (sql, full) => { const s = sql.toLowerCase().indexOf(`create or replace function ${full}(`); assert.ok(s >= 0, full); return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11) }
const body = (sql, name) => bodyOf(sql, `public.${name}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const withReporters = s => s
  .replace(FULL2, FULL3)
  .replace("  v_extra jsonb := '{}'::jsonb;\n", "  v_extra jsonb := '{}'::jsonb;\n  v_seen text[] := '{}';\n")
  .replace("          seen_at = v_now, seen_node = p_node, updated_at = v_now\n", "          seen_at = v_now, seen_node = p_node, updated_at = v_now,\n          reporters = (select array_agg(distinct x order by x) from unnest(coalesce(reporters, '{}'::text[]) || p_node) x)\n")
  .replace("    v_count := v_count + 1;\n", "    v_seen := v_seen || (v_vendor || chr(10) || v_email);\n    v_count := v_count + 1;\n")
  .replace("  delete from relay.asn_user_accounts d\n", `  if p_complete is true and jsonb_array_length(v_dropped) = 0 then
    update relay.asn_user_accounts u
      set reporters = array_remove(u.reporters, p_node)
      where u.user_id = v_user and p_node = any(u.reporters)
        and not ((u.vendor || chr(10) || u.account) = any(v_seen));
  end if;
  delete from relay.asn_user_accounts d
`)
const withLiveFilter = s => s.replace("        where u.user_id = p_signed_user and u.seen_at > now() - interval '30 days'), '[]'::jsonb));", `        where u.user_id = p_signed_user and u.seen_at > now() - interval '30 days'
          and (u.reporters is null or exists (
            select 1 from unnest(u.reporters) r(node)
              join relay.nodes n on n.id = r.node
              where n.status = 'active' and n.owner_user = p_signed_user and public.asn_user_owns_node(p_signed_user, n.id)))), '[]'::jsonb));`)

test('靜態：編號在最新之後；寫入只加「誰在回報」的記錄與完整時才拿掉；讀出只加濾掉沒人回報的；舊兩參數版只加不減；回復檔換回原版', () => {
  const files = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.equal(files.filter(f => f.startsWith('20261214040000_')).length, 1, '版本號沒撞')
  assert.ok(files.indexOf(F) > files.indexOf('20261213010000_room_no_post_limits.sql'), '編號比現有最新的大')
  assert.equal(code(mig), mig, '新 migration 沒有註釋行')
  assert.equal(code(down), down, '新回滾檔沒有註釋行')
  assert.equal((mig.match(/create or replace function/gi) ?? []).length, 3)
  assert.doesNotMatch(mig, /drop function|create table|drop table|create policy|truncate|drop column/i)
  assert.equal((mig.match(/alter table/gi) ?? []).length, 1)
  assert.match(mig, /^alter table relay\.asn_user_accounts add column if not exists reporters text\[\];$/m)
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)/)
  assert.doesNotMatch(mig, /token|credential|secret|password/i)
  for (const sig of [...Object.values(FNS), 'asn_relay_acct_roster_report(text, jsonb, boolean)']) {
    assert.ok(mig.includes(`revoke all on function public.${sig} from public, anon, authenticated;`), sig)
    assert.ok(mig.includes(`grant execute on function public.${sig} to service_role;`), sig)
  }
  for (const sig of Object.values(FNS)) {
    assert.ok(down.includes(`revoke all on function public.${sig} from public, anon, authenticated;`), sig)
    assert.ok(down.includes(`grant execute on function public.${sig} to service_role;`), sig)
  }
  for (const f of [mig, down]) { assert.match(f, /^begin;$/m); assert.match(f, /^commit;$/m) }
  assert.equal(code(defOf(mig, FULL3)), code(withReporters(defOf(muse, FULL2))), '寫入：上一版只加四處')
  assert.ok(defOf(mig, FULL3).includes('if p_complete is true and jsonb_array_length(v_dropped) = 0 then'), '完整、而且資料庫沒丟任何一筆才拿掉')
  assert.match(defOf(mig, FULL2), /language sql[\s\S]*security definer[\s\S]*set search_path to ''[\s\S]*select public\.asn_relay_acct_roster_report\(p_node, p_accounts, false\);/, '舊兩參數版（舊 Edge）只加不減')
  assert.equal(code(body(mig, 'asn_relay_acct_roster')), code(withLiveFilter(body(muse, 'asn_relay_acct_roster'))), '讀出：上一版只加濾掉沒人回報的')
  assert.match(down, /^drop function if exists public\.asn_relay_acct_roster_report\(text, jsonb, boolean\);$/m)
  assert.match(down, /^alter table relay\.asn_user_accounts drop column if exists reporters;$/m)
  assert.ok(down.indexOf('drop column if exists reporters') > down.lastIndexOf('$function$;'), '函式都換回去之後才拿掉欄位')
  assert.equal(code(defOf(down, FULL2)), code(defOf(muse, FULL2)), '回復檔：寫入換回原版')
  assert.equal(code(body(down, 'asn_relay_acct_roster')), code(body(muse, 'asn_relay_acct_roster')), '回復檔：讀出換回原版')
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
  await db.exec(muse)
  if (stage === 'mig' || stage === 'down') await db.exec(mig)
  if (stage === 'down') await db.exec(down)
  return db
}
const fnDef = async (db, name) => (await db.query(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = $1`, [name])).rows.map(r => r.d).join('\n')
const privs = async db => {
  const out = {}
  for (const [name, sig] of Object.entries(FNS)) {
    const p = (await db.query(`select prosecdef, proconfig from pg_proc where oid = $1::regprocedure`, [`public.${sig}`])).rows[0]
    out[name] = { definer: p.prosecdef, config: p.proconfig }
    for (const role of ['anon', 'authenticated', 'service_role']) out[name][role] = (await db.query(`select has_function_privilege($1, $2, 'execute') v`, [role, `public.${sig}`])).rows[0].v
  }
  return out
}
const report = async (db, node, list, complete = true) => (await db.query('select public.asn_relay_acct_roster_report($1, $2::jsonb, $3) r', [node, JSON.stringify(list), complete])).rows[0].r
const reportOld = async (db, node, list) => (await db.query('select public.asn_relay_acct_roster_report($1, $2::jsonb) r', [node, JSON.stringify(list)])).rows[0].r
const listed = async db => (await db.query('select public.asn_relay_acct_roster($1, $2::uuid) r', ['H', U1])).rows[0].r.accounts.map(a => `${a.vendor}/${a.account}`)
const kept = async db => (await db.query('select vendor, account, reporters from relay.asn_user_accounts order by vendor, account')).rows.map(r => `${r.vendor}/${r.account}:${r.reporters === null ? 'null' : r.reporters.join(',')}`)
const OLD = { vendor: 'muse', email: 'muse@nc47a65bc.asn.local', plan: 'free', current: true }
const NEW = { vendor: 'muse', email: 'muse-4ntl@muse.ai', plan: 'free', current: true }
const CL = { vendor: 'claude', email: 'a@x.test', plan: 'max', current: true }
const EXTRA = { vendor: 'claude', email: 'q@x.test', plan: '', current: false, extra: true }
const GROK = { vendor: 'grok', email: 'g@x.test', plan: '', current: false }
const BAD = { vendor: 'nope', email: 'z@x.test', plan: '' }

test('實跑（#3409 原案）：芋圓改用真信箱回報後，舊識別字那張卡不再列在帳號頁；資料列沒刪，之後又回報就回來', { skip }, async () => {
  const db = await setup()
  await report(db, 'W', [OLD])
  assert.deepEqual(await listed(db), ['muse/muse@nc47a65bc.asn.local'])
  await report(db, 'W', [NEW])
  assert.deepEqual(await listed(db), ['muse/muse-4ntl@muse.ai'])
  assert.deepEqual(await kept(db), ['muse/muse-4ntl@muse.ai:W', 'muse/muse@nc47a65bc.asn.local:'], '舊的那列還在，只是沒有任何一台在回報')
  await report(db, 'W', [NEW, OLD])
  assert.deepEqual(await listed(db), ['muse/muse-4ntl@muse.ai', 'muse/muse@nc47a65bc.asn.local'], '又回報就又列出來')
})

test('實跑：所有廠牌一起算，含 Claude 額外帳號（它不進舊表、nodes 本來就是空的，不能靠 nodes 判斷）', { skip }, async () => {
  const db = await setup()
  await report(db, 'W', [CL, EXTRA, GROK])
  assert.deepEqual(await listed(db), ['claude/a@x.test', 'claude/q@x.test', 'grok/g@x.test'])
  await report(db, 'W', [CL, EXTRA])
  assert.deepEqual(await listed(db), ['claude/a@x.test', 'claude/q@x.test'], 'Grok 退出了就不列；額外帳號還在報就照列')
  await report(db, 'W', [])
  assert.deepEqual(await listed(db), [], '空名單＝這台現在沒有帳號')
})

test('實跑：兩台都在報同一個帳號，一台不報了照列；兩台都不報才不列；不是自己有效設備的那台不算', { skip }, async () => {
  const db = await setup()
  await report(db, 'W', [CL])
  await report(db, 'Q', [CL])
  await report(db, 'W', [])
  assert.deepEqual(await listed(db), ['claude/a@x.test'], 'Q 還在報')
  assert.deepEqual(await kept(db), ['claude/a@x.test:Q'])
  await db.exec("update relay.nodes set status = 'left' where id = 'Q'")
  assert.deepEqual(await listed(db), [], '還在報它的那台已經不是有效設備')
  await db.exec("update relay.nodes set status = 'active' where id = 'Q'")
  assert.deepEqual(await listed(db), ['claude/a@x.test'])
})

test('實跑：不完整的回報只加不減：Edge 丟過（p_complete 假）、資料庫丟了壞的一筆、舊 Edge 呼叫的兩參數版', { skip }, async () => {
  const db = await setup()
  await report(db, 'W', [CL, GROK])
  await report(db, 'W', [CL], false)
  assert.deepEqual(await listed(db), ['claude/a@x.test', 'grok/g@x.test'], 'Edge 這一輪丟過，不拿掉')
  const r = await report(db, 'W', [CL, BAD])
  assert.deepEqual(r.dropped_reasons, ['bad_vendor'])
  assert.deepEqual(await listed(db), ['claude/a@x.test', 'grok/g@x.test'], '資料庫這一輪丟過，不拿掉')
  await reportOld(db, 'W', [CL])
  assert.deepEqual(await listed(db), ['claude/a@x.test', 'grok/g@x.test'], '舊兩參數版不拿掉')
  await reportOld(db, 'W', [{ ...GROK, email: 'h@x.test' }])
  assert.deepEqual(await kept(db), ['claude/a@x.test:W', 'grok/g@x.test:W', 'grok/h@x.test:W'], '舊兩參數版照樣記誰在回報')
  await report(db, 'W', [CL])
  assert.deepEqual(await listed(db), ['claude/a@x.test'], '完整的回報才拿掉')
})

test('實跑：上線前就有的列（還沒記過誰在回報）照舊用 30 天規則，不寫修舊資料的程式', { skip }, async () => {
  const db = await setup('prev')
  await reportOld(db, 'W', [OLD])
  await db.exec(mig)
  assert.deepEqual(await kept(db), ['muse/muse@nc47a65bc.asn.local:null'])
  await report(db, 'W', [NEW])
  assert.deepEqual(await listed(db), ['muse/muse-4ntl@muse.ai', 'muse/muse@nc47a65bc.asn.local'], '舊列不知道誰在報，照列')
  await db.exec("update relay.asn_user_accounts set seen_at = now() - interval '31 days' where account = 'muse@nc47a65bc.asn.local'")
  assert.deepEqual(await listed(db), ['muse/muse-4ntl@muse.ai'])
})

test('實跑：權限、definer、search_path；可重跑；回滾後函式換回上一版、欄位拿掉、新版三參數不見', { skip }, async () => {
  const db0 = await setup('prev')
  const before = await privs(db0)
  const db = await setup()
  const after = await privs(db)
  assert.deepEqual(after, before)
  const three = (await db.query("select prosecdef, proconfig from pg_proc where proname = 'asn_relay_acct_roster_report' and pronargs = 3")).rows[0]
  assert.equal(three.prosecdef, true)
  assert.ok(three.proconfig.some(x => /^search_path=(""|)$/.test(x)))
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal((await db.query(`select has_function_privilege($1, 'public.asn_relay_acct_roster_report(text, jsonb, boolean)', 'execute') v`, [role])).rows[0].v, role === 'service_role', role)
  }
  await report(db, 'W', [CL])
  await db.exec(mig)
  assert.deepEqual(await kept(db), ['claude/a@x.test:W'], '重跑不壞、資料還在')
  const defs0 = {}
  for (const n of Object.keys(FNS)) defs0[n] = await fnDef(db0, n)
  await db.exec(down)
  for (const n of Object.keys(FNS)) assert.equal(code(await fnDef(db, n)), code(defs0[n]), n)
  assert.deepEqual(await privs(db), before)
  assert.equal((await db.query("select count(*)::int c from pg_proc where proname = 'asn_relay_acct_roster_report'")).rows[0].c, 1)
  assert.equal((await db.query("select count(*)::int c from information_schema.columns where table_schema = 'relay' and table_name = 'asn_user_accounts' and column_name = 'reporters'")).rows[0].c, 0)
  assert.deepEqual((await db.query('select account from relay.asn_user_accounts')).rows.map(r => r.account), ['a@x.test'])
  await db.exec(mig)
  assert.deepEqual(await listed(db), ['claude/a@x.test'], '回滾拿掉了誰在回報，重套後這列照 30 天規則列出')
  await report(db, 'W', [CL, GROK])
  await report(db, 'W', [GROK])
  assert.deepEqual(await listed(db), ['grok/g@x.test'], '回滾後重套照常')
})
