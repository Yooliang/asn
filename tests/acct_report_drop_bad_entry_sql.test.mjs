// #2510 migration 20261129400000_acct_report_drop_bad_entry.sql：帳號回報（acct_report）裡有一個帳號不合規則，只丟那一個、其餘照收，
// 回應多列 dropped（字串陣列＝廠牌/email，最多 20 筆、每筆 80 字）與 dropped_reasons（原因代碼）；沒丟就不帶這兩個鍵。
// 1. 靜態：只換兩支回報函式、新增兩支小函式；授權只給 service_role；驗的規則（廠牌、email、plan、旗標、usable_at、sub_state）都還在；
//    回復檔的兩支函式與上一版逐字相同（只容許空白差異）、drop 兩支小函式。
// 2. 實跑（pglite；沒裝略過）：全好 → 與改之前回應逐字相同；一筆壞＋其餘好 → 其餘寫進兩張表、dropped 列出那筆；全部壞 → 不動已存的清單；
//    名單不是陣列／超過 20 筆照舊整份拒；原因代碼逐一；回復檔還原後壞一個帳號又整份被退回。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261129400000_acct_report_drop_bad_entry.sql'
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8'))
const mig = read(F)
const down = rd(fs.readFileSync(new URL(`../supabase/sql/rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const prev = read('20261122200000_acct_sub_state.sql') // 名單寫入（roster_report）上一版
const unnamed = read('20261124100000_unnamed_device_label.sql') // 回報（acct_report）上一版與 relay.device_label
const lapsed = read('20261122210000_acct_sub_lapsed_notice.sql')
const usable = read('20261115100000_acct_usable_at.sql')
const latest = read('20261120120000_acct_quota_latest_per_window.sql')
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

const body = (sql, name) => { const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`); assert.ok(s >= 0, name); return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11) }
const squash = s => s.replace(/\s+/g, ' ').trim().toLowerCase()
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')

test('靜態：兩支回報函式＋兩支小函式；不動資料表；授權只給 service_role；屬性與上一版相同', () => {
  const files = fs.readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.equal(files.filter(f => f.startsWith('20261129400000_')).length, 1, '版本號沒撞')
  assert.ok(files.indexOf(F) > files.indexOf('20261124100000_unnamed_device_label.sql'))
  const c = code(mig)
  assert.equal((c.match(/create or replace function/gi) ?? []).length, 4)
  assert.doesNotMatch(c, /drop table|drop column|alter table|alter column|truncate|drop function|create table/i)
  assert.doesNotMatch(c, /grant [^;]*to (anon|authenticated|public)/)
  assert.match(c, /^begin;$/m); assert.match(c, /^commit;$/m)
  for (const s of ['asn_relay_acct_row_reason(jsonb, text[], boolean)', 'asn_relay_acct_row_ident(jsonb)', 'asn_relay_acct_report(text, jsonb)', 'asn_relay_acct_roster_report(text, jsonb)']) {
    assert.ok(mig.includes(`revoke all on function public.${s} from public, anon, authenticated;`), s)
    assert.ok(mig.includes(`grant execute on function public.${s} to service_role;`), s)
  }
  const head = (sql, n) => squash(body(sql, `public.${n}`).split(/as \$function\$/i)[0])
  assert.equal(head(mig, 'asn_relay_acct_report'), head(unnamed, 'asn_relay_acct_report'))
  assert.equal(head(mig, 'asn_relay_acct_roster_report'), head(prev, 'asn_relay_acct_roster_report'))
})

