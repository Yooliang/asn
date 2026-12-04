// #2479 B5 已讀同步、帳號釘選、封存接受夥伴編號（p_）鍵：20261204100000_read_sync_partner_key.sql
// 已讀鍵本來就是任意字串（3～140 字）。本張只加一條：p_ 開頭的鍵必須就是夥伴編號（p_ 加 20 個小寫十六進位字元），其餘 p_ 開頭的字串當壞鍵丟掉。
// 名字鍵（n:節點/名字）、群組鍵（g:群組代號）照舊可用，已存的舊列不轉不刪。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261204100000_read_sync_partner_key.sql'
const DIR = new URL('../migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()

const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PREV = '20261129600000_read_sync_drop_bad_mark.sql'
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const squash = s => s.replace(/\s+/g, ' ').trim().toLowerCase()

test('靜態：只換 asn_relay_read_sync 一支、不動資料表；與上一版只差一條 p_ 判斷；回復檔的函式逐字＝上一版；版本號不撞且最新', () => {
  assert.equal(files.filter(f => f.startsWith('20261204100000_')).length, 1, '版本號沒撞')
  assert.ok(files.indexOf(F) > files.indexOf(PREV))
  const c = code(mig)
  assert.equal((c.match(/create or replace function/gi) ?? []).length, 1)
  assert.doesNotMatch(c, /drop table|drop column|alter table|truncate|drop function|create table|delete from relay\.(?!read_marks)/i)
  assert.doesNotMatch(c, /grant [^;]*to (anon|authenticated|public)/)
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  const [now, prev] = [body(mig, 'public.asn_relay_read_sync'), body(read(PREV), 'public.asn_relay_read_sync')]
  const extra = "when (m->>'key') ~ '^p_' and (m->>'key') !~ '^p_[0-9a-f]{20}$' then 'bad_key'"
  assert.ok(squash(now).includes(squash(extra)))
  assert.equal(squash(now.replace(extra, '').replace(/-- #2479 B5[^\n]*\n/, '')), squash(prev))
  assert.equal(squash(body(down, 'public.asn_relay_read_sync')), squash(body(read(PREV), 'public.asn_relay_read_sync')))
  assert.match(mig, /^-- 回復：supabase\/rollback\/20261204100000_read_sync_partner_key_down\.sql/m)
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
const sync = (db, marks, user = U1, node = PC) => one(db, `public.asn_relay_read_sync($1, $2::uuid, $3::jsonb)`, [node, user, JSON.stringify(marks)])
const stored = async db => Object.fromEntries((await rows(db, `select key, floor(extract(epoch from read_at) * 1000)::bigint::text ms from relay.read_marks order by key`)).map(r => [r.key, Number(r.ms)]))

test('實跑：p_ 開頭但不是夥伴編號格式的鍵丟掉（bad_key），好的照收；舊版整個收進去', { skip }, async () => {
  const bad = ['p_short', 'p_0123456789ABCDEF0123', 'p_0123456789abcdef012', 'p_0123456789abcdef01234', 'p_0123456789abcdef01zz', 'p_', 'p_ 0123456789abcdef012']
  const marks = [...bad.map((key, i) => ({ key, at: 1000 + i })), { key: P(1), at: 5000 }, { key: 'n:wrk9b2/小乙', at: 2000 }]
  const db = await boot()
  const r = await sync(db, marks)
  assert.equal(r.ok, true)
  assert.equal(r.dropped, bad.length)
  assert.deepEqual(r.dropped_reasons, bad.map(() => 'bad_key'))
  assert.deepEqual(await stored(db), { [P(1)]: 5000, 'n:wrk9b2/小乙': 2000 })
  assert.deepEqual(Object.keys(r.marks).sort(), [P(1), 'n:wrk9b2/小乙'].sort())
})

test('實跑：名字鍵、群組鍵、節點層級鍵照舊可用，名字長得像夥伴編號也只是名字鍵；沒有任何壞鍵時回應沒有 dropped', { skip }, async () => {
  const marks = [
    { key: 'n:wrk9b2/小乙', at: 1000 },
    { key: `n:wrk9b2/${P(7)}`, at: 2000 }, // 夥伴的「名字」剛好長得像別人的編號：它是名字鍵，不是編號
    { key: 'n:wrk9b2/', at: 3000 },
    { key: 'g:room-1', at: 4000 },
    { key: P(7), at: 5000 },
  ]
  const db = await boot()
  const r = await sync(db, marks)
  assert.equal('dropped' in r, false)
  const got = await stored(db)
  assert.equal(got[`n:wrk9b2/${P(7)}`], 2000, '名字鍵與同字串的編號鍵是兩把鍵')
  assert.equal(got[P(7)], 5000)
  assert.equal(Object.keys(got).length, 5)
})

test('實跑：同名兩位夥伴的已讀位置各自一把鍵、互不影響；只往前不往後照舊', { skip }, async () => {
  const db = await boot()
  // 兩台電腦各有一位叫「小乙」的夥伴：舊的名字鍵 n:節點/名字 只有每台各一把；新的編號鍵一人一把
  await sync(db, [{ key: P(1), at: 9000 }, { key: P(2), at: 4000 }, { key: 'n:wrk9b2/小乙', at: 7000 }, { key: 'n:wrk9b3/小乙', at: 3000 }])
  const r = await sync(db, [{ key: P(2), at: 6000 }, { key: P(1), at: 100 }])
  assert.equal(r.marks[P(1)], 9000, '一位晚送舊的位置不會把它倒退')
  assert.equal(r.marks[P(2)], 6000, '另一位往前走不影響第一位')
  assert.equal(r.marks['n:wrk9b2/小乙'], 7000, '已存的名字鍵舊列不轉不刪')
  assert.equal(r.marks['n:wrk9b3/小乙'], 3000)
})

test('實跑：套回復檔回到舊行為——格式不對的 p_ 鍵又被收下，已存的列不動', { skip }, async () => {
  const db = await boot()
  await sync(db, [{ key: P(1), at: 100 }])
  await db.exec(down)
  const r = await sync(db, [{ key: 'p_short_key', at: 200 }, { key: P(1), at: 300 }])
  assert.equal('dropped' in r, false)
  assert.deepEqual(await stored(db), { p_short_key: 200, [P(1)]: 300 })
})

test('實跑：別的帳號看不到我的已讀位置（鍵是夥伴編號也一樣）；沒簽章照舊拒絕', { skip }, async () => {
  const db = await boot()
  await sync(db, [{ key: P(1), at: 9000 }])
  assert.deepEqual((await sync(db, [], U2, OTHER)).marks, {})
  assert.equal((await sync(db, [{ key: P(1), at: 1 }], U2, PC)).error, 'forbidden')
})

test('實跑：帳號釘選收編號鍵與名字鍵（節點/代號、節點/名字），同名兩位各釘各的、取消一位不影響另一位', { skip }, async () => {
  const db = await boot()
  const put = pins => one(db, `public.asn_account_chat_pins($1::uuid, $2::jsonb)`, [U1, JSON.stringify(pins)])
  const a = `${PC}/${P(1)}`, b = `${PC2}/${P(2)}`, legacy = `${PC}/小乙`
  const r1 = await put({ pins: [{ id: a, at: 1000 }, { id: b, at: 1001 }, { id: legacy, at: 1002 }], unpinned: [], rev: 1 })
  assert.deepEqual(r1.pins.pins.map(p => p.id), [a, b, legacy])
  await new Promise(res => setTimeout(res, 2100)) // 同帳號 2 秒冷卻
  const r2 = await put({ pins: [{ id: b, at: 1001 }, { id: legacy, at: 1002 }], unpinned: [{ id: a, at: 2000 }], rev: 2 })
  assert.deepEqual(r2.pins.pins.map(p => p.id), [b, legacy])
  assert.deepEqual(r2.pins.unpinned.map(p => p.id), [a])
})

test('實跑：封存收夥伴編號當鍵，名單只標對那一位；同名的另一位不受影響；取消封存只刪那一把鍵', { skip }, async () => {
  const db = await boot()
  const sql = (q, a) => db.query(q, a)
  await sql(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ($1, $2, $3, '小乙'), ($4, $2, $5, '小乙')`, [P(1), T1, PC, P(2), PC2])
  await sql(`insert into relay.roster(node, name, engine) values ($1, '小乙', 'claude'), ($2, '小乙', 'claude')`, [PC, PC2])
  await sql(`update relay.roster set seen_at = now()`)
  const arch = (id, node, archived) => one(db, `public.asn_relay_partner_archive($1, $2::uuid, $3, null, $4, $5)`, [PC, U1, node, id, archived])
  assert.equal((await arch(P(1), PC, true)).ok, true)
  assert.deepEqual((await rows(db, `select key from relay.partner_archives`)).map(r => r.key), [P(1)])
  const list = await one(db, `public.asn_relay_list($1::uuid)`, [T1])
  const flags = Object.fromEntries(list.filter(n => [PC, PC2].includes(n.id)).map(n => [n.id, n.agents[0].archived]))
  assert.deepEqual(flags, { [PC]: true, [PC2]: false })
  assert.equal((await arch(P(1), PC, false)).archived, false)
  assert.deepEqual(await rows(db, `select key from relay.partner_archives`), [])
})
