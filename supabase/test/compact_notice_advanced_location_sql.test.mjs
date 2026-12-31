// 自動交接完成信指路改到「進階設定 → Claude」（#2923）：20261208160000_compact_notice_advanced_location.sql
// 靜態：回復檔的函式逐字等於上一版；新函式與上一版只差那個位置；權限與屬性；只換一支函式、不動表與資料。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止；「套用前」＝只套檔名小於本張的檔。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261208160000_compact_notice_advanced_location.sql'
const PREVIOUS = '20261207100000_compact_notice_retry_no_number.sql'
const DIR = new URL('../migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const FN = 'public.asn_relay_compact_notice'
const SIG = `${FN}(text, text, integer, text, text, integer, text, integer)`
const OLD_PLACE = '設定 → 視窗與系統匣，取消勾選'
const NEW_PLACE = '設定 → 進階設定 → Claude，取消勾選'

test('靜態：回復檔的函式逐字等於上一版，而且上一版就是本張之前最後一次定義它的檔', () => {
  assert.equal(files.filter(f => f.startsWith('20261208160000_')).length, 1, '版本號沒撞')
  assert.deepEqual(files.filter(f => f > PREVIOUS && f < F && read(f).toLowerCase().includes(`create or replace function ${FN}(`)), [], '本張之前最後一次定義')
  assert.equal(body(down, FN), body(read(PREVIOUS), FN))
})

test('靜態：新函式與上一版只差指路的位置', () => {
  const prev = body(read(PREVIOUS), FN)
  const next = body(mig, FN)
  assert.ok(prev.includes(OLD_PLACE))
  assert.ok(next.includes(NEW_PLACE))
  assert.equal(next.replace(NEW_PLACE, OLD_PLACE), prev, '除了那個位置，整支函式逐字相同')
})

test('靜態：兩邊都在交易內、security definer 加空 search_path、權限只給 service_role；不動表與資料', () => {
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.match(code(sql), /security definer\s+set search_path (to|=) ''/i)
    assert.doesNotMatch(code(sql).replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY'), /alter table|drop table|drop column|truncate|delete from|update relay|insert into|drop function/i)
    assert.doesNotMatch(code(sql), /grant [^;]*to (anon|authenticated|public)/i)
    assert.ok(sql.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
    assert.ok(sql.includes(`grant execute on function ${SIG} to service_role;`))
  }
  assert.match(mig, /^-- 回復：supabase\/rollback\/20261208160000_compact_notice_advanced_location_down\.sql/m)
})

let PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2', PUB = 'a'.repeat(43)

const apply = (db, f) => db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
async function boot(include = f => f <= F) {
  const steps = [`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`, ...files.filter(include).map(f => read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))]
  const db = track(await PGlite.after(steps))
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');`)
  await db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, last_seen_at)
    values ($1, '工作電腦', 'k', 'bell-1', 'member', $2, $3, 'active', '電腦', now())`, [PC, T1, U1])
  await db.query('insert into relay.device_keys(node, tenant_id, sign_pub) values ($1, $2, $3)', [PC, T1, PUB])
  return db
}

/** 一次寄一封：先把先前寄的信挪出限流時間窗；回這封信的內文 */
async function send(db, { kind = 'auto', reason = null, pct = 62, n = 3 } = {}) {
  await db.exec(`update relay.messages set created_at = now() - interval '2 hours'`)
  await db.query(`select public.asn_relay_compact_notice(p_node => $1, p_window => '小悠', p_count => 3, p_kind => $2, p_reason => $3, p_pct => $4, p_n => $5)`, [PC, kind, reason, pct, n])
  const mails = (await db.query(`select body from relay.messages where created_at > now() - interval '1 hour'`)).rows
  assert.equal(mails.length, 1, kind)
  return mails[0].body
}

test('完成信指到「進階設定 → Claude」，其餘各種信逐字不變；回復後指回原位置', { skip }, async () => {
  const before = await boot(f => f < F)
  const after = await boot()
  const old = await send(before)
  assert.ok(old.includes(`不想自動交接：${OLD_PLACE}「壓縮 3 次自動交接」。`), '套用前指舊位置（這就是要修的）')
  assert.equal(await send(after), old.replace(OLD_PLACE, NEW_PLACE))
  for (const o of [{ kind: 'remind_quota', reason: '每週', pct: null }, { kind: 'remind_unknown', pct: null }, { kind: 'remind_off' }, { kind: 'remind_failed', pct: null }, { kind: 'remind_failed_retry', pct: null }]) {
    assert.equal(await send(after, o), await send(before, o), o.kind)
  }
  const can = (await after.query(`select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u, has_function_privilege('service_role', $1, 'execute') s`, [SIG])).rows[0]
  assert.deepEqual(can, { a: false, u: false, s: true })
  await after.exec(down)
  assert.equal(await send(after), old, '回復＝上一版的文字')
  await apply(after, F)
  assert.equal(await send(after), old.replace(OLD_PLACE, NEW_PLACE))
})

closeAtEnd()
