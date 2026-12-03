// #2479 夥伴編號改由電腦發：20261201100000_partner_sync_client_ids.sql
// 靜態：回復檔的兩支函式逐字等於上一版；只加一欄一索引；簽章與屬性不變。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261201100000_partner_sync_client_ids.sql'
const DIR = new URL('../supabase/migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../sql/rollback/${F.replace('.sql', '_down.sql')}`)
const SYNC = ['asn_relay_partner_sync_core', '20261130800000_partner_sync_seq_states.sql']
const SUCCEED = ['asn_relay_partner_succeed', '20261123120000_online_window.sql']
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function public.${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')

test('靜態：版本號沒撞；換兩支函式、只加一欄一索引；回復檔逐字＝上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261201100000_')).length, 1)
  for (const [name, previous] of [SYNC, SUCCEED]) {
    const defines = files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function public.${name}(`))
    assert.equal(defines.at(-1), previous, `${name} 本張之前最後一次定義`)
    assert.equal(body(down, name), body(read(previous), name), name)
    const head = sql => body(sql, name).split(/as \$function\$/i)[0]
    assert.equal(head(mig), head(read(previous)), `${name} 簽章與屬性同上一版`)
  }
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.equal(code(sql).match(/create or replace function/gi).length, 2)
    assert.doesNotMatch(code(sql), /drop |truncate|grant |revoke /i)
  }
  assert.deepEqual(code(mig).match(/^(alter table|create (unique )?index).*$/gim), [
    'alter table relay.partner_handovers add column if not exists replaced_id text;',
    'create index if not exists partner_handovers_replaced_idx on relay.partner_handovers (replaced_id) where replaced_id is not null;',
  ])
  assert.doesNotMatch(code(down), /alter table|create (unique )?index/i, '欄位與索引保留')
  assert.match(mig, /^-- 回復：supabase\/sql\/rollback\/20261201100000_partner_sync_client_ids_down\.sql/m)
})

test('靜態：同步函式不再讀序號與去重鑰匙；用名字認人的查詢只在「整批都沒帶編號」那一段（舊版電腦）', () => {
  const sync = code(body(mig, SYNC[0]))
  for (const word of ['seq', 'new_partner', 'new_key', 'v_strict', 'partner_resolve']) assert.ok(!sync.includes(word), word)
  const byName = /select \* into v_p from relay\.partners where node = p_node and current_name/g
  assert.equal(sync.match(byName).length, 1)
  const at = sync.search(byName)
  assert.ok(sync.indexOf('elsif v_legacy then') > 0 && sync.indexOf('elsif v_legacy then') < at && at < sync.indexOf('if w.sess is null then'),
    '名字認人只在 v_legacy 那一段，之後才是新版電腦那一段')
})

let PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const PC = 'wrk9b2', PC2 = 'lap1a1', OTHER = 'qqq3c4'
const P = n => `p_${String(n).padStart(20, '0')}`
const S = n => `sess-${String(n).padStart(4, '0')}-aaaa`

async function boot() {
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
  for (const f of files.filter(f => f <= F)) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '財務員');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster) values
      ('${PC}', '工作機', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true),
      ('${PC2}', '筆電', 'k2', 'bell-lap', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true),
      ('${OTHER}', '別台', 'k4', 'bell-q', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows', true);`)
  return db
}

const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const rows = async (db, sql, args) => (await db.query(sql, args)).rows
const sync = (db, windows, node = PC) => one(db, `public.asn_relay_partner_sync($1, $2::jsonb)`, [node, JSON.stringify(windows)])
const win = (name, s, partnerId) => ({ name, ...(s ? { session_id: S(s) } : {}), ...(partnerId ? { partner_id: partnerId } : {}) })
const row = async (db, id) => (await rows(db, `select node, current_name, current_session from relay.partners where partner_id = $1`, [id]))[0]
const oldNames = async (db, id) => (await rows(db, `select name from relay.partner_names where partner_id = $1 order by name`, [id])).map(r => r.name)
const history = (db, id) => rows(db, `select session_id, ended_at is null as open from relay.partner_sessions where partner_id = $1 order by session_id`, [id])
const count = async db => (await rows(db, `select count(*)::int c from relay.partners`))[0].c
const ids = r => r.partners.map(p => p.partner_id)

closeAtEnd()

test('電腦發的編號：沒人用過就照它建；重送不多建；改名是同一位', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await sync(db, [win('甲', 1, P(1)), win('乙', null, P(2))]), { partners: [{ name: '甲', partner_id: P(1) }, { name: '乙', partner_id: P(2) }] })
  await sync(db, [win('甲', 1, P(1)), win('乙', null, P(2))])
  assert.equal(await count(db), 2)
  await sync(db, [win('丙', 1, P(1)), win('乙', null, P(2))])
  assert.deepEqual(await row(db, P(1)), { node: PC, current_name: '丙', current_session: S(1) })
  assert.deepEqual(await oldNames(db, P(1)), ['甲'])
})

test('同名不併人：新編號拿走名字，舊的那位讓出並記舊名', { skip }, async () => {
  const db = await boot()
  await sync(db, [win('甲', 1, P(1))])
  await sync(db, [win('甲', 2, P(2))])
  assert.equal((await row(db, P(1))).current_name, null)
  assert.equal((await row(db, P(2))).current_name, '甲')
  assert.deepEqual(await oldNames(db, P(1)), ['甲'])
  assert.equal(await count(db), 2)
})

