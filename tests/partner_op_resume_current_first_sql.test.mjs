// #2579 喚醒挑夥伴：現在叫這個名字的那一筆要贏過只在舊名紀錄裡叫過的那一筆（20261129800000_partner_op_resume_current_first.sql）。
// 靜態：新本體和上一版只差排序那一行；回復檔本體逐字＝上一版；簽章、屬性、權限不變。
// 實跑（pglite，沒裝就略過）：套 migration 到本支為止，夥伴資料由真的 asn_relay_partner_sync 產生（名字被讓出的那一筆 current_name 是空的、留一筆舊名紀錄）。
import { track, keepUntilEnd, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const DIR = new URL('../supabase/migrations/', import.meta.url)
const F = '20261129800000_partner_op_resume_current_first.sql'
const PREV = '20261125410000_partner_op_close_during_handover.sql'
const rd = s => s.replace(/\r+\n/g, '\n')
const read = p => rd(fs.readFileSync(new URL(p, import.meta.url), 'utf8'))
const mig = read(`../supabase/migrations/${F}`)
const down = read(`../supabase/sql/rollback/${F.replace('.sql', '_down.sql')}`)
const prev = read(`../supabase/migrations/${PREV}`)
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const SIG = 'text, uuid, text, text, text, text, text, text'
const OLD_ORDER = 'order by (p.current_name = p_name) desc, p.updated_at desc limit 1;'
const NEW_ORDER = 'order by coalesce(p.current_name = p_name, false) desc, p.updated_at desc limit 1;'
// 取出 asn_relay_partner_op 整段定義（create or replace … $function$;）
const fnOf = sql => {
  const low = sql.toLowerCase()
  const s = low.indexOf('create or replace function public.asn_relay_partner_op(')
  assert.ok(s >= 0)
  const e = low.indexOf('$function$;', low.indexOf('$function$', s) + 5)
  assert.ok(e > s)
  return sql.slice(s, e + '$function$;'.length)
}

test('#2579 靜態：新函式和上一版只差喚醒分支排序那一行', () => {
  assert.ok(files.indexOf(F) > files.indexOf(PREV) && files.indexOf(PREV) >= 0)
  assert.equal(files.filter(f => f.startsWith(F.split('_')[0] + '_')).length, 1, '版本號沒撞')
  const now = fnOf(mig).split('\n')
  const was = fnOf(prev).split('\n')
  assert.equal(now.length, was.length)
  const diff = now.map((l, i) => [l.trim(), was[i].trim()]).filter(([a, b]) => a !== b)
  assert.deepEqual(diff, [[NEW_ORDER, OLD_ORDER]])
  // 中間沒有別的 migration 又重定義過這支函式（否則「上一版」就不是 PREV）
  const between = files.filter(f => f > PREV && f < F)
    .filter(f => /create or replace function public\.asn_relay_partner_op\s*\(/i.test(read(`../supabase/migrations/${f}`)))
  assert.deepEqual(between, [])
})

test('#2579 靜態：回復檔函式逐字＝上一版；權限只給 service_role；在交易內、不動資料表', () => {
  assert.equal(fnOf(down), fnOf(prev), '回復檔的函式定義逐字等於套用前')
  for (const f of [mig, down]) {
    assert.ok(f.includes(`revoke all on function public.asn_relay_partner_op(${SIG}) from public, anon, authenticated;`))
    assert.ok(f.includes(`grant execute on function public.asn_relay_partner_op(${SIG}) to service_role;`))
    assert.equal((f.match(/^grant /gim) ?? []).length, 1)
    assert.match(f, /^begin;$/m); assert.match(f, /^commit;$/m)
    assert.doesNotMatch(f, /create table|drop table|alter table|create policy|truncate|drop function/i)
    assert.equal((f.match(/create or replace function/gi) ?? []).length, 1)
  }
  assert.match(fnOf(mig), /security definer/i)
  assert.equal(fnOf(mig).match(/set search_path to ''/gi)?.length, 1)
})

const PGlite = await fastPGlite() // 沒裝回 null（略過實跑）；其他錯誤照丟
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const SETUP = `create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const OLD = 'sess-old-0001-aaaa', CUR = 'sess-cur-0002-bbbb'
const NAME = '小文'

// 整條 migration 鏈只套一次，各測試共用同一個資料庫、開頭清掉夥伴與操作紀錄
let shared = null
async function world() {
  if (!shared) {
    const db = keepUntilEnd(track(new PGlite()))
    await db.exec(SETUP)
    // 只套到本支為止：之後的 migration 改了這支函式的簽章，下面重套本支會多出同名的第二支
    for (const f of files.filter(f => f <= F)) await db.exec(rd(fs.readFileSync(new URL(f, DIR), 'utf8')).replace(/create extension if not exists \w+[^;]*;/g, ''))
    await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y');
      insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');`)
    for (const [id, launcher] of [['P', null], ['H', '{"profiles":[{"id":"claude"}]}']]) {
      await db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, tenant_id, owner_user, status, machine, last_seen_at, launcher)
        values ($1, $1, $2, $3, 'other', 'member', $4, $5, 'active', 'm', now(), $6::jsonb)`, [id, 'k-' + id, 'bell-' + id, T1, U1, launcher])
    }
    shared = db
  }
  const db = shared
  await db.exec('delete from relay.partner_ops; delete from relay.partners;')
  await db.exec(mig) // 前一個測試可能換成回復檔
  const q = async (t, a) => (await db.query(t, a)).rows
  const sync = async ws => (await q('select public.asn_relay_partner_sync($1, $2::jsonb) r', ['H', JSON.stringify(ws)]))[0].r
  const wake = async (name = NAME) => (await q('select public.asn_relay_partner_op($1,$2,$3,$4,$5,$6,$7,$8) r', ['P', U1, 'H', name, 'resume', null, null, null]))[0].r
  const idOf = async sess => (await q('select partner_id from relay.partners where current_session = $1', [sess]))[0].partner_id
  const age = (pid, ago) => q('update relay.partners set updated_at = now() - $2::interval where partner_id = $1', [pid, ago])
  const sessionOf = async r => {
    assert.ok(r.id, `喚醒應該建立操作：${JSON.stringify(r)}`)
    return (await q('select session_id from relay.partner_ops where id = $1', [r.id]))[0].session_id
  }
  const opCount = async () => (await q('select count(*)::int n from relay.partner_ops'))[0].n
  return { db, q, sync, wake, idOf, age, sessionOf, opCount }
}

/** 兩筆夥伴都叫過同一個名字：舊筆讓出名字（current_name 空、有舊名紀錄、updated_at 較新），現任筆 current_name 相符 */
async function twoPartners(w, { curEngine = 'claude' } = {}) {
  await w.sync([{ name: NAME, session_id: OLD, engine: 'claude' }])
  await w.sync([{ name: '另一個', session_id: CUR, engine: curEngine }])
  await w.sync([{ name: NAME, session_id: CUR, engine: curEngine }]) // 改名接走這個名字
  const oldId = await w.idOf(OLD), curId = await w.idOf(CUR)
  await w.age(curId, '2 hours')
  await w.age(oldId, '1 minute')
  const rows = await w.q(`select p.partner_id, p.current_name,
      exists (select 1 from relay.partner_names n where n.partner_id = p.partner_id and n.name = $1 and n.renamed_at > now() - interval '7 days') as had
    from relay.partners p order by p.updated_at desc`, [NAME])
  assert.deepEqual(rows, [
    { partner_id: oldId, current_name: null, had: true },
    { partner_id: curId, current_name: NAME, had: false },
  ], '前提：資料形狀要是「舊筆讓出名字且較新、現任筆掛著名字」')
  return { oldId, curId }
}

test('#2579 實跑：現任筆贏過讓出名字、updated_at 較新的舊筆，操作帶現任的對話編號', { skip }, async () => {
  const w = await world()
  await twoPartners(w)
  const r = await w.wake()
  assert.equal(await w.sessionOf(r), CUR)
  assert.equal(r.bell_topic, 'bell-H')
})

test('#2579 守門有效：用回復檔（舊排序）跑同一份資料，接回的是舊筆', { skip }, async () => {
  const w = await world()
  await twoPartners(w)
  await w.db.exec(down)
  assert.equal(await w.sessionOf(await w.wake()), OLD)
})

test('#2579 實跑：現任筆沒有對話編號回 no_session，不改接舊筆', { skip }, async () => {
  const w = await world()
  const { curId } = await twoPartners(w)
  await w.q('update relay.partners set current_session = null where partner_id = $1', [curId])
  assert.deepEqual(await w.wake(), { error: 'no_session' })
  assert.equal(await w.opCount(), 0)
})

test('#2579 實跑：現任筆的引擎不是 claude／pi 回 not_claude，不改接舊筆', { skip }, async () => {
  const w = await world()
  await twoPartners(w, { curEngine: 'codex' })
  assert.deepEqual(await w.wake(), { error: 'not_claude' })
  assert.equal(await w.opCount(), 0)
})

test('#2579 實跑：只有舊名比對得到時照舊挑得到', { skip }, async () => {
  const w = await world()
  await w.sync([{ name: NAME, session_id: OLD, engine: 'claude' }])
  await w.sync([{ name: '改過的名字', session_id: OLD, engine: 'claude' }])
  assert.deepEqual(await w.q('select current_name from relay.partners'), [{ current_name: '改過的名字' }])
  assert.equal(await w.sessionOf(await w.wake()), OLD)
})

test('#2579 實跑：7 天外的舊名不算', { skip }, async () => {
  const w = await world()
  await w.sync([{ name: NAME, session_id: OLD, engine: 'claude' }])
  await w.sync([{ name: '改過的名字', session_id: OLD, engine: 'claude' }])
  const aged = await w.q(`update relay.partner_names set renamed_at = now() - interval '8 days' where name = $1 returning name`, [NAME])
  assert.equal(aged.length, 1, '前提：舊名紀錄有一筆被調到 8 天前')
  assert.deepEqual(await w.wake(), { error: 'not_found' })
  assert.equal(await w.opCount(), 0)
})

test('#2579 實跑：兩筆都沒有現名時 updated_at 新者勝', { skip }, async () => {
  const w = await world()
  const { oldId, curId } = await twoPartners(w)
  await w.sync([{ name: '又改名', session_id: CUR, engine: 'claude' }]) // 現任筆也讓出名字
  assert.deepEqual(await w.q('select count(*)::int n from relay.partners where current_name = $1', [NAME]), [{ n: 0 }], '前提：沒有人掛著這個名字')
  // 兩個方向各驗一次，避免只是剛好照資料插入順序挑到
  for (const [newer, older, sess] of [[oldId, curId, OLD], [curId, oldId, CUR]]) {
    await w.q('delete from relay.partner_ops')
    await w.age(newer, '1 minute')
    await w.age(older, '2 hours')
    assert.equal(await w.sessionOf(await w.wake()), sess)
  }
})

closeAtEnd()
