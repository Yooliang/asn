// #2729 升到 0.3.x 後手機名單只剩開著的夥伴：asn_relay_list 的離線列補上已關閉的夥伴：20261205140000_offline_partners_list.sql
// 背景：名單（relay.roster）每一輪整份重寫，關掉的視窗下一輪就消失，離線列只讀名單所以永遠看不到它們；夥伴資料（relay.partners）一直留著。
// 補列條件：名字不空、沒封存、greatest(last_active_at, updated_at) 在 30 天內、不在這台節點的名單裡；每台節點最多補最近 50 位。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止；「套用前」＝只套檔名小於本張的檔。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261205140000_offline_partners_list.sql'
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
const PREV = '20261205100000_usage_on_partner_sessions.sql' // 本張之前最後一次定義 asn_relay_list 的檔（#2708 用量列：名單帶 usage；本張以它為底，不能把 usage 洗掉）

test('靜態：回復檔改回去的函式逐字＝上一版；本張只改 asn_relay_list 這一支，不加欄、不刪資料、不開權限', () => {
  assert.equal(files.filter(f => f.startsWith('20261205140000_')).length, 1, '版本號沒撞')
  const defines = files.filter(f => f < F && read(f).toLowerCase().includes('create or replace function public.asn_relay_list('))
  assert.equal(defines.at(-1), PREV, 'asn_relay_list 本張之前最後一次定義')
  assert.equal(squash(body(down, 'public.asn_relay_list')), squash(body(read(PREV), 'public.asn_relay_list')))
  assert.notEqual(squash(body(mig, 'public.asn_relay_list')), squash(body(down, 'public.asn_relay_list')), '本張真的改了函式')
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    const heads = [...code(sql).matchAll(/create or replace function [\s\S]*?\bas \$function\$/gi)].map(m => m[0])
    assert.equal(heads.length, 1, '只動一支函式')
    assert.match(heads[0], /public\.asn_relay_list\(p_tenant uuid, p_include_web boolean DEFAULT false\)/i)
    assert.match(heads[0], /security definer\s+set search_path to ''/i)
    assert.doesNotMatch(code(sql), /drop table|drop column|truncate|alter table|create table|delete from|update relay|insert into|grant [^;]*to (anon|authenticated|public)/i)
    assert.match(code(sql), /revoke all on function public\.asn_relay_list\(uuid, boolean\) from public, anon, authenticated;/)
    assert.match(code(sql), /grant execute on function public\.asn_relay_list\(uuid, boolean\) to service_role;/)
  }
  assert.match(mig, /^-- 回復：supabase\/rollback\/20261205140000_offline_partners_list_down\.sql/m)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const PC = 'wrk9b2', PC2 = 'wrk9b3', OTHER = 'qqq3c4'
const P = n => `p_${String(n).padStart(20, '0')}`
// 舊格式的封存鍵（n:節點/名字，名字當鍵）：後台已不再認它當鍵，但資料庫裡還有這種舊列，名單函式要照舊擋掉；寫成固定字串，不在測試裡組鍵（#2479 守門）
const OLD_KEY_ARCHIVED = 'n:wrk9b2/封存舊鍵', OLD_KEY_NAMED_C = 'n:wrk9b2/丙'
const DAY = 86400e3
const ago = ms => new Date(Date.now() - ms).toISOString()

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
const win = (name, partner_id) => ({ name, status: 'idle', engine: 'claude', ...(partner_id ? { partner_id } : {}) })
const member = async (db, node = PC) => (await one(db, `public.asn_relay_list($1::uuid)`, [T1])).find(m => m.id === node)
const offlineOf = async (db, node = PC) => (await member(db, node)).offline_agents
const namesOf = list => list.map(a => a.name)
// 夥伴資料：n＝編號、name＝名字（null＝沒名字）、active／updated＝距今多久（毫秒）或固定時間字串（兩個資料庫要逐字比時用）；null＝沒有／用預設現在
const at = v => (v == null ? null : typeof v === 'string' ? v : ago(v))
const partner = (db, n, name, { node = PC, tenant = T1, engine = 'claude', model = null, active = null, updated = null } = {}) =>
  db.query(`insert into relay.partners(partner_id, tenant_id, node, current_name, engine, model, last_active_at, updated_at)
            values ($1, $2, $3, $4, $5, $6, $7::timestamptz, coalesce($8::timestamptz, now()))`,
    [P(n), tenant, node, name, engine, model, at(active), at(updated)])
// 名單裡的視窗改成「很久以前才看到」（固定時間，兩個資料庫逐字可比）
const stale = (db, name, at, node = PC) => db.query(`update relay.roster set seen_at = $1::timestamptz where node = $2 and name = $3`, [at, node, name])

test('實跑：名單 9 列在線、夥伴資料另有 5 位已關——離線列補上這 5 位（帶編號、名字、引擎、最後活動），在線的不重複', { skip }, async () => {
  const db = await boot()
  await roster(db, Array.from({ length: 9 }, (_, i) => win(`在線${i + 1}`, P(100 + i))))
  for (let i = 0; i < 9; i++) await partner(db, 100 + i, `在線${i + 1}`, { active: 60e3 })
  for (let i = 0; i < 5; i++) await partner(db, 200 + i, `已關${i + 1}`, { engine: i === 0 ? 'codex' : 'claude', model: i === 0 ? 'm1' : null, active: (i + 1) * DAY })
  const m = await member(db)
  assert.equal(m.agents.length, 9)
  const off = m.offline_agents
  assert.deepEqual(namesOf(off), ['已關1', '已關2', '已關3', '已關4', '已關5'])
  assert.deepEqual(off.map(a => a.partner_id), [P(200), P(201), P(202), P(203), P(204)])
  for (const a of off) { assert.equal(a.online, false); assert.equal(a.status, 'offline'); assert.equal(a.archived, false); assert.equal(a.kind, 'window'); assert.ok(a.last_active_at, '帶最後活動時間'); assert.ok(a.last_seen_at) }
  assert.equal(off[0].engine, 'codex'); assert.equal(off[0].model, 'm1'); assert.equal(off[1].engine, 'claude')
  // 在線的 9 位不在離線列、編號也不重複
  const ids = [...m.agents, ...off].map(a => a.partner_id)
  assert.equal(new Set(ids).size, ids.length, '沒有重複的夥伴編號')
})

test('實跑：名字是空的不補；已封存（用編號、或舊格式節點/名字的鍵）不補；超過 30 天沒動不補；別台、別帳號的不補', { skip }, async () => {
  const db = await boot()
  await partner(db, 1, '正常', { active: 2 * DAY })
  await partner(db, 2, null, { active: 1 * DAY })                         // 名字空
  await partner(db, 3, '封存編號', { active: 1 * DAY })
  await partner(db, 4, '封存舊鍵', { active: 1 * DAY })
  await partner(db, 5, '太久了', { active: 40 * DAY, updated: 40 * DAY })  // 兩個時間都超過 30 天
  await partner(db, 6, '別台', { node: PC2, active: 1 * DAY })             // 別台同帳號：只出現在那台的離線列
  await partner(db, 7, '別帳號', { node: OTHER, tenant: T2, active: 1 * DAY })
  await db.query(`insert into relay.partner_archives(tenant_id, key, node, name, archived_by) values ($1, $2, $3, '封存編號', $3)`, [T1, P(3), PC])
  await db.query(`insert into relay.partner_archives(tenant_id, key, node, name, archived_by) values ($1, $2, $3, '封存舊鍵', $3)`, [T1, OLD_KEY_ARCHIVED, PC])
  assert.deepEqual(namesOf(await offlineOf(db)), ['正常'])
  assert.deepEqual(namesOf(await offlineOf(db, PC2)), ['別台'])
  const all = await one(db, `public.asn_relay_list($1::uuid)`, [T1])
  assert.equal(all.some(x => x.id === OTHER), false, '別帳號的節點不在這個帳號的名單裡')
})

test('實跑：「近 30 天」看 greatest(最後活動, 更新時間)——沒有最後活動就看更新時間；最後活動舊但剛更新過也算近', { skip }, async () => {
  const db = await boot()
  await partner(db, 1, '只有更新', { active: null, updated: 3 * DAY })
  await partner(db, 2, '更新太舊', { active: null, updated: 35 * DAY })
  await partner(db, 3, '活動舊更新新', { active: 50 * DAY, updated: 1 * DAY })
  await partner(db, 4, '活動新更新舊', { active: 1 * DAY, updated: 50 * DAY })
  assert.deepEqual(namesOf(await offlineOf(db)).sort(), ['只有更新', '活動新更新舊', '活動舊更新新'].sort())
})

test('實跑：名單裡已經有的夥伴不重複補——名單離線列、名字對得上、宣告的編號對得上都算已在；名單那一列照舊出現一次', { skip }, async () => {
  const db = await boot()
  await partner(db, 1, '離線名單列', { active: 2 * DAY })        // 名字認得到：名單離線列（來源一）
  await partner(db, 2, '舊名字', { active: 2 * DAY })             // 名單裡用宣告的編號、名字不同
  await partner(db, 3, '沒進名單', { active: 2 * DAY })           // 真的只有夥伴資料
  await roster(db, [win('離線名單列'), win('宣告名', P(2))])
  const T = ago(3600e3)
  await stale(db, '離線名單列', T); await stale(db, '宣告名', T)
  const off = await offlineOf(db)
  assert.deepEqual(namesOf(off).sort(), ['宣告名', '沒進名單', '離線名單列'].sort())
  assert.equal(off.filter(a => a.partner_id === P(1)).length, 1)
  assert.equal(off.filter(a => a.partner_id === P(2)).length, 1)
  assert.equal(off.find(a => a.partner_id === P(3)).name, '沒進名單')
})

test('實跑：每台節點最多補最近 50 位（新到舊）；在線列不受上限影響；名單來源的離線列也不被它擠掉', { skip }, async () => {
  const db = await boot()
  await roster(db, [win('在線', P(900)), win('名單離線', P(901))])
  await partner(db, 900, '在線', { active: 1e3 }); await partner(db, 901, '名單離線', { active: 1e3 })
  await stale(db, '名單離線', ago(3600e3))
  // 編號越大越舊；更新時間跟著最後活動（關掉的夥伴沒有人再動它），不然剛建立的列更新時間都是現在、排序就看插入順序
  for (let i = 1; i <= 55; i++) await partner(db, i, `已關${String(i).padStart(2, '0')}`, { active: i * 3600e3, updated: i * 3600e3 })
  const m = await member(db)
  assert.equal(m.agents.length, 1, '在線列只有在線那一位')
  assert.equal(m.offline_agents.length, 51, '名單離線 1 ＋ 補列 50')
  const filled = m.offline_agents.filter(a => a.name.startsWith('已關'))
  assert.equal(filled.length, 50)
  assert.deepEqual(namesOf(filled).sort()[0], '已關01')
  assert.ok(namesOf(filled).includes('已關50') && !namesOf(filled).includes('已關51'), '留下最近的 50 位，最舊的 5 位被省略')
  assert.ok(namesOf(m.offline_agents).includes('名單離線'))
})

test('實跑：沒有夥伴資料可補時，整支名單函式的回傳與套用前逐字相同（名單離線列的條件、欄位、順序都沒動）', { skip }, async () => {
  const [now, before] = [await boot(), await boot(f => f < F)]
  // 兩個資料庫的時間要逐字相同：先算好固定時間字串再灌進去
  const [seen, act1, act2] = [ago(3600e3), ago(60e3), ago(2 * DAY)]
  for (const db of [now, before]) {
    await partner(db, 1, '甲', { active: act1, updated: act1 }); await partner(db, 2, '乙', { active: act2, updated: act2 })
    await roster(db, [win('甲', P(1)), win('乙', P(2)), { name: '丙', status: 'busy', cwd_label: '工作', model: 'm1', engine: 'claude' }, win('丁', P(4))])
    await stale(db, '乙', seen); await stale(db, '丙', seen); await stale(db, '丁', seen)
    await db.query(`insert into relay.partner_archives(tenant_id, key, node, name, archived_by) values ($1, $2, $3, '丙', $3)`, [T1, OLD_KEY_NAMED_C, PC])
  }
  const [a, b] = [await member(now), await member(before)]
  assert.deepEqual(namesOf(a.offline_agents).sort(), ['丁', '丙', '乙'].sort())
  assert.deepEqual(a.offline_agents, b.offline_agents)
  assert.deepEqual(a.agents, b.agents)
  assert.ok(a.offline_agents.length >= 3, '名單離線列真的有資料可比')
})

// 用量（#2708）：夥伴的目前視窗那一列要有 usage_at 才有用量；夥伴資料的 current_session 要對上
const withUsage = async (db, n, session, { total = 1_000, cache = 5_000 } = {}) => {
  await db.query(`update relay.partners set current_session = $2 where partner_id = $1`, [P(n), session])
  await db.query(`insert into relay.partner_sessions(partner_id, session_id, usage_new, usage_out, usage_cache_read, usage_sub, usage_compact, usage_node, usage_at, usage_seen_at)
                  values ($1, $2, $3, 0, $4, 0, 2, $5, now(), now())`, [P(n), session, total, cache, PC])
}

test('實跑：補的已關夥伴也帶用量（usage，與名單離線列同一格式）；沒有用量就沒有 usage 鍵；名單離線列原有的 usage 沒被洗掉', { skip }, async () => {
  const db = await boot()
  await partner(db, 1, '補列有用量', { active: 1 * DAY }); await partner(db, 2, '補列沒用量', { active: 1 * DAY }); await partner(db, 3, '名單離線有用量', { active: 1 * DAY })
  await withUsage(db, 1, 'sess_fillabcd', { total: 120_000, cache: 7_000 })
  await withUsage(db, 3, 'sess_rosterab', { total: 90_000, cache: 1_000 })
  await roster(db, [win('名單離線有用量', P(3))]); await stale(db, '名單離線有用量', ago(3600e3))
  const off = await offlineOf(db)
  const byId = Object.fromEntries(off.map(a => [a.partner_id, a]))
  assert.deepEqual(Object.keys(byId).sort(), [P(1), P(2), P(3)].sort())
  assert.deepEqual([byId[P(1)].usage.here, byId[P(1)].usage.cache_read, byId[P(1)].usage.compact, byId[P(1)].usage.total, byId[P(1)].usage.before], [120_000, 7_000, 2, 120_000, 0])
  assert.equal('usage' in byId[P(2)], false, '沒有用量資料就不帶 usage 鍵（與名單離線列一樣）')
  assert.equal(byId[P(3)].usage.total, 90_000, '名單離線列的用量照舊')
  assert.deepEqual(Object.keys(byId[P(1)]).sort(), Object.keys(byId[P(3)]).sort(), '補列與名單離線列的鍵一模一樣')
})

test('實跑：套回復檔——補的已關夥伴不再出現，名單來源的離線列照舊；沒有資料被改', { skip }, async () => {
  const db = await boot()
  await partner(db, 1, '已關', { active: 1 * DAY }); await partner(db, 2, '名單離線', { active: 1 * DAY })
  await roster(db, [win('名單離線', P(2))]); await stale(db, '名單離線', ago(3600e3))
  assert.deepEqual(namesOf(await offlineOf(db)).sort(), ['名單離線', '已關'].sort())
  const before = (await rows(db, `select count(*)::int c from relay.partners`))[0].c
  await db.exec(down)
  assert.deepEqual(namesOf(await offlineOf(db)), ['名單離線'])
  assert.equal((await rows(db, `select count(*)::int c from relay.partners`))[0].c, before)
})
