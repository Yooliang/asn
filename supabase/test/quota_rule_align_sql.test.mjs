import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { NO_NODE, isoSecs, rosterJson, seenAt, windowsOf } from './_partner_account_cases.mjs'

const F = '20261224100000_quota_rule_align.sql'
const rd = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r+\n/g, '\n')
const mig = rd(`../migrations/${F}`)
const down = rd(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PI = '20261227213000_partner_account_via_pi.sql'
const piMig = rd(`../migrations/${PI}`)
const piDown = rd(`../rollback/${PI.replace('.sql', '_down.sql')}`)
const LOGIN = '20270102063000_usage_login_kind.sql'
const loginMig = rd(`../migrations/${LOGIN}`)
const loginDown = rd(`../rollback/${LOGIN.replace('.sql', '_down.sql')}`)
const before = rd('../migrations/20261219150000_partner_quota.sql')
const rosterMig = rd('../migrations/20261214040000_acct_roster_reporters.sql')
const QUOTA = JSON.parse(rd('../../shared/test-vectors/quota-state.json'))
const PARTNER = JSON.parse(rd('../../shared/test-vectors/partner-account.json'))
const fnOf = (sql, name) => {
  const at = sql.indexOf(`create or replace function ${name}(`)
  assert.ok(at >= 0, name)
  return sql.slice(at, sql.indexOf('$function$;', at) + '$function$;'.length)
}

test('#6353 靜態：不碰資料表、帳號對照只給後台內部用、回復檔換回原本兩支並拿掉新的', () => {
  assert.match(mig, /^begin;$/m); assert.match(mig, /^commit;$/m)
  assert.match(down, /^begin;$/m); assert.match(down, /^commit;$/m)
  assert.doesNotMatch(mig, /alter table|create table|drop table|insert into|update relay|delete from|truncate|create policy/i)
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)/)
  assert.doesNotMatch(mig, /grant [^;]*relay\.partner_account/)
  assert.ok(mig.includes('revoke all on function relay.partner_account(text) from public, anon, authenticated;'))
  for (const name of ['public.asn_relay_quota_state', 'public.asn_relay_partner_quota']) assert.equal(fnOf(down, name), fnOf(before, name), name)
  assert.ok(down.includes('drop function if exists relay.partner_account(text);'))
  assert.ok(down.includes('drop function if exists public.asn_relay_quota_state(text, text, jsonb, timestamptz);'))
  const files = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.ok(files.indexOf(F) > files.indexOf('20261219150000_partner_quota.sql'))
})

test('#1917 靜態：經 pi 的帳號對照只換一支函式、權限不變，回復檔換回原本那支', () => {
  for (const sql of [piMig, piDown]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /alter table|create table|drop |insert into|update relay|delete from|truncate|create policy|grant /i)
    assert.ok(sql.includes('revoke all on function relay.partner_account(text) from public, anon, authenticated;'))
  }
  assert.equal(fnOf(piDown, 'relay.partner_account'), fnOf(mig, 'relay.partner_account'))
  assert.notEqual(fnOf(piMig, 'relay.partner_account'), fnOf(mig, 'relay.partner_account'))
})

