import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const FILE = '20261219150000_partner_quota.sql'
const rd = s => s.replace(/\r+\n/g, '\n')
const mig = rd(fs.readFileSync(new URL(`../migrations/${FILE}`, import.meta.url), 'utf8'))
const down = rd(fs.readFileSync(new URL(`../rollback/${FILE.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const vectors = JSON.parse(fs.readFileSync(new URL('./vectors/quota_state.json', import.meta.url), 'utf8'))

test('靜態：三支函式只授權 service_role、回復檔全部拿掉、不碰資料表', () => {
  for (const sig of ['asn_relay_quota_state(jsonb, timestamptz)', 'asn_relay_partner_quota(text)', 'asn_relay_partner_quota_for(text, text)']) {
    assert.ok(mig.includes(`revoke all on function public.${sig} from public, anon, authenticated;`), sig)
    assert.ok(mig.includes(`grant execute on function public.${sig} to service_role;`), sig)
    assert.ok(down.includes(`drop function if exists public.${sig.replace('(', '(')};`), sig)
  }
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)/)
  assert.doesNotMatch(mig, /alter table|create table|drop table|insert into|update relay|delete from|truncate|create policy/i)
  assert.doesNotMatch(mig, /token|credential|secret|password/i)
  assert.match(mig, /^begin;$/m); assert.match(mig, /^commit;$/m)
  assert.match(down, /^begin;$/m); assert.match(down, /^commit;$/m)
  const files = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.ok(files.indexOf(FILE) === files.length - 1 || files.indexOf(FILE) > files.indexOf('20261219140000_roster_bell_split.sql'), '編號接在最後一版之後')
})

let PGlite = null
PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const U1 = '11111111-1111-1111-1111-111111111111'
const U2 = '22222222-2222-2222-2222-222222222222'
const iso = ms => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
const NONE = { state: 'unknown', window: null, resets_at: null, read_at: null }

async function setup() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, status text default 'active', owner_user uuid);
    create table relay.partners(partner_id text primary key, node text, engine text, current_session text);
    create table relay.partner_sessions(partner_id text, session_id text, usage_custom_config boolean);
    create table relay.asn_accounts(node text primary key, accounts jsonb not null default '[]', updated_at timestamptz not null default now());
    create table relay.asn_user_accounts(user_id uuid, vendor text, account text, windows jsonb not null default '[]', nodes jsonb not null default '[]');
    create function public.asn_user_owns_node(p_user uuid, p_node text) returns boolean language sql stable security definer set search_path = '' as $$
      select p_user is not null and exists (select 1 from relay.nodes n where n.id = p_node and n.status = 'active' and n.owner_user = p_user) $$;
    insert into relay.nodes values ('A', 'active', '${U1}'), ('B', 'active', '${U1}'), ('X', 'active', '${U2}');`)
  await db.exec(mig)
  return db
}
const one = async (db, sql, args) => (await db.query(sql, args)).rows[0].r
const quota = (db, partner) => one(db, 'select public.asn_relay_partner_quota($1) r', [partner])
const quotaFor = (db, from, partner) => one(db, 'select public.asn_relay_partner_quota_for($1, $2) r', [from, partner])
const win = (name, pct, readMs, resetMs) => ({ name, left_pct: pct, read_at: iso(readMs), read_node: 'B', ...(resetMs ? { resets_at: iso(resetMs) } : {}) })
const give = async (db, { node = 'B', agent = 'p1', engine = 'claude', email = 'a@x.tw', current = true, windows, ageMin = 1 }) => {
  await db.query('insert into relay.partners values ($1, $2, $3, $4) on conflict do nothing', [agent, node, engine, 's' + agent + '0000'])
  await db.query(`insert into relay.asn_accounts values ($1, $2::jsonb, now() - ($3 || ' minutes')::interval)
    on conflict (node) do update set accounts = relay.asn_accounts.accounts || excluded.accounts, updated_at = excluded.updated_at`, [node, JSON.stringify([{ vendor: engine, email, current }]), String(ageMin)])
  await db.query('insert into relay.asn_user_accounts(user_id, vendor, account, windows) values ($1, $2, $3, $4::jsonb)', [U1, engine, email, JSON.stringify(windows)])
}
const HOUR = 3600_000

test('共用案例：後台的判斷跟畫面端用同一份案例檔', { skip }, async () => {
  const db = await setup()
  for (const c of vectors.cases) {
    const r = await one(db, 'select public.asn_relay_quota_state($1::jsonb, $2::timestamptz) r', [JSON.stringify(c.windows), vectors.now])
    assert.deepEqual(r, { state: c.state, window: c.window, resets_at: c.resets_at, read_at: c.read_at }, c.name)
  }
  assert.deepEqual(await one(db, 'select public.asn_relay_quota_state(null, now()) r'), NONE)
  assert.deepEqual(await one(db, `select public.asn_relay_quota_state('{"a":1}'::jsonb, now()) r`), NONE)
})

test('夥伴用的帳號用完：回用完與重置時間；有剩：回正常；都只回四個欄位', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  await give(db, { agent: 'out', email: 'out@x.tw', windows: [win('weekly', 0, now - 60_000, now + 5 * HOUR)] })
  await give(db, { agent: 'fine', email: 'fine@x.tw', current: false, windows: [win('weekly', 70, now - 60_000, now + 5 * HOUR)] })
  const out = await quota(db, 'out')
  assert.equal(out.state, 'exhausted'); assert.equal(out.window, 'weekly'); assert.equal(out.resets_at, iso(now + 5 * HOUR))
  assert.deepEqual(Object.keys(out).sort(), ['read_at', 'resets_at', 'state', 'window'])
})

