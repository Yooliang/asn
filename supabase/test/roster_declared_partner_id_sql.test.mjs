// #2479「看終端」的後台配合：名單存電腦宣告的夥伴編號，名單函式在名字認不到人時退回宣告值：20261204120000_roster_declared_partner_id.sql
// relay.roster 多一欄 declared_partner_id（電腦宣告的原值；格式對、整批只宣告一次才存）。原本的 partner_id 欄仍只由資料庫依名字算，
// 它的 trigger（roster_fill_partner、重算）不碰宣告值，所以名字認不到人時不會把宣告蓋成空。
// asn_relay_list：名字認得到夥伴就照舊；認不到時退回宣告值（宣告的編號是這台節點的夥伴就帶它的最後活動、頭像、封存；
// 還沒有夥伴資料就只回編號；是別台、別帳號的夥伴編號一律不回）。舊版電腦不帶宣告，整支行為與套用前相同。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止；「套用前」＝只套檔名小於本張的檔。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261204120000_roster_declared_partner_id.sql'
const DIR = new URL('../migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()

const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const squash = s => code(s).replace(/\s+/g, ' ').trim().toLowerCase() // 整行註解不算
// 本張改寫的函式 → 本張之前最後一次定義它的檔
const PREVIOUS = {
  'public.asn_relay_roster': '20261130100000_report_roster_mirror.sql',
  'public.asn_relay_list': '20261130500000_roster_partner_id.sql',
}

test('靜態：回復檔改回去的兩支函式逐字＝上一版；本張只多宣告欄那幾處；roster 的兩個 trigger 沒被改', () => {
  assert.equal(files.filter(f => f.startsWith('20261204120000_')).length, 1, '版本號沒撞')
  for (const [name, file] of Object.entries(PREVIOUS)) {
    const defines = files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function ${name}(`))
    assert.equal(defines.at(-1), file, `${name} 本張之前最後一次定義`)
    assert.equal(squash(body(down, name)), squash(body(read(file), name)), name)
  }
  const roster = squash(body(mig, 'public.asn_relay_roster'))
  const stripped = roster
    .replace(', declared_partner_id)', ')')
    .replace(/, case when jsonb_typeof\(a\.v->'partner_id'\) = 'string'.*? then a\.v->>'partner_id' end from jsonb_array_elements/, ' from jsonb_array_elements')
  assert.equal(stripped, squash(body(read(PREVIOUS['public.asn_relay_roster']), 'public.asn_relay_roster')))
  const list = squash(body(mig, 'public.asn_relay_list'))
  const listPrev = squash(body(read(PREVIOUS['public.asn_relay_list']), 'public.asn_relay_list'))
  const back = list
    .replaceAll("coalesce(pt.partner_id, case when not exists (select 1 from relay.partners x where x.partner_id = r.declared_partner_id) then r.declared_partner_id end)", 'pt.partner_id')
    .replaceAll('relay.partner_resolve(r.node, r.name, true), r.declared_partner_id))', 'relay.partner_resolve(r.node, r.name, true)))')
  assert.equal(back, listPrev)
  assert.doesNotMatch(code(mig), /roster_fill_partner|roster_refresh_partners|create trigger/i, '名單的 trigger 一個字都不碰')
})

test('靜態：兩邊都在交易內；函式都是 security definer 加空 search_path；結構只加一欄、不刪列不轉換', () => {
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  const heads = [...code(mig).matchAll(/create or replace function [\s\S]*?\bas \$function\$/gi)].map(m => m[0])
  assert.equal(heads.length, 2)
  for (const h of heads) assert.match(h, /security definer\s+set search_path to ''/i, h)
  assert.doesNotMatch(code(mig), /drop table|drop column|truncate|primary key|grant [^;]*to (anon|authenticated|public)/i)
  assert.deepEqual([...code(mig).matchAll(/^alter table (\S+) add column if not exists (\w+ \w+);$/gm)].map(m => `${m[1]} ${m[2]}`), ['relay.roster declared_partner_id text'])
  assert.match(mig, /^-- 回復：supabase\/rollback\/20261204120000_roster_declared_partner_id_down\.sql/m)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 ='11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const PC = 'wrk9b2', PC2 = 'wrk9b3', OTHER = 'qqq3c4'
const P = n => `p_${String(n).padStart(20, '0')}`

async function boot(include = f => f <= F) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`)
  for (const f of files.filter(include)) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '財務員');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster) values
      ('${PC}', '30家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true),
      ('${PC2}', '辦公室', 'k2', 'bell-pc2', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true),
      ('${OTHER}', '別台', 'k4', 'bell-q', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows', true);`)
  return db
}
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const rows = async (db, sql, args) => (await db.query(sql, args)).rows
const roster = (db, agents, node = PC) => one(db, `public.asn_relay_roster($1, $2::jsonb)`, [node, JSON.stringify(agents)])
const declared = async db => Object.fromEntries((await rows(db, `select name, declared_partner_id d from relay.roster where node = $1`, [PC])).map(r => [r.name, r.d]))
const win = (name, partner_id) => ({ name, status: 'idle', engine: 'claude', ...(partner_id ? { partner_id } : {}) })
const member = async (db, node = PC) => (await one(db, `public.asn_relay_list($1::uuid)`, [T1])).find(m => m.id === node)
const idsOf = async (db, node = PC) => {
  const m = await member(db, node)
  return Object.fromEntries([...m.agents, ...m.offline_agents].map(a => [a.name, a.partner_id ?? null]))
}
const partner = (db, id, node, name, tenant = T1) => db.query(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ($1, $2, $3, $4)`, [id, tenant, node, name])

test('實跑：名單多存電腦宣告的編號——格式對且整批只宣告一次才存；沒帶、格式不對、重複宣告都是空', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await rows(db, `select data_type, is_nullable, column_default from information_schema.columns where table_schema = 'relay' and table_name = 'roster' and column_name = 'declared_partner_id'`),
    [{ data_type: 'text', is_nullable: 'YES', column_default: null }])
  const r = await roster(db, [win('甲', P(1)), win('乙'), win('丙', 't_abc123'), win('丁', P(4).toUpperCase()), win('戊', P(5)), win('己', P(5)), win('庚', `${P(7)}0`)])
  assert.equal(r.count, 7)
  assert.deepEqual(await declared(db), { 甲: P(1), 乙: null, 丙: null, 丁: null, 戊: null, 己: null, 庚: null })
})

test('實跑：舊版電腦（不帶宣告）整批行為與套用前相同——名單列、回傳值、名單函式的視窗清單逐字一樣', { skip }, async () => {
  const [now, before] = [await boot(), await boot(f => f < F)]
  const batch = [win('甲'), { name: '乙', status: 'busy', cwd_label: '工作', model: 'm1', hidden: true }, win('甲')]
  const cols = `name, status, cwd_label, engine, detail, context_pct, mod_loaded, kind, receivable, model, hidden, elevated`
  for (const db of [now, before]) await partner(db, P(9), PC, '乙')
  const [a, b] = [await roster(now, batch), await roster(before, batch)]
  assert.deepEqual(a, b)
  assert.deepEqual(await rows(now, `select ${cols} from relay.roster order by name`), await rows(before, `select ${cols} from relay.roster order by name`))
  assert.deepEqual((await member(now)).agents, (await member(before)).agents)
  assert.equal((await idsOf(now))['乙'], P(9))
})

test('實跑：名字認不到夥伴時，編號欄（依名字算）是空的、宣告值還在；之後夥伴資料新增、改名重算也不碰宣告值', { skip }, async () => {
  const db = await boot()
  await roster(db, [win('甲', P(1))])
  assert.deepEqual(await rows(db, `select partner_id, declared_partner_id d from relay.roster`), [{ partner_id: null, d: P(1) }])
  await partner(db, P(2), PC, '甲') // 之後名字認得到別位：重算 trigger 會更新 partner_id
  assert.deepEqual(await rows(db, `select partner_id, declared_partner_id d from relay.roster`), [{ partner_id: P(2), d: P(1) }])
  await db.query(`update relay.partners set current_name = '甲改' where partner_id = $1`, [P(2)])
  assert.deepEqual(await rows(db, `select partner_id, declared_partner_id d from relay.roster`), [{ partner_id: null, d: P(1) }])
})

test('實跑：名單函式在名字認不到人時退回宣告值（含離線列）；沒有宣告照舊是空', { skip }, async () => {
  const db = await boot()
  await roster(db, [win('甲', P(1)), win('乙'), win('丙', P(3))])
  await db.query(`update relay.roster set seen_at = now() - interval '1 hour' where name = '丙'`)
  assert.deepEqual(await idsOf(db), { 甲: P(1), 乙: null, 丙: P(3) })
})

test('實跑：宣告的是別台、別帳號的夥伴編號一律不回；是這台節點的夥伴就帶它的最後活動、頭像與封存旗標', { skip }, async () => {
  const db = await boot()
  await partner(db, P(2), OTHER, '別人的', T2); await partner(db, P(3), PC2, '同帳號別台')
  await partner(db, P(4), PC, '舊名')
  await db.query(`update relay.partners set last_active_at = '2026-12-01T00:00:00Z' where partner_id = $1`, [P(4)])
  await db.query(`insert into relay.partner_archives(tenant_id, key, node, name, archived_by) values ($1, $2, $3, '舊名', $3)`, [T1, P(4), PC])
  await roster(db, [win('甲', P(2)), win('乙', P(3)), win('新名', P(4))])
  assert.deepEqual(await idsOf(db), { 甲: null, 乙: null, 新名: P(4) })
  const w = (await member(db)).agents.find(a => a.partner_id === P(4))
  assert.equal(w.partner_id, P(4))
  assert.equal(w.archived, true)
  assert.ok(w.last_active_at, '宣告的編號是這台的夥伴：帶它的最後活動時間')
})

test('實跑：名字認得到夥伴時照舊用名字認到的那位，宣告只是名字認不到時的退路', { skip }, async () => {
  const db = await boot()
  await partner(db, P(2), PC, '甲')
  await roster(db, [win('甲', P(1))])
  assert.deepEqual(await idsOf(db), { 甲: P(2) })
})

test('實跑：套回復檔——宣告值不再存也不再回，欄位與已存的宣告值保留；名單函式回到名字認人', { skip }, async () => {
  const db = await boot()
  await roster(db, [win('甲', P(1))])
  await db.exec(down)
  assert.deepEqual(await idsOf(db), { 甲: null })
  await roster(db, [win('乙', P(2))])
  assert.deepEqual(await declared(db), { 乙: null })
  await db.query(`update relay.roster set declared_partner_id = $1 where name = '乙'`, [P(2)])
  assert.deepEqual(await idsOf(db), { 乙: null }, '舊函式不讀宣告欄')
})

test('實跑：回報匯流排鏡寫的名單內容沒有多出宣告的編號（規格列沒有這一欄）', { skip }, async () => {
  const db = await boot()
  await roster(db, [win('甲', P(1))])
  const payload = JSON.stringify((await rows(db, `select payload from relay.reports where node = $1 and kind = 'roster'`, [PC]))[0].payload)
  assert.ok(payload.includes('甲'))
  assert.doesNotMatch(payload, /partner_id|p_0000/)
})