test('同一段對話換到指名的那一位：別位的紀錄標成結束、目前對話清掉', { skip }, async () => {
  const db = await boot()
  await sync(db, [win('甲', 1, P(1))])
  await sync(db, [win('乙', 1, P(2))])
  assert.equal((await row(db, P(1))).current_session, null)
  assert.deepEqual(await history(db, P(1)), [{ session_id: S(1), open: false }])
  assert.deepEqual(await history(db, P(2)), [{ session_id: S(1), open: true }])
  // 指回原本那位：他那段重開
  await sync(db, [win('甲', 1, P(1))])
  assert.deepEqual(await history(db, P(1)), [{ session_id: S(1), open: true }])
  assert.deepEqual(await history(db, P(2)), [{ session_id: S(1), open: false }])
})

test('別台、別帳號的編號不收：列在 refused，那位原樣不動；同批其他列照收', { skip }, async () => {
  const db = await boot()
  await sync(db, [win('甲', 1, P(1))])
  for (const node of [PC2, OTHER]) {
    const r = await sync(db, [win('冒', 2, P(1)), win(`好${node}`, null, node === PC2 ? P(2) : P(3))], node)
    assert.deepEqual(r.refused, [P(1)])
    assert.equal(r.partners.length, 1)
    assert.deepEqual(await row(db, P(1)), { node: PC, current_name: '甲', current_session: S(1) })
  }
})

test('同批有人帶編號時，沒帶編號的列：有對話的照對話認、認不到由後台發；沒對話的略過、重送不長出夥伴', { skip }, async () => {
  const db = await boot()
  const anchor = win('錨', 9, P(9)) // 這一批有一列帶合法編號＝新版電腦的名單（整批都沒帶的舊版電腦見 partner_sync_legacy_sql.test.mjs）
  const first = await sync(db, [anchor, win('甲', 1), win('乙')])
  assert.deepEqual(first.partners.map(p => p.name), ['錨', '甲'])
  assert.equal(await count(db), 2)
  const renamed = await sync(db, [anchor, win('改名', 1), win('乙')])
  assert.deepEqual(ids(renamed), ids(first))
  assert.equal(await count(db), 2)
  // 同名、換了對話：不當成同一位
  const other = await sync(db, [anchor, win('改名', 2)])
  assert.notEqual(ids(other)[1], ids(first)[1])
  assert.equal(await count(db), 3)
})

test('沒帶編號的列拿不走這一批指名的夥伴', { skip }, async () => {
  const db = await boot()
  await sync(db, [win('甲', 1, P(1))])
  const r = await sync(db, [win('路人', 1), win('甲', null, P(1))])
  const byName = Object.fromEntries(r.partners.map(p => [p.name, p.partner_id]))
  assert.equal(byName['甲'], P(1))
  assert.notEqual(byName['路人'], P(1))
})

test('同一批重複的名字、對話、編號整組略過', { skip }, async () => {
  const db = await boot()
  const r = await sync(db, [win('同名', 1, P(1)), win('同名', 2, P(2)), win('甲', 3, P(3)), win('乙', 3, P(4)), win('丙', 5, P(5)), win('丁', 6, P(5)), win('好', 7, P(7))])
  assert.deepEqual(ids(r), [P(7)])
  assert.equal(await count(db), 1)
})

test('指定接班併掉的編號：電腦再送來改用接班後那一位並回 replaced，不會把刪掉的建回來', { skip }, async () => {
  const db = await boot()
  await sync(db, [win('前任', 1, P(1))], PC2)
  await db.query(`delete from relay.roster where node = $1`, [PC2])
  await sync(db, [win('新人', 2, P(2))])
  const done = await one(db, `public.asn_relay_partner_succeed($1, $2, $3, $4, $5)`, [U1, PC, P(1), PC, '新人'])
  assert.deepEqual(done, { ok: true, partner_id: P(1) })
  assert.equal(await row(db, P(2)), undefined)
  const r = await sync(db, [win('新人', 2, P(2))])
  assert.deepEqual(r, { partners: [{ name: '新人', partner_id: P(1), replaced: P(2) }] })
  assert.equal(await count(db), 1)
  // 電腦換成前任的編號之後就是一般的一列
  assert.deepEqual(await sync(db, [win('新人', 2, P(1))]), { partners: [{ name: '新人', partner_id: P(1) }] })
  // 原本那台再帶著這個編號：已經不是它的了
  assert.deepEqual((await sync(db, [win('前任', 1, P(1))], PC2)).refused, [P(1)])
  // 同一批新舊兩個編號都送來：指名現任的那一列算數
  const both = await sync(db, [win('殘影', 9, P(2)), win('新人', 2, P(1))])
  assert.deepEqual(both, { partners: [{ name: '新人', partner_id: P(1) }] })
})

test('回復檔跑得起來，套回後照上一版認人', { skip }, async () => {
  const db = await boot()
  await db.exec(down)
  const a = await sync(db, [win('甲', 1)])
  assert.deepEqual(ids(await sync(db, [win('甲', 2)])), ids(a), '上一版：同名算同一位')
})