test('#1918 靜態：訂閱還是金鑰：帳號對照只多這一條，回復檔換回原本那支', () => {
  assert.equal(fnOf(loginDown, 'relay.partner_account'), fnOf(piMig, 'relay.partner_account'))
  const now = fnOf(loginMig, 'relay.partner_account')
  const rule = now.slice(now.indexOf('    select s.usage_login'), now.indexOf('  if v_node is null')).replace(/ {2}end if;\n$/, '')
  assert.equal(now.replace('  v_login text;\n', '').replace("        when 'xai' then 'grok'\n", '').replace(rule, ''), fnOf(piMig, 'relay.partner_account'))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const U2 = '22222222-2222-2222-2222-222222222222'
const MIN = 60_000

async function setup() {
  const steps = [`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, status text default 'active', owner_user uuid);
    create table relay.partners(partner_id text primary key, node text, engine text, current_session text, model text);
    create table relay.partner_sessions(partner_id text, session_id text, usage_custom_config boolean);
    create table relay.asn_accounts(node text primary key, accounts jsonb not null default '[]', updated_at timestamptz not null default now());
    create table relay.asn_user_accounts(user_id uuid, vendor text, account text, plan text not null default '', windows jsonb not null default '[]', nodes jsonb not null default '[]',
      seen_at timestamptz not null default now(), seen_node text, share_hash text, reporters text[]);
    create function public.asn_user_owns_node(p_user uuid, p_node text) returns boolean language sql stable security definer set search_path = '' as $$
      select p_user is not null and exists (select 1 from relay.nodes n where n.id = p_node and n.status = 'active' and n.owner_user = p_user) $$;
    insert into relay.nodes values ('Z', 'active', '${U1}'), ('W', 'active', '${U1}'), ('H', 'active', '${U1}'), ('X', 'active', '${U2}');`, fnOf(rosterMig, 'public.asn_relay_acct_roster'), before, mig, piMig, 'alter table relay.partner_sessions add column usage_login text;', fnOf(loginMig, 'relay.partner_account')]
  return track(await PGlite.after(steps))
}
const one = async (db, sql, args) => (await db.query(sql, args)).rows[0]?.r

async function load(db, c, now) {
  await db.exec('truncate relay.partners, relay.partner_sessions, relay.asn_accounts, relay.asn_user_accounts')
  const ago = n => (c.device?.[n]?.report_min ?? 1) * MIN
  for (const a of c.accounts) {
    const nodes = NO_NODE.includes(a.vendor) ? (a.on ?? []).map(o => ({ node: o.node, current: o.current, reported_at: isoSecs(now - ago(o.node)) })) : []
    await db.query('insert into relay.asn_user_accounts values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, null, $9)',
      [U1, a.vendor, a.account, '', JSON.stringify(windowsOf(a, now)), JSON.stringify(nodes), seenAt(a, now), a.seen_node ?? 'Z', a.reporters ?? null])
  }
  for (const n of PARTNER.devices) {
    const list = c.accounts.filter(a => !NO_NODE.includes(a.vendor)).flatMap(a => (a.on ?? []).filter(o => o.node === n).map(o => ({ vendor: a.vendor, email: a.account, plan: '', current: o.current })))
    await db.query('insert into relay.asn_accounts values ($1, $2::jsonb, $3)', [n, JSON.stringify(list), isoSecs(now - ago(n))])
  }
  for (const p of c.partners) {
    await db.query('insert into relay.partners values ($1, $2, $3, $4, $5)', [p.id, p.node, p.engine, `s${p.id}`, p.model ?? null])
    await db.query('insert into relay.partner_sessions values ($1, $2, $3, $4)', [p.id, `s${p.id}`, p.custom ?? null, p.login ?? null])
  }
}
const backendAccounts = async (db, c) => {
  const out = {}
  for (const p of c.partners) out[p.id] = (await one(db, 'select account r from relay.partner_account($1)', [p.id])) ?? null
  return out
}

test('#6353 額度判斷：後台照共用案例逐筆答對', { skip }, async () => {
  const db = await setup()
  for (const c of QUOTA.cases) {
    const r = await one(db, 'select public.asn_relay_quota_state($1, $2, $3::jsonb, $4::timestamptz) r', [c.vendor ?? 'claude', c.plan ?? '', JSON.stringify(c.windows), QUOTA.now])
    assert.deepEqual(r, { state: c.state, window: c.window, resets_at: c.resets_at, read_at: c.read_at }, c.name)
  }
  for (const bad of ['null', '{"a":1}', '[1, null, "x", {}]']) {
    assert.equal((await one(db, `select public.asn_relay_quota_state('claude', null, $1::jsonb, now()) r`, [bad])).state, 'unknown', bad)
  }
})

test('#6353 夥伴用哪個帳號：後台照共用案例逐筆答對；帳號頁那支測試吃的帳號列表就是後台真的回的那一份', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  for (const c of PARTNER.cases) {
    await load(db, c, now)
    assert.deepEqual(await backendAccounts(db, c), c.expect, `${c.name}：後台`)
    const roster = await one(db, 'select public.asn_relay_acct_roster($1, $2) r', ['Z', U1])
    assert.deepEqual({ ...roster, now: null }, { ...rosterJson(c, now), now: null }, `${c.name}：帳號列表`)
  }
})

test('#6353 只有「那台現在算不算數」兩邊看的東西不同：後台看 15 分鐘內有沒有帳號回報', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  for (const c of PARTNER.gates) {
    await load(db, c, now)
    assert.deepEqual(await backendAccounts(db, c), c.backend, c.name)
  }
})

