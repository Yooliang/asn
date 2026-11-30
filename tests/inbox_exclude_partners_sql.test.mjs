// 節點信箱照夥伴編號、信件編號排除（#2479 B8）：20261201100000_inbox_exclude_partners.sql
// 靜態：回復檔的函式逐字等於上一版；新簽章的權限；不動資料表與資料列。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈（含寄信當下記夥伴編號的 trigger），套到本張為止；「套用前」＝只套檔名小於本張的檔。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261201100000_inbox_exclude_partners.sql'
const PREV = '20261130300000_inbox_partner_id.sql'
const DIR = new URL('../supabase/migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../sql/rollback/${F.replace('.sql', '_down.sql')}`)
const FN = 'public.asn_relay_inbox'
const NEW_SIG = 'text, text[], text[], uuid[]'
const OLD_SIG = 'text, text[]'
const body = sql => {
  const s = sql.indexOf(`create or replace function ${FN}(`)
  assert.ok(s >= 0, FN)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 5) + 11)
}

test('靜態：回復檔的函式逐字＝上一版；兩邊都在交易內、先刪舊簽章（只寫型別）、重設權限；不動資料表與資料列', () => {
  assert.equal(files.filter(f => f.startsWith('20261201100000_')).length, 1, '版本號沒撞')
  const defines = files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function ${FN}(`))
  assert.equal(defines.at(-1), PREV, '本張之前最後一次定義')
  assert.equal(body(down), body(read(PREV)))
  for (const [sql, from, to] of [[mig, OLD_SIG, NEW_SIG], [down, NEW_SIG, OLD_SIG]]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    const drop = sql.indexOf(`drop function if exists ${FN}(${from});`)
    assert.ok(drop >= 0 && drop < sql.indexOf(`create or replace function ${FN}(`), '先刪舊簽章')
    assert.ok(sql.includes(`revoke all on function ${FN}(${to}) from public, anon, authenticated;`), 'revoke')
    assert.ok(sql.includes(`grant execute on function ${FN}(${to}) to service_role;`), 'grant')
    assert.match(body(sql).slice(0, body(sql).indexOf('$function$')), /security definer\s+set search_path to ''/i)
    assert.doesNotMatch(sql.replace(/^\s*--.*$/gm, ''), /(drop|create|alter|truncate) (table|column|index|policy|trigger)|delete from|insert into|grant [^;]*to (anon|authenticated|public)/i)
  }
  assert.match(body(mig), /relay\.mail_of_partner\(m\.to_node, m\.to_agent, m\.to_partner_id, x\.pid\)/, '歸屬只問共用判斷函式')
  assert.doesNotMatch(body(mig), /partner_resolve|current_name|partner_names/, '不另寫名字比對')
  assert.match(mig, /^-- 回復：supabase\/sql\/rollback\/20261201100000_inbox_exclude_partners_down\.sql/m)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const PC = 'wrk9b2', PH = 'phn1a1', OTHER = 'qqq3c4'
const P = n => `p_${String(n).padStart(20, '0')}`
const A = P(1), B = P(2), C = P(3), SENDER = P(4), FOREIGN = P(5), SIBLING = P(6), STRAY = P(7), MISSING = P(99)
const M = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`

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
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('${PC}', '30家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('${PH}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機', 'android'),
      ('${OTHER}', '別台', 'k4', 'bell-q', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows');`)
  return db
}

const partner = (db, id, node, title, tenant = T1) =>
  db.query(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ($1, $2, $3, $4)`, [id, tenant, node, title])
const retitle = (db, id, title) => db.query(`update relay.partners set current_name = $2 where partner_id = $1`, [id, title])
// 走真的 insert：收件夥伴編號由寄信 trigger 記上
const mail = (db, n, to_agent, { to = PC, from = PH, tenant = T1 } = {}) =>
  db.query(`insert into relay.messages(id, tenant_id, from_node, from_agent, to_node, to_agent, body, created_at)
    values ($1, $2, $3, 'sender', $4, $5, $6, timestamptz '2026-12-01 00:00:00Z' + make_interval(secs => $7))`,
    [M(n), tenant, from, to, to_agent, `信 ${n}`, n])
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const read4 = async (db, { titles = null, partners = null, ids = null, node = PC } = {}) =>
  (await one(db, `public.asn_relay_inbox($1, $2::text[], $3::text[], $4::uuid[])`, [node, titles, partners, ids])).map(m => m.id)
const state = async db => (await db.query(`select id, to_partner_id p, delivered_at is not null d, acked_at is not null a from relay.messages order by id`)).rows
const Ms = (...n) => n.map(M)

// 收信節點的夥伴 A（甲）、SIBLING（丙）；寄件夥伴在手機；別台節點（別的租戶）的 FOREIGN
async function seed(db) {
  await partner(db, SENDER, PH, 'sender')
  await partner(db, A, PC, '甲')
  await partner(db, SIBLING, PC, '丙')
  await partner(db, FOREIGN, OTHER, '甲', T2)
  await mail(db, 1, '甲')
  await mail(db, 2, '丙')
  await mail(db, 3, null)
  await mail(db, 4, '沒登記的視窗')
  await mail(db, 5, '甲', { to: OTHER, from: OTHER, tenant: T2 })
}

test('舊呼叫（只帶節點、帶視窗名排除、舊名轉呼叫）套用前後逐字相同；可確認的信不變', { skip }, async () => {
  const run = async db => {
    await seed(db)
    return {
      titled: await one(db, `public.asn_relay_inbox($1, $2::text[])`, [PC, ['甲']]),
      wrapTitled: await one(db, `public.irori_relay_inbox($1, $2::text[])`, [PC, ['甲', '丙']]),
      delivered: await state(db),
      plain: await one(db, `public.asn_relay_inbox($1)`, [PC]),
      nulls: await one(db, `public.asn_relay_inbox($1, null)`, [PC]),
      wrap: await one(db, `public.irori_relay_inbox($1)`, [PC]),
      state: await state(db),
    }
  }
  const before = await run(await boot(f => f < F))
  const after = await run(await boot())
  assert.deepEqual(before.titled.map(m => m.id), Ms(2, 3, 4), '套用前的視窗名排除真的有作用')
  assert.deepEqual(before.plain.map(m => m.id), Ms(1, 2, 3, 4))
  assert.deepEqual(after, before)
})

test('照夥伴編號排除：那位夥伴的信不回、不標送達；別位、沒指定收件人、認不出的照回', { skip }, async () => {
  const db = await boot()
  await seed(db)
  assert.deepEqual(await read4(db, { partners: [A] }), Ms(2, 3, 4))
  assert.deepEqual((await state(db)).map(s => [s.id, s.d, s.a]),
    [[M(1), false, false], [M(2), true, false], [M(3), true, false], [M(4), true, false], [M(5), false, false]])
  assert.deepEqual(await read4(db, { partners: [A, SIBLING] }), Ms(3, 4))
  assert.deepEqual(await read4(db, { partners: [] }), Ms(1, 2, 3, 4), '空清單＝不排除')
  assert.deepEqual(await read4(db), Ms(1, 2, 3, 4), '排除只影響那一次讀取')
})

test('照夥伴編號排除：改名後舊名信照信上記的編號排除，舊名的新主人不受影響', { skip }, async () => {
  const db = await boot()
  await seed(db)
  await retitle(db, A, '甲改名')
  await partner(db, B, PC, '甲')
  await mail(db, 6, '甲') // 記的是新主人 B
  await mail(db, 7, '甲改名')
  assert.deepEqual(await read4(db, { partners: [A] }), Ms(2, 3, 4, 6))
  assert.deepEqual(await read4(db, { partners: [B] }), Ms(1, 2, 3, 4, 7))
})

test('照夥伴編號排除：信上沒記收件夥伴的舊信，經共用判斷函式現查；查不到的照回', { skip }, async () => {
  const db = await boot()
  await partner(db, SENDER, PH, 'sender')
  await mail(db, 1, '晚認') // 寄信當下後台還不認得
  await mail(db, 2, '別的')
  await mail(db, 3, null)
  await partner(db, C, PC, '晚認')
  assert.deepEqual((await state(db)).map(s => s.p), [null, null, null])
  assert.deepEqual(await read4(db, { partners: [C] }), Ms(2, 3))
  assert.deepEqual((await state(db)).map(s => s.p), [null, null, null], '現查不回寫')
})

test('不屬於呼叫節點、租戶或不存在的編號略過，同一份清單裡認得的照常排除', { skip }, async () => {
  const db = await boot()
  await seed(db)
  // 信上記的是這些編號、收件節點是呼叫節點：只有歸屬核對能讓它照回
  const stamp = (n, id) => db.query(`update relay.messages set to_partner_id = $2 where id = $1`, [M(n), id])
  await partner(db, STRAY, PC, '別租戶的列', T2)
  await mail(db, 6, '甲')
  await mail(db, 7, '甲')
  await mail(db, 8, '甲')
  await stamp(6, SENDER)
  await stamp(7, FOREIGN)
  await stamp(8, STRAY)
  const all = Ms(1, 2, 3, 4, 6, 7, 8)
  for (const [label, id] of [['同租戶別台', SENDER], ['別台別租戶', FOREIGN], ['節點對、租戶不對', STRAY], ['不存在', MISSING], ['空字串', '']]) {
    assert.deepEqual(await read4(db, { partners: [id] }), all, label)
  }
  assert.deepEqual(await read4(db, { partners: [SENDER, FOREIGN, STRAY, MISSING, null, A] }), Ms(2, 3, 4, 6, 7, 8))
})

test('照信件編號排除：指定的信不回、不標送達；清單裡的空值、別台的信、不存在的編號不影響別的', { skip }, async () => {
  const db = await boot()
  await seed(db)
  assert.deepEqual(await read4(db, { ids: [M(3), M(4)] }), Ms(1, 2))
  assert.deepEqual((await state(db)).filter(s => s.d).map(s => s.id), Ms(1, 2))
  assert.deepEqual(await read4(db, { ids: [null, M(5), M(404), M(1)] }), Ms(2, 3, 4))
  assert.deepEqual(await read4(db, { ids: [null] }), Ms(1, 2, 3, 4))
  assert.deepEqual(await read4(db, { ids: [] }), Ms(1, 2, 3, 4))
  assert.deepEqual(await read4(db, { node: OTHER, ids: [M(1)] }), Ms(5))
})

test('三種排除一起給：符合任一種就不回；用參數名呼叫（relay 函式的叫法）可只帶新參數', { skip }, async () => {
  const db = await boot()
  await seed(db)
  assert.deepEqual(await read4(db, { titles: ['沒登記的視窗'], partners: [A], ids: [M(3)] }), Ms(2))
  const named = async (sql, args) => (await one(db, sql, args)).map(m => m.id)
  assert.deepEqual(await named(`public.asn_relay_inbox(p_node => $1, p_exclude_partners => $2::text[])`, [PC, [A]]), Ms(2, 3, 4))
  assert.deepEqual(await named(`public.asn_relay_inbox(p_node => $1, p_exclude_ids => $2::uuid[])`, [PC, [M(1)]]), Ms(2, 3, 4))
})

test('一頁被留著不回的信占滿時，排除後後面的信進得來（兩種排除各一次）', { skip }, async () => {
  const db = await boot()
  await partner(db, SENDER, PH, 'sender')
  await partner(db, A, PC, '甲')
  await partner(db, SIBLING, PC, '丙')
  for (let n = 1; n <= 55; n++) await mail(db, n, '甲')
  for (let n = 56; n <= 105; n++) await mail(db, n, '認不出的')
  await mail(db, 106, '丙')
  const first = await read4(db)
  assert.equal(first.length, 50)
  assert.ok(!first.includes(M(106)))
  const second = await read4(db, { partners: [A] })
  assert.deepEqual([second.length, second[0], second.at(-1)], [50, M(56), M(105)])
  assert.deepEqual(await read4(db, { partners: [A], ids: second }), Ms(106))
})

test('權限與簽章：只有一個簽章、只給 service_role', { skip }, async () => {
  const db = await boot()
  assert.equal((await db.query(`select count(*)::int c from pg_proc where proname = 'asn_relay_inbox'`)).rows[0].c, 1)
  for (const [role, want] of [['service_role', true], ['anon', false], ['authenticated', false]]) {
    const r = await db.query(`select has_function_privilege($1, $2, 'EXECUTE') p`, [role, `${FN}(${NEW_SIG})`])
    assert.equal(r.rows[0].p, want, role)
  }
})

test('回復檔實跑：回到上一版簽章、舊呼叫照常、新參數叫不動；migration 可再套回、重跑不出錯', { skip }, async () => {
  const db = await boot()
  await seed(db)
  await db.exec(down)
  const sigs = async () => (await db.query(`select pg_get_function_identity_arguments(oid) a from pg_proc where proname = 'asn_relay_inbox'`)).rows
  assert.equal((await sigs()).length, 1)
  assert.equal((await db.query(`select has_function_privilege('service_role', '${FN}(${OLD_SIG})', 'EXECUTE') p`)).rows[0].p, true)
  assert.deepEqual((await one(db, `public.irori_relay_inbox($1, $2::text[])`, [PC, ['甲']])).map(m => m.id), Ms(2, 3, 4))
  await assert.rejects(db.query(`select public.asn_relay_inbox(p_node => $1, p_exclude_partners => $2::text[])`, [PC, [A]]), /does not exist/)
  await db.exec(mig)
  await db.exec(mig)
  assert.equal((await sigs()).length, 1)
  assert.deepEqual(await read4(db, { partners: [A] }), Ms(2, 3, 4))
})

closeAtEnd()
