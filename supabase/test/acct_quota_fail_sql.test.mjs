// #3196 額度讀不到的原因：帳號回報多收兩個選填欄位 quota_fail（timeout／rate_limited／login_expired／unavailable）與 quota_ok_at（最後一次成功讀到額度的時間，UTC 到秒），
// 20261209200000_acct_quota_fail.sql，比照 acct_sub_state_sql.test.mjs、acct_login_flags_sql.test.mjs。
// 語意是「只在有問題時才帶，沒帶就是恢復」（跟 login_failed 一樣，不像 sub_state 沒帶就沿用）：每次回報整列覆寫，恢復後欄位自然消失。
// 1. 靜態：只換兩支函式（回報 asn_relay_acct_report、讀出 asn_relay_acct_roster）、簽章與權限不變、不動 asn_relay_acct_row_reason；
//    把新加的片段逐段拿掉要跟上一版本體逐字相同；回復檔＝上一版本體。
// 2. 實跑（有安裝 @electric-sql/pglite 時）：
//    ①回報帶 quota_fail＋quota_ok_at → 讀出的 nodes 讀得到；②同一台下一次回報不帶 → 欄位消失（恢復）；
//    ③不合法的 quota_fail 值、格式錯的 quota_ok_at、只有 quota_ok_at → 只丟欄位、其餘整列正常、不回 400、不帶 dropped；
//    ④沒有這兩個欄位的舊式回報 → 讀出與改之前完全相同（鍵不存在、不是 null）；⑤別台不受影響；
//    ⑥只收 claude；⑦新用戶端打到舊後台不壞（欄位被丟掉）；⑧權限與改前相同、可重跑、回復後不再輸出；⑨讀出再擋一次存著的髒值。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261209200000_acct_quota_fail.sql'
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'))
const mig = read(F)
const down = rd(fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const dropBad = read('20261129400000_acct_report_drop_bad_entry.sql') // 回報（acct_report）與 row_reason 上一版
const subState = read('20261122200000_acct_sub_state.sql') // 讀出（acct_roster）上一版
const unnamed = read('20261124100000_unnamed_device_label.sql') // relay.device_label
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

const FNS = {
  asn_relay_acct_report: 'asn_relay_acct_report(text, jsonb)',
  asn_relay_acct_roster: 'asn_relay_acct_roster(text, uuid)',
}
// 上一版（線上現行）：回報＝20261129400000，讀出＝20261122200000
const CUR = { asn_relay_acct_report: dropBad, asn_relay_acct_roster: subState }
const bodyOf = (sql, full) => { const s = sql.toLowerCase().indexOf(`create or replace function ${full}(`); assert.ok(s >= 0, full); return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11) }
const body = (sql, name) => bodyOf(sql, `public.${name}`)
const squash = s => s.replace(/\s+/g, ' ').trim().toLowerCase()
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')