test('#6353 對到的帳號額度用完：夥伴額度回用完；Ultra 留著的五小時不算；別人的設備不算數', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  const NONE = { state: 'unknown', window: null, resets_at: null, read_at: null }
  await load(db, { accounts: [{ vendor: 'muse', account: 'a@x.tw' }, { vendor: 'claude', account: 'a@x.tw', on: [{ node: 'W', current: true }] }], partners: [{ id: 'm1', node: 'W', engine: 'muse' }, { id: 'c1', node: 'W', engine: 'claude' }] }, now)
  const quota = p => one(db, 'select public.asn_relay_partner_quota($1) r', [p])
  assert.equal((await quota('m1')).state, 'ok')
  const out = (name, left) => ({ name, left_pct: left, read_at: isoSecs(now - MIN), read_node: 'W', resets_at: isoSecs(now + 120 * MIN) })
  await db.query(`update relay.asn_user_accounts set windows = $1::jsonb where vendor = 'muse'`, [JSON.stringify([out('weekly', 0)])])
  assert.deepEqual(await quota('m1'), { state: 'exhausted', window: 'weekly', resets_at: isoSecs(now + 120 * MIN), read_at: isoSecs(now - MIN) })
  await db.query(`update relay.asn_user_accounts set windows = $1::jsonb where vendor = 'claude'`, [JSON.stringify([out('five_hour', 0), out('weekly', 60)])])
  assert.equal((await quota('c1')).state, 'exhausted')
  await db.exec(`update relay.asn_user_accounts set plan = 'claude_ultra' where vendor = 'claude'`)
  assert.equal((await quota('c1')).state, 'ok')
  assert.equal((await one(db, 'select public.asn_relay_partner_quota_for($1, $2) r', ['Z', 'm1'])).state, 'exhausted')
  assert.deepEqual(await one(db, 'select public.asn_relay_partner_quota_for($1, $2) r', ['X', 'm1']), NONE)
  await db.query(`insert into relay.partners values ('mx', 'X', 'muse', 'smx')`)
  assert.deepEqual(await quota('mx'), NONE)
  assert.deepEqual(await quota(null), NONE)
  assert.deepEqual(await quota('nobody'), NONE)
})

test('#6353 權限與回復：對照函式誰都不能直接叫；套回復檔後只剩原本的簽章', { skip }, async () => {
  const db = await setup()
  const can = async (role, sig) => (await db.query('select has_function_privilege($1, $2, \'execute\') r', [role, sig])).rows[0].r
  for (const role of ['anon', 'authenticated', 'service_role']) assert.equal(await can(role, 'relay.partner_account(text)'), false, role)
  for (const sig of ['public.asn_relay_quota_state(text, text, jsonb, timestamptz)', 'public.asn_relay_partner_quota(text)']) {
    assert.deepEqual([await can('anon', sig), await can('authenticated', sig), await can('service_role', sig)], [false, false, true], sig)
  }
  const names = async () => (await db.query(`select p.oid::regprocedure::text n from pg_proc p where proname in ('asn_relay_quota_state', 'partner_account', 'asn_relay_partner_quota') order by 1`)).rows.map(r => r.n)
  assert.deepEqual(await names(), ['asn_relay_partner_quota(text)', 'asn_relay_quota_state(text,text,jsonb,timestamp with time zone)', 'relay.partner_account(text)'])
  await db.exec(piDown)
  await db.exec(down)
  assert.deepEqual(await names(), ['asn_relay_partner_quota(text)', 'asn_relay_quota_state(jsonb,timestamp with time zone)'])
  assert.equal((await one(db, 'select public.asn_relay_partner_quota($1) r', ['nobody'])).state, 'unknown')
})

closeAtEnd()