test('靜態：驗的規則沒放寬——名單層級（陣列、20 筆）不變；每個欄位的檢查都在小函式裡；兩支都用同一支小函式', () => {
  const r = body(mig, 'public.asn_relay_acct_row_reason')
  for (const piece of [
    "jsonb_typeof(p_row) <> 'object'", "not (p_row->>'vendor' = any (p_vendors))", 'asn_relay_acct_email_ok(p_row->>\'email\')',
    "char_length(p_row->>'plan') > 30", "(p_row->>'plan') ~ '[[:cntrl:]]'", "jsonb_typeof(p_row->'current') <> 'boolean'",
    "jsonb_typeof(p_row->'login_failed') <> 'boolean'", "jsonb_typeof(p_row->'login_incomplete') <> 'boolean'",
    "(p_row->>'usable_at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'", "not in ('active', 'lapsed', 'unknown')"]) assert.ok(r.includes(piece), piece)
  for (const n of ['asn_relay_acct_report', 'asn_relay_acct_roster_report']) {
    const f = body(mig, `public.${n}`)
    assert.ok(f.includes("jsonb_typeof(p_accounts) <> 'array' or jsonb_array_length(p_accounts) > 20"), n)
    assert.ok(f.includes('public.asn_relay_acct_row_reason('), n)
    assert.ok(f.includes('< 20'), `${n} dropped 最多 20 筆`)
    assert.match(f, /security definer/i); assert.equal(f.match(/set search_path to ''/i)?.length, 1)
  }
  assert.ok(body(mig, 'public.asn_relay_acct_report').includes("array['claude', 'codex', 'grok'], true"))
  assert.ok(body(mig, 'public.asn_relay_acct_roster_report').includes("array['claude', 'codex', 'grok', 'gemini', 'minimax'], false"))
})