// 把新加的片段逐段拿掉：回報的是「usable_at 那行」與「sub_state 那行」之間的一段；讀出的是 claude 節點格尾端、order by 之前的一段
const stripReport = t => t.replace(/\n      -- #3196[\s\S]*?(?=\n      \|\| case when v_sub is not null)/, '')
const stripRoster = t => t.replace(/\n *-- #3196[\s\S]*?(?= order by a\.node\))/, '')
const STRIP = { asn_relay_acct_report: stripReport, asn_relay_acct_roster: stripRoster }

test('靜態：只換兩支函式、簽章與權限不變、不動小函式與資料表；拿掉新加片段等於上一版；回復檔＝上一版', () => {
  const files = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.equal(files.filter(f => f.startsWith('20261209200000_')).length, 1, '版本號沒撞')
  assert.ok(files.indexOf(F) > files.indexOf('20261209100000_chat_note_op_ask.sql'), '編號比現有最新的大')
  const c = code(mig)
  assert.equal((c.match(/create or replace function/gi) ?? []).length, 2)
  assert.doesNotMatch(c, /create or replace function public\.asn_relay_acct_(row_reason|row_ident|quota|iso|roster_report)/i, '其他函式沒動')
  assert.doesNotMatch(c, /drop function|create table|drop table|alter table|create policy|truncate/i)
  assert.doesNotMatch(c, /grant [^;]*to (anon|authenticated|public)/)
  for (const f of [mig, down]) {
    for (const sig of Object.values(FNS)) {
      assert.ok(f.includes(`revoke all on function public.${sig} from public, anon, authenticated;`), sig)
      assert.ok(f.includes(`grant execute on function public.${sig} to service_role;`), sig)
    }
    assert.match(f, /^begin;$/m); assert.match(f, /^commit;$/m)
  }
  for (const [name, src] of Object.entries(CUR)) {
    const a = body(mig, name), b = body(src, name)
    assert.equal(squash(a.split(/as \$function\$/i)[0]), squash(b.split(/as \$function\$/i)[0]), `${name} 簽章、屬性與上一版相同`)
    assert.match(a, /security definer/i)
    assert.equal(a.match(/set search_path to ''/i)?.length, 1, name)
    assert.notEqual(a, b, name + ' 有改')
    assert.equal(STRIP[name](a), b, name + ' 去掉新增片段後等於上一版本體')
    assert.equal(body(down, name), b, `${name} 回復檔＝上一版本體逐字`)
  }
})

test('靜態：欄位白名單與格式規則寫在函式裡；只收 claude；不合法不走 row_reason（不丟整列）', () => {
  const r = body(mig, 'asn_relay_acct_report')
  for (const piece of [
    "v_row->>'vendor' = 'claude'", "jsonb_typeof(v_row->'quota_fail') = 'string'",
    "v_row->>'quota_fail' in ('timeout', 'rate_limited', 'login_expired', 'unavailable')",
    "(v_row->>'quota_ok_at') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'",
    "public.asn_relay_acct_iso(v_row->'quota_ok_at') = v_row->>'quota_ok_at'",
  ]) assert.ok(r.includes(piece), piece)
  assert.ok(r.includes("public.asn_relay_acct_row_reason(v_row, array['claude', 'codex', 'grok'], true)"), '原本的整列檢查照舊')
  const o = body(mig, 'asn_relay_acct_roster')
  assert.ok(o.includes("u.vendor = 'claude' and e->>'quota_fail' in ('timeout', 'rate_limited', 'login_expired', 'unavailable')"), '讀出再擋一次白名單')
  // 讀出的 gemini／minimax 分支一個字都沒動
  const gemBranch = s => s.slice(s.indexOf("'nodes', case when u.vendor in ('gemini', 'minimax')"), s.indexOf('else coalesce('))
  assert.equal(gemBranch(o), gemBranch(body(subState, 'asn_relay_acct_roster')))
})

let PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
closeAtEnd()
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const U1 = '11111111-1111-1111-1111-111111111111'

// stage：'prev'＝改之前（線上現行）；'mig'＝套用本次；'down'＝套用後再回復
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
  if (stage === 'mig' || stage === 'down') await db.exec(mig)
  if (stage === 'down') await db.exec(down)
  return db
}
const rep = async (db, rows, node = 'W') => (await db.query('select public.asn_relay_acct_report($1, $2::jsonb) r', [node, JSON.stringify(rows)])).rows[0].r
const ros = async (db, rows, node = 'W') => (await db.query('select public.asn_relay_acct_roster_report($1, $2::jsonb) r', [node, JSON.stringify(rows)])).rows[0].r
// 與 Edge 一致：先寫每台一列的清單（只有 claude／codex／grok），再寫帳號列表（全部）
const both = async (db, rows, node = 'W') => {
  const legacy = rows.filter(r => ['claude', 'codex', 'grok'].includes(r.vendor))
  const a = await rep(db, legacy, node)
  const b = await ros(db, rows, node)
  assert.equal(a.ok, true, JSON.stringify(a)); assert.equal(b.ok, true, JSON.stringify(b))
  return a
}
const stored = async (db, node = 'W') => (await db.query('select accounts a from relay.asn_accounts where node = $1', [node])).rows[0]?.a
const rosterOf = async db => (await db.query('select public.asn_relay_acct_roster($1, $2::uuid) r', ['H', U1])).rows[0].r
const nodesOf = async (db, vendor = 'claude', email = 'a@x.test') => (await rosterOf(db)).accounts.find(a => a.vendor === vendor && a.account === email).nodes
const byNode = (nodes, n) => nodes.find(x => x.node === n)
// 拿掉會隨時間變的欄位後逐項比
const scrub = x => Array.isArray(x) ? x.map(scrub) : (x && typeof x === 'object')
  ? Object.fromEntries(Object.entries(x).filter(([k]) => !['now', 'seen_at', 'reported_at'].includes(k)).map(([k, v]) => [k, scrub(v)])) : x
const privs = async db => {
  const out = {}
  for (const [name, sig] of Object.entries(FNS)) {
    const p = (await db.query(`select prosecdef, proconfig from pg_proc where proname = $1`, [name])).rows[0]
    out[name] = { definer: p.prosecdef, config: p.proconfig }
    for (const role of ['anon', 'authenticated', 'service_role']) out[name][role] = (await db.query(`select has_function_privilege($1, $2, 'execute') v`, [role, `public.${sig}`])).rows[0].v
  }
  return out
}

const OK_AT = new Date(Date.now() - 3600e3).toISOString().replace(/\.\d{3}Z$/, 'Z')
const A = { vendor: 'claude', email: 'a@x.test', plan: 'max', current: true }
const STORED_A = { vendor: 'claude', email: 'a@x.test', plan: 'max', current: true }
const OLD_NODE_KEYS = ['current', 'login_failed', 'login_incomplete', 'node', 'reported_at', 'sub_state']

test('實跑：回報帶 quota_fail＋quota_ok_at → 存進那台的清單、讀出的 nodes 讀得到（四個值都測）；別台不受影響', { skip }, async () => {
  for (const fail of ['timeout', 'rate_limited', 'login_expired', 'unavailable']) {
    const db = await setup()
    // 只有 W 這台的登入帳號額度讀不到；Q 正常
    assert.deepEqual(await both(db, [{ ...A, quota_fail: fail, quota_ok_at: OK_AT }]), { ok: true, count: 1, mail_ids: [], bell_topics: [] }, '回應與以前相同：沒有 dropped')
    await both(db, [{ ...A, current: false }], 'Q')
    assert.deepEqual(await stored(db), [{ ...STORED_A, quota_fail: fail, quota_ok_at: OK_AT }], fail)
    const nodes = await nodesOf(db)
    assert.equal(nodes.length, 2)
    const w = byNode(nodes, 'W'), q = byNode(nodes, 'Q')
    assert.equal(w.quota_fail, fail); assert.equal(w.quota_ok_at, OK_AT)
    assert.equal(w.current, true); assert.equal(w.login_failed, false); assert.equal(w.sub_state, 'unknown', '既有欄位照舊')
    // 別台：沒有這兩個鍵（不是 null）、寫入也沒被 W 的值影響
    assert.deepEqual(Object.keys(q).sort(), OLD_NODE_KEYS, fail)
    assert.deepEqual(await stored(db, 'Q'), [{ ...STORED_A, current: false }])
    // Q 之後再回報（正常）不會動到 W 的欄位
    await both(db, [{ ...A, current: false }], 'Q')
    assert.equal(byNode(await nodesOf(db), 'W').quota_fail, fail)
  }
})

test('實跑：quota_ok_at 選填（沒帶就只有 quota_fail）；兩台各自不同原因互不影響', { skip }, async () => {
  const db = await setup()
  await both(db, [{ ...A, quota_fail: 'timeout' }])
  await both(db, [{ ...A, current: false, quota_fail: 'login_expired', quota_ok_at: OK_AT }], 'Q')
  const nodes = await nodesOf(db)
  assert.equal(byNode(nodes, 'W').quota_fail, 'timeout')
  assert.equal('quota_ok_at' in byNode(nodes, 'W'), false, '沒帶就沒有這個鍵')
  assert.equal(byNode(nodes, 'Q').quota_fail, 'login_expired')
  assert.equal(byNode(nodes, 'Q').quota_ok_at, OK_AT)
})

test('實跑：同一台下一次回報不帶 → 欄位消失（恢復）；只帶 quota_fail 時不會沿用上一次的 quota_ok_at', { skip }, async () => {
  const db = await setup()
  await both(db, [{ ...A, quota_fail: 'rate_limited', quota_ok_at: OK_AT }])
  assert.equal(byNode(await nodesOf(db), 'W').quota_fail, 'rate_limited')
  // 下一輪還是讀不到、但這次沒帶最後成功時間：不沿用舊的
  await both(db, [{ ...A, quota_fail: 'rate_limited' }])
  const still = byNode(await nodesOf(db), 'W')
  assert.equal(still.quota_fail, 'rate_limited'); assert.equal('quota_ok_at' in still, false, '不沿用上一次的 quota_ok_at')
  assert.deepEqual(await stored(db), [{ ...STORED_A, quota_fail: 'rate_limited' }])
  // 恢復：回報不帶這兩個欄位
  await both(db, [A])
  const back = byNode(await nodesOf(db), 'W')
  assert.deepEqual(Object.keys(back).sort(), OLD_NODE_KEYS, '欄位消失、鍵不存在')
  assert.deepEqual(await stored(db), [STORED_A], '存著的那一列也乾淨了')
  // 再壞一次又出現
  await both(db, [{ ...A, quota_fail: 'unavailable', quota_ok_at: OK_AT }])
  assert.equal(byNode(await nodesOf(db), 'W').quota_fail, 'unavailable')
})

test('實跑：不合法的 quota_fail → 只丟欄位（連帶丟 quota_ok_at）、整列照收、不回 400、沒有 dropped', { skip }, async () => {
  const db = await setup()
  for (const bad of ['Timeout', 'TIMEOUT', 'expired', '', ' timeout', 'timeout ', 'rate-limited', 1, true, null, {}, ['timeout']]) {
    const r = await rep(db, [{ ...A, quota_fail: bad, quota_ok_at: OK_AT }])
    assert.deepEqual(r, { ok: true, count: 1, mail_ids: [], bell_topics: [] }, JSON.stringify(bad))
    assert.deepEqual(await stored(db), [STORED_A], JSON.stringify(bad))
  }
  await ros(db, [{ ...A, quota_fail: 'bogus' }])
  assert.deepEqual(Object.keys(byNode(await nodesOf(db), 'W')).sort(), OLD_NODE_KEYS)
  // 對照：同一個帳號換成合法值就存得下（確認上面不是因為整個功能沒開才都丟掉）
  assert.equal((await rep(db, [{ ...A, quota_fail: 'timeout', quota_ok_at: OK_AT }])).ok, true)
  assert.deepEqual(await stored(db), [{ ...STORED_A, quota_fail: 'timeout', quota_ok_at: OK_AT }])
})

test('實跑：格式錯的 quota_ok_at → 只丟這個欄位、quota_fail 照留；只有 quota_ok_at 沒有 quota_fail → 兩個都丟', { skip }, async () => {
  const db = await setup()
  for (const bad of ['2026-12-09', '2026-12-09T10:00:00', '2026-12-09T10:00:00.123Z', '2026-12-09T10:00:00+08:00', '2026-12-09 10:00:00Z',
    '2026-02-30T08:00:00Z', '2026-13-01T00:00:00Z', '2026-12-09T24:00:00Z', '2026-12-09T10:61:00Z', 'abc', '', ' 2026-12-09T10:00:00Z', 1765274400000, true, null, {}, [OK_AT]]) {
    const r = await rep(db, [{ ...A, quota_fail: 'unavailable', quota_ok_at: bad }])
    assert.deepEqual(r, { ok: true, count: 1, mail_ids: [], bell_topics: [] }, JSON.stringify(bad))
    assert.deepEqual(await stored(db), [{ ...STORED_A, quota_fail: 'unavailable' }], JSON.stringify(bad))
  }
  // 沒有 quota_fail 的 quota_ok_at：沒有「最後成功」可講，丟掉
  assert.equal((await rep(db, [{ ...A, quota_ok_at: OK_AT }])).ok, true)
  assert.deepEqual(await stored(db), [STORED_A])
  await ros(db, [{ ...A, quota_ok_at: OK_AT }])
  assert.deepEqual(Object.keys(byNode(await nodesOf(db), 'W')).sort(), OLD_NODE_KEYS)
})

test('實跑：壞的欄位不拖累同份回報的其他帳號；與 login_failed／sub_state／usable_at／額度並存互不影響；sub_state 沿用照舊', { skip }, async () => {
  const db = await setup()
  const B = { vendor: 'claude', email: 'b@x.test', plan: 'pro', current: false }
  const usableAt = OK_AT
  const r = await both(db, [{ ...A, login_failed: true, sub_state: 'lapsed', usable_at: usableAt, quota_fail: 'login_expired', quota_ok_at: OK_AT }, { ...B, quota_fail: '壞掉' }])
  assert.deepEqual(r, { ok: true, count: 2, mail_ids: [r.mail_ids[0]], bell_topics: ['bell-W'] }, '訂閱失效通知照常寄')
  assert.deepEqual(await stored(db), [
    { ...STORED_A, login_failed: true, usable_at: usableAt, sub_state: 'lapsed', quota_fail: 'login_expired', quota_ok_at: OK_AT },
    { ...B, plan: 'pro' }])
  const w = byNode(await nodesOf(db), 'W')
  assert.equal(w.login_failed, true); assert.equal(w.sub_state, 'lapsed'); assert.equal(w.quota_fail, 'login_expired'); assert.equal(w.quota_ok_at, OK_AT)
  // 下一輪沒帶 sub_state、也沒帶 quota_fail：sub_state 照舊沿用 lapsed，quota 這兩個欄位消失
  await both(db, [{ ...A, login_failed: true }, B])
  const w2 = byNode(await nodesOf(db), 'W')
  assert.equal(w2.sub_state, 'lapsed', 'sub_state 的沿用規則沒被影響')
  assert.equal('quota_fail' in w2, false)
  // 帶額度百分比的列也能同時帶 quota_fail
  const at = new Date(Date.now() - 60e3).toISOString()
  await rep(db, [{ ...A, five_hour_pct: 40, weekly_pct: 70, at, quota_fail: 'timeout' }])
  const row = (await stored(db))[0]
  assert.equal(row.quota_fail, 'timeout'); assert.equal(row.five_hour_pct, 40)
})

test('實跑：只收 claude；codex／grok 帶了也不存', { skip }, async () => {
  const db = await setup()
  const X = { vendor: 'codex', email: 'c@x.test', plan: 'plus', current: false }
  const G = { vendor: 'grok', email: 'g@x.test', plan: '', current: false }
  assert.equal((await rep(db, [{ ...X, quota_fail: 'timeout', quota_ok_at: OK_AT }, { ...G, quota_fail: 'timeout' }, { ...A, quota_fail: 'timeout' }])).count, 3)
  assert.deepEqual(await stored(db), [X, G, { ...STORED_A, quota_fail: 'timeout' }])
  // gemini 走名單寫入：名單的 gemini 格不存也不讀（那條分支沒動）
  const g = { vendor: 'gemini', email: 'gm@x.test', plan: 'Pro', current: true, quota_fail: 'timeout', quota_ok_at: OK_AT }
  assert.equal((await ros(db, [g])).ok, true)
  assert.deepEqual(Object.keys(byNode(await nodesOf(db, 'gemini', 'gm@x.test'), 'W')).sort(), OLD_NODE_KEYS)
})

test('實跑：舊式回報（沒有這兩個欄位）→ 回應、存著的清單、讀出的 nodes 與改之前逐項相同（鍵不存在）', { skip }, async () => {
  const before = await setup('prev'), after = await setup()
  const at = new Date(Date.now() - 60e3).toISOString()
  const reset = new Date(Date.now() + 3600e3).toISOString()
  const rounds = [
    [{ ...A, login_failed: true, sub_state: 'lapsed', usable_at: OK_AT, five_hour_pct: 40, weekly_pct: 70, at, reset_at: reset }, { vendor: 'codex', email: 'c@x.test', plan: 'plus', current: false },
      { vendor: 'gemini', email: 'g@x.test', plan: 'Pro', current: false }],
    [{ ...A, login_incomplete: true }, { vendor: 'claude', email: 'b@x.test', plan: '', current: false, sub_state: 'active' }],
    [A],
  ]
  for (const rows of rounds) {
    for (const node of ['W', 'Q']) {
      const [x, y] = [await both(before, rows, node), await both(after, rows, node)]
      const ids = r => ({ ...r, mail_ids: r.mail_ids.length }) // 通知信 id 每次不同，只比封數
      assert.deepEqual(ids(y), ids(x))
    }
    assert.deepEqual(await stored(after), await stored(before))
    assert.deepEqual(await stored(after, 'Q'), await stored(before, 'Q'))
    assert.deepEqual(scrub(await rosterOf(after)), scrub(await rosterOf(before)))
  }
  for (const a of (await rosterOf(after)).accounts) for (const n of a.nodes) {
    assert.equal('quota_fail' in n, false); assert.equal('quota_ok_at' in n, false)
    assert.deepEqual(Object.keys(n).sort(), OLD_NODE_KEYS, `${a.vendor}/${a.account} 的節點格鍵集合不變`)
  }
})

test('實跑：新用戶端打到舊後台（還沒套本次）→ 不壞、不回 400，欄位被丟掉（拿掉本次的修正這裡讀不到）', { skip }, async () => {
  const db = await setup('prev')
  const r = await both(db, [{ ...A, quota_fail: 'timeout', quota_ok_at: OK_AT }])
  assert.deepEqual(r, { ok: true, count: 1, mail_ids: [], bell_topics: [] })
  assert.deepEqual(await stored(db), [STORED_A], '舊函式逐欄重組，不認得的欄位直接沒有')
  assert.deepEqual(Object.keys(byNode(await nodesOf(db), 'W')).sort(), OLD_NODE_KEYS)
})

test('實跑：讀出再擋一次——存著的髒值（不在白名單、quota_ok_at 孤立）不輸出；非 claude 不輸出', { skip }, async () => {
  const db = await setup()
  await both(db, [A, { vendor: 'codex', email: 'c@x.test', plan: 'plus', current: false }])
  const put = async accounts => db.query(`update relay.asn_accounts set accounts = $1::jsonb where node = 'W'`, [JSON.stringify(accounts)])
  await put([{ ...STORED_A, quota_fail: 'bogus', quota_ok_at: OK_AT }, { vendor: 'codex', email: 'c@x.test', plan: 'plus', current: false, quota_fail: 'timeout', quota_ok_at: OK_AT }])
  assert.deepEqual(Object.keys(byNode(await nodesOf(db), 'W')).sort(), OLD_NODE_KEYS, '不在白名單的值不輸出')
  assert.deepEqual(Object.keys(byNode(await nodesOf(db, 'codex', 'c@x.test'), 'W')).sort(), OLD_NODE_KEYS, 'codex 不輸出')
  await put([{ ...STORED_A, quota_ok_at: OK_AT }])
  assert.deepEqual(Object.keys(byNode(await nodesOf(db), 'W')).sort(), OLD_NODE_KEYS, '沒有 quota_fail 的 quota_ok_at 不輸出')
  await put([{ ...STORED_A, quota_fail: 'timeout', quota_ok_at: 123 }])
  const n = byNode(await nodesOf(db), 'W')
  assert.equal(n.quota_fail, 'timeout'); assert.equal('quota_ok_at' in n, false, 'quota_ok_at 不是字串就不輸出')
})

test('實跑：權限與改前相同、可重跑；回復後讀出不再輸出、之後的回報也不存', { skip }, async () => {
  const before = await privs(await setup('prev'))
  const db = await setup()
  assert.deepEqual(await privs(db), before)
  for (const [name, p] of Object.entries(before)) { assert.equal(p.service_role, true, name); assert.equal(p.anon, false, name); assert.equal(p.authenticated, false, name) }
  for (const n of Object.keys(FNS)) assert.equal((await db.query(`select count(*)::int c from pg_proc where proname = $1`, [n])).rows[0].c, 1, `${n} 只有一個多載`)
  await db.exec(mig)
  assert.deepEqual(await privs(db), before, '可重跑')
  await both(db, [{ ...A, quota_fail: 'timeout', quota_ok_at: OK_AT }])
  assert.equal(byNode(await nodesOf(db), 'W').quota_fail, 'timeout')
  await db.exec(down)
  assert.deepEqual(await privs(db), before, '回復後權限照舊')
  assert.deepEqual(Object.keys(byNode(await nodesOf(db), 'W')).sort(), OLD_NODE_KEYS, '回復後讀出不再輸出（存著的值留在 jsonb 裡無害）')
  assert.deepEqual(await rep(db, [{ ...A, quota_fail: 'timeout' }]), { ok: true, count: 1, mail_ids: [], bell_topics: [] })
  assert.deepEqual(await stored(db), [STORED_A], '回復後下一次回報就不存了')
  const reDown = await setup('down')
  assert.deepEqual(await privs(reDown), before)
})