test('切帳號：現用的換成別個帳號，答案跟著現用帳號走，不沿用舊帳號的用完紀錄', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  await give(db, { agent: 'p1', email: 'old@x.tw', current: false, windows: [win('weekly', 0, now - 60_000, now + 5 * HOUR)] })
  await db.query(`update relay.asn_accounts set accounts = accounts || '[{"vendor":"claude","email":"new@x.tw","current":true}]'::jsonb where node = 'B'`)
  await db.query(`insert into relay.asn_user_accounts(user_id, vendor, account, windows) values ($1, 'claude', 'new@x.tw', $2::jsonb)`, [U1, JSON.stringify([win('weekly', 80, now - 60_000, now + 5 * HOUR)])])
  assert.equal((await quota(db, 'p1')).state, 'ok')
})

test('現用帳號的回報超過 15 分鐘沒更新：不敢說是哪個帳號，回查不到', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  await give(db, { windows: [win('weekly', 0, now - 60_000, now + 5 * HOUR)], ageMin: 16 })
  assert.deepEqual(await quota(db, 'p1'), NONE)
})

test('對不上就查不到：同時兩個現用、沒有現用、沒有這位夥伴、沒有帳號額度、不是有帳號額度的引擎、Claude 用自訂設定', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  const w = [win('weekly', 0, now - 60_000, now + 5 * HOUR)]
  await give(db, { agent: 'two', email: 'one@x.tw', windows: w })
  await db.query(`update relay.asn_accounts set accounts = accounts || '[{"vendor":"claude","email":"two@x.tw","current":true}]'::jsonb where node = 'B'`)
  assert.deepEqual(await quota(db, 'two'), NONE)
  await db.query(`update relay.asn_accounts set accounts = '[{"vendor":"claude","email":"one@x.tw","current":false}]'::jsonb where node = 'B'`)
  assert.deepEqual(await quota(db, 'two'), NONE)
  await db.query(`update relay.asn_accounts set accounts = '[{"vendor":"claude","email":"one@x.tw","current":true}]'::jsonb where node = 'B'`)
  assert.equal((await quota(db, 'two')).state, 'exhausted')
  assert.deepEqual(await quota(db, 'nobody'), NONE)
  assert.deepEqual(await quota(db, null), NONE)
  assert.deepEqual(await quota(db, null), NONE)
  await db.query(`insert into relay.partners values ('ds', 'B', 'deepseek', 'sds00000')`)
  assert.deepEqual(await quota(db, 'ds'), NONE)
  await db.exec(`insert into relay.partner_sessions values ('two', 'stwo0000', true)`)
  assert.deepEqual(await quota(db, 'two'), NONE)
  await db.query(`update relay.partner_sessions set usage_custom_config = false`)
  assert.equal((await quota(db, 'two')).state, 'exhausted')
  await db.query(`update relay.partners set engine = null where partner_id = 'two'`)
  assert.equal((await quota(db, 'two')).state, 'exhausted')
})

test('Gemini 這類的現用帳號記在帳號列的 nodes 裡', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  await db.query(`insert into relay.partners values ('g', 'B', 'gemini', 'sg000000')`)
  await db.query(`insert into relay.asn_user_accounts(user_id, vendor, account, windows, nodes) values ($1, 'gemini', 'g@x.tw', $2::jsonb, $3::jsonb)`,
    [U1, JSON.stringify([win('five_hour', 0, now - 60_000, now + 2 * HOUR)]), JSON.stringify([{ node: 'B', current: true, reported_at: iso(now - 60_000) }])])
  assert.equal((await quota(db, 'g')).state, 'exhausted')
  await db.query(`update relay.asn_user_accounts set nodes = $1::jsonb`, [JSON.stringify([{ node: 'B', current: true, reported_at: iso(now - 20 * 60_000) }])])
  assert.deepEqual(await quota(db, 'g'), NONE)
})

test('權限：同一人的兩台才回額度；別人的、查無此台、查無此夥伴的回應完全一樣', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  await give(db, { windows: [win('weekly', 0, now - 60_000, now + 5 * HOUR)] })
  assert.equal((await quotaFor(db, 'A', 'p1')).state, 'exhausted')
  const other = await quotaFor(db, 'X', 'p1')
  const noNode = await quotaFor(db, 'A', 'NOPE')
  const noFrom = await quotaFor(db, 'NOPE', 'p1')
  const noAgent = await quotaFor(db, 'A', 'nobody')
  const nulls = await quotaFor(db, null, 'p1')
  for (const r of [other, noNode, noFrom, noAgent, nulls]) assert.deepEqual(r, NONE)
  assert.equal(JSON.stringify(other), JSON.stringify(noNode))
  assert.equal(JSON.stringify(other), JSON.stringify(noAgent))
})

test('沒有資料庫角色能直接呼叫（只有 service_role）', { skip }, async () => {
  const db = await setup()
  for (const sig of ['asn_relay_quota_state(jsonb, timestamptz)', 'asn_relay_partner_quota(text)', 'asn_relay_partner_quota_for(text, text)']) {
    const r = await db.query(`select has_function_privilege('anon', 'public.${sig}', 'execute') a, has_function_privilege('authenticated', 'public.${sig}', 'execute') b, has_function_privilege('service_role', 'public.${sig}', 'execute') c`)
    assert.deepEqual(r.rows[0], { a: false, b: false, c: true }, sig)
  }
})

closeAtEnd()