test('靜態：回復檔的兩支函式與上一版逐字相同、drop 兩支小函式、權限照舊', () => {
  assert.equal(squash(body(down, 'public.asn_relay_acct_report')), squash(body(unnamed, 'public.asn_relay_acct_report')))
  assert.equal(squash(body(down, 'public.asn_relay_acct_roster_report')), squash(body(prev, 'public.asn_relay_acct_roster_report')))
  assert.match(down, /drop function if exists public\.asn_relay_acct_row_reason\(jsonb, text\[\], boolean\);/)
  assert.match(down, /drop function if exists public\.asn_relay_acct_row_ident\(jsonb\);/)
  assert.match(down, /^begin;$/m); assert.match(down, /^commit;$/m)
  for (const s of ['asn_relay_acct_report(text, jsonb)', 'asn_relay_acct_roster_report(text, jsonb)']) {
    assert.ok(down.includes(`grant execute on function public.${s} to service_role;`))
  }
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
    insert into relay.nodes(id, tenant_id, role, owner_user, bell_topic, name) values ('W', '${T1}', 'member', '${U1}', 'bell-W', '工作機'), ('Q', '${T1}', 'member', '${U1}', 'bell-Q', null);
    create table relay.sent(id uuid default gen_random_uuid(), node text, topic text, body text, at timestamptz default now());
    create function public.asn_relay_send_notice(p_node text, p_topic text, p_body text, p_limit integer default 3, p_window interval default interval '1 hour') returns jsonb language plpgsql as $$
      declare v_id uuid; begin
        insert into relay.sent(node, topic, body) values (p_node, p_topic, p_body) returning id into v_id;
        return jsonb_build_object('ok', true, 'notify', 'sent', 'bell_topics', jsonb_build_array('bell-' || p_node), 'send', jsonb_build_object('id', v_id)); end $$;`)
  await db.exec(base)
  for (const p of priorMigs) await db.exec(p)
  for (const f of [roster, lock, gem, reset, flags, share, wk, simplify, dropExp, usable, latest, prev, lapsed]) await db.exec(f)
  await db.exec(body(unnamed, 'relay.device_label'))
  await db.exec(body(unnamed, 'public.asn_relay_acct_report'))
  if (stage === 'mig' || stage === 'down') await db.exec(mig)
  if (stage === 'down') await db.exec(down)
  return db
}
const rep = async (db, rows, node = 'W') => (await db.query('select public.asn_relay_acct_report($1, $2::jsonb) r', [node, JSON.stringify(rows)])).rows[0].r
const ros = async (db, rows, node = 'W') => (await db.query('select public.asn_relay_acct_roster_report($1, $2::jsonb) r', [node, JSON.stringify(rows)])).rows[0].r
const stored = async (db, node = 'W') => (await db.query('select accounts a from relay.asn_accounts where node = $1', [node])).rows[0]?.a
const userRows = async db => (await db.query('select vendor, account from relay.asn_user_accounts order by vendor, account')).rows.map(x => `${x.vendor}/${x.account}`)
const A = { vendor: 'claude', email: 'a@x.test', plan: 'max', current: true }
const C = { vendor: 'codex', email: 'c@x.test', plan: 'plus', current: false }
const BAD = { vendor: 'claude', email: 'no-at' }

test('實跑：全部正常 → 回應與改之前逐字相同（沒有 dropped、dropped_reasons）；兩張表照寫', { skip }, async () => {
  const before = await setup('prev'), after = await setup()
  const list = [A, C, { vendor: 'gemini', email: 'g@x.test', plan: 'pro', current: true }]
  const rb = await rep(before, [A, C]), ra = await rep(after, [A, C])
  assert.deepEqual(ra, rb)
  assert.deepEqual(Object.keys(ra).sort(), ['bell_topics', 'count', 'mail_ids', 'ok'])
  const ob = await ros(before, list), oa = await ros(after, list)
  assert.deepEqual(oa, ob)
  assert.deepEqual(Object.keys(oa).sort(), ['count', 'ok', 'skipped'])
  assert.equal(oa.count, 3)
  assert.deepEqual(await stored(after), await stored(before))
})

test('實跑：這份回報在改之前的定義上整份被拒（拿掉修正會紅）', { skip }, async () => {
  const db = await setup('prev')
  assert.deepEqual(await rep(db, [A, BAD, C]), { error: 'bad_request' })
  assert.equal(await stored(db), undefined)
  assert.deepEqual(await ros(db, [A, BAD, C]), { error: 'bad_request' })
  assert.deepEqual(await userRows(db), [])
})

test('實跑：一筆壞＋兩筆好 → 兩筆照寫（兩張表）、回成功、dropped 列出那一筆與原因', { skip }, async () => {
  const db = await setup()
  const r = await rep(db, [A, BAD, C])
  assert.equal(r.ok, true); assert.equal(r.count, 2)
  assert.deepEqual(r.dropped, ['claude/no-at']); assert.deepEqual(r.dropped_reasons, ['bad_email'])
  assert.deepEqual((await stored(db)).map(x => x.email), ['a@x.test', 'c@x.test'])
  const o = await ros(db, [A, BAD, C, { vendor: 'gemini', email: 'g@x.test' }])
  assert.equal(o.ok, true); assert.equal(o.count, 3)
  assert.deepEqual(o.dropped, ['claude/no-at']); assert.deepEqual(o.dropped_reasons, ['bad_email'])
  assert.deepEqual(await userRows(db), ['claude/a@x.test', 'codex/c@x.test', 'gemini/g@x.test'])
})

test('實跑：訂閱失效通知只看收下的列；壞的那一列不寄', { skip }, async () => {
  const db = await setup()
  const r = await rep(db, [{ ...A, sub_state: 'lapsed' }, { vendor: 'claude', email: 'bad-sub@x.test', sub_state: 'expired' }])
  assert.equal(r.count, 1); assert.equal(r.mail_ids.length, 1)
  assert.deepEqual(r.dropped_reasons, ['bad_sub_state'])
  assert.equal((await db.query('select count(*)::int n from relay.sent')).rows[0].n, 1)
})

test('實跑：名單非空但全部不合規 → 回成功（count 0）、不動這台已存的清單與帳號列表、不寄通知', { skip }, async () => {
  const db = await setup()
  await rep(db, [A, C]); await ros(db, [A, C, { vendor: 'gemini', email: 'g@x.test' }])
  const keepA = await stored(db), keepU = await userRows(db)
  const bad = [BAD, { vendor: 'openai', email: 'o@x.test' }, 5]
  const r = await rep(db, bad)
  assert.deepEqual(r, { ok: true, count: 0, mail_ids: [], bell_topics: [], dropped: ['claude/no-at', 'openai/o@x.test', ''], dropped_reasons: ['bad_email', 'bad_vendor', 'not_object'] })
  const o = await ros(db, bad)
  assert.deepEqual(o, { ok: true, count: 0, skipped: [], dropped: ['claude/no-at', 'openai/o@x.test', ''], dropped_reasons: ['bad_email', 'bad_vendor', 'not_object'] })
  assert.deepEqual(await stored(db), keepA); assert.deepEqual(await userRows(db), keepU)
  // gemini 的「這台在用」那一格也沒被拿掉
  assert.equal((await db.query(`select jsonb_array_length(nodes) n from relay.asn_user_accounts where vendor = 'gemini'`)).rows[0].n, 1)
})

test('實跑：名單層級照舊——不是陣列、超過 20 筆整份拒；空名單照舊視為「這台沒有帳號」寫入', { skip }, async () => {
  const db = await setup()
  for (const f of [rep, ros]) {
    assert.deepEqual(await f(db, { accounts: [A] }), { error: 'bad_request' })
    assert.deepEqual(await f(db, 'x'), { error: 'bad_request' })
    assert.deepEqual(await f(db, Array.from({ length: 21 }, (_, i) => ({ ...A, email: `u${i}@x.test` }))), { error: 'bad_request' })
  }
  assert.equal(await stored(db), undefined, '整份被拒不寫')
  await rep(db, [A])
  assert.deepEqual(await rep(db, []), { ok: true, count: 0, mail_ids: [], bell_topics: [] })
  assert.deepEqual(await stored(db), [], '空名單照舊寫成空的')
})

test('實跑：原因代碼逐一（not_object、bad_vendor、bad_email、bad_plan、bad_flag、bad_usable_at、bad_sub_state）；名單寫入不查 current／usable_at（與改之前一致）', { skip }, async () => {
  const db = await setup()
  const cases = [
    [7, 'not_object'], [{ ...A, vendor: 'openai' }, 'bad_vendor'], [{ ...A, vendor: null }, 'bad_vendor'], [{ ...A, email: 'Big@X.test' }, 'bad_email'], [{ ...A, email: null }, 'bad_email'],
    [{ ...A, plan: 5 }, 'bad_plan'], [{ ...A, plan: 'x'.repeat(31) }, 'bad_plan'], [{ ...A, plan: 'a\nb' }, 'bad_plan'],
    [{ ...A, current: 'yes' }, 'bad_flag'], [{ ...A, login_failed: 'yes' }, 'bad_flag'], [{ ...A, login_incomplete: 1 }, 'bad_flag'],
    [{ ...A, usable_at: '2026-11-01' }, 'bad_usable_at'], [{ ...A, sub_state: 'expired' }, 'bad_sub_state'],
  ]
  for (const [row, reason] of cases) {
    const r = await rep(db, [row])
    assert.deepEqual(r.dropped_reasons, [reason], JSON.stringify(row))
  }
  // 名單寫入（roster_report）：current／usable_at 不查，所以這兩種列照舊收下
  for (const row of [{ ...A, current: 'yes' }, { ...A, usable_at: '2026-11-01' }]) {
    const o = await ros(db, [row]); assert.equal(o.count, 1, JSON.stringify(row)); assert.equal(o.dropped, undefined)
  }
  assert.equal((await ros(db, [{ ...A, sub_state: 'expired' }])).dropped_reasons[0], 'bad_sub_state')
})

// 一審提的疑點：email 檢查函式回 null 時，舊版（not null → null → 放行）與新版（coalesce → 丟掉）會不一樣。
// 實測：asn_relay_acct_email_ok 的第一個條件是 p_email is not null，null／缺欄位時整串 and 回 false（不是 null），
// 所以不存在「回 null」的輸入；舊版這些列整份被拒、新版只丟那一列（bad_email），兩邊判斷一致，coalesce 只是保險。
test('實跑：email 檢查函式不會回 null（缺欄位、null、空字串、非字串都回 false）；舊版同樣判不合規、新版只丟那一列', { skip }, async () => {
  const before = await setup('prev'), after = await setup()
  for (const db of [before, after]) {
    for (const v of ['null', `''`, `'a@b'`, `'A@b.test'`]) {
      const x = (await db.query(`select public.asn_relay_acct_email_ok(${v}::text) r, public.asn_relay_acct_email_ok(${v}::text) is null n`)).rows[0]
      assert.equal(x.n, false, `${v} 不回 null`)
    }
    const x = (await db.query(`select public.asn_relay_acct_email_ok(null) r, public.asn_relay_acct_email_ok(null) is null n`)).rows[0]
    assert.deepEqual(x, { r: false, n: false })
  }
  const noEmail = { vendor: 'claude', plan: 'max' }
  const rows = [noEmail, { ...A, email: null }, { ...A, email: '' }, { ...A, email: 5 }, { ...A, email: true }, { ...A, email: {} }]
  for (const bad of rows) {
    // 舊版：不是放行，是整份 bad_request（名單寫入也一樣）
    assert.deepEqual(await rep(before, [A, bad]), { error: 'bad_request' }, JSON.stringify(bad))
    assert.deepEqual(await ros(before, [A, bad]), { error: 'bad_request' }, JSON.stringify(bad))
    assert.equal(await stored(before), undefined)
    // 新版：只丟那一列、原因 bad_email、其餘照收
    const r = await rep(after, [A, bad]), o = await ros(after, [A, bad])
    for (const z of [r, o]) { assert.equal(z.ok, true); assert.equal(z.count, 1); assert.deepEqual(z.dropped_reasons, ['bad_email']) }
  }
  assert.deepEqual((await stored(after)).map(x => x.email), ['a@x.test'])
})

test('實跑：dropped 識別清掉控制字元、截 80 字；20 筆全壞時最多列 20 筆', { skip }, async () => {
  const db = await setup()
  const r = await rep(db, [{ vendor: 'claude', email: `a\nb${'x'.repeat(100)}` }, ...Array.from({ length: 19 }, (_, i) => ({ vendor: 'bad', email: `e${i}@x.test` }))])
  assert.equal(r.dropped.length, 20); assert.equal(r.dropped_reasons.length, 20)
  assert.equal([...r.dropped[0]].length, 80); assert.ok(!r.dropped[0].includes('\n'))
  assert.equal(r.dropped[1], 'bad/e0@x.test')
})

test('實跑：回復檔還原後回到整批拒絕的舊行為，小函式被 drop，好的回報照常', { skip }, async () => {
  const db = await setup('down')
  assert.deepEqual(await rep(db, [A, BAD, C]), { error: 'bad_request' })
  assert.deepEqual(await ros(db, [A, BAD, C]), { error: 'bad_request' })
  assert.equal(await stored(db), undefined)
  const r = await rep(db, [A, C]); assert.equal(r.count, 2); assert.equal(r.dropped, undefined)
  assert.equal((await ros(db, [A, C])).count, 2)
  assert.equal((await db.query(`select count(*)::int n from pg_proc where proname in ('asn_relay_acct_row_reason', 'asn_relay_acct_row_ident')`)).rows[0].n, 0)
  // 回復檔可以重跑（冪等），之後再套一次 migration 也行
  await db.exec(down); await db.exec(mig)
  assert.equal((await rep(db, [A, BAD])).count, 1)
})
