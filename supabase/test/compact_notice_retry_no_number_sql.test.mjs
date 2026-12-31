// 自動交接失敗信（remind_failed_retry）不再寫死門檻數字（#2842）：20261207100000_compact_notice_retry_no_number.sql
// 靜態：回復檔的函式逐字等於上一版；新函式與上一版只差那一句；權限與屬性；只換一支函式、不動表與資料。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止；「套用前」＝只套檔名小於本張的檔。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261207100000_compact_notice_retry_no_number.sql'
const PREVIOUS = '20261204130000_compact_notice_n.sql'
const DIR = new URL('../migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
// 一支函式在某個檔裡的整段定義（不分大小寫找開頭，到 $function$; 為止）
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const FN = 'public.asn_relay_compact_notice'
const SIG = `${FN}(text, text, integer, text, text, integer, text, integer)`
const OLD_SENTENCE = '之後用量再到 90% 時，我會再叫它交接一次。'
const NEW_SENTENCE = '之後用量再快滿時，我會再叫它交接一次。'

test('靜態：回復檔的函式逐字等於上一版，而且上一版就是本張之前最後一次定義它的檔', () => {
  assert.equal(files.filter(f => f.startsWith('20261207100000_')).length, 1, '版本號沒撞')
  assert.deepEqual(files.filter(f => f > PREVIOUS && f < F && read(f).toLowerCase().includes(`create or replace function ${FN}(`)), [], '本張之前最後一次定義')
  assert.equal(body(down, FN), body(read(PREVIOUS), FN))
  assert.notEqual(body(mig, FN), body(down, FN))
})

test('靜態：新函式與上一版只差那一句（其餘文字、參數、檢查一個字都不變），而且新那一句不寫任何數字', () => {
  const prev = body(read(PREVIOUS), FN)
  const next = body(mig, FN)
  assert.ok(prev.includes(OLD_SENTENCE), '上一版寫的是 90%')
  assert.ok(next.includes(NEW_SENTENCE))
  assert.equal(next.replace(NEW_SENTENCE, OLD_SENTENCE), prev, '除了那一句，整支函式逐字相同')
  assert.doesNotMatch(NEW_SENTENCE, /\d/, '不寫死數字：以後門檻再調，後台不用改')
})

test('靜態：兩邊都在交易內、security definer 加空 search_path、權限只給 service_role、簽章不變所以不刪舊函式；不動表與資料', () => {
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.match(code(sql), /security definer\s+set search_path (to|=) ''/i)
    assert.doesNotMatch(code(sql).replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY'), /alter table|drop table|drop column|truncate|delete from|update relay|insert into|drop function/i)
    assert.doesNotMatch(code(sql), /grant [^;]*to (anon|authenticated|public)/i)
    assert.ok(sql.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
    assert.ok(sql.includes(`grant execute on function ${SIG} to service_role;`))
  }
  assert.match(mig, /^-- 回復：supabase\/rollback\/20261207100000_compact_notice_retry_no_number_down\.sql/m)
  assert.ok(fs.existsSync(new URL('../rollback/20261207100000_compact_notice_retry_no_number_down.sql', DIR)))
})

let PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2', PUB = 'a'.repeat(43)
const P1 = `p_${'1'.padStart(20, '0')}`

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
  await db.query(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ($1, $2, $3, '小悠')`, [P1, T1, PC])
  return db
}

/** 一次寄一封：先把先前寄的信挪出限流時間窗；回函式回傳與這封信的內文（沒寄出就是 null） */
async function send(db, o = {}) {
  await db.exec(`update relay.messages set created_at = now() - interval '2 hours'`)
  const has = k => Object.hasOwn(o, k)
  const args = { p_node: PC, p_window: '小悠', p_count: o.count ?? 16, p_kind: o.kind ?? 'auto', p_reason: o.reason ?? null, p_pct: has('pct') ? o.pct : 62, p_n: o.n ?? 3 }
  const keys = Object.keys(args)
  const res = (await db.query(`select public.asn_relay_compact_notice(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  const mails = (await db.query(`select body from relay.messages where created_at > now() - interval '1 hour'`)).rows
  return { res, body: mails.length ? mails[0].body : null, mails: mails.length }
}

test('失敗信：之後用量「再快滿時」才再叫，不寫任何百分比數字；套用前寫的是 90%', { skip }, async () => {
  const before = await send(await boot(f => f < F), { kind: 'remind_failed_retry', count: 5, pct: null })
  assert.match(before.body, /之後用量再到 90% 時/, '套用前寫死 90%（這就是要修的）')
  const db = await boot()
  for (const count of [3, 5, 16]) {
    const r = await send(db, { kind: 'remind_failed_retry', count, pct: null })
    assert.equal(r.res.notify, 'sent', `壓縮 ${count} 次`)
    assert.equal(r.body, `工作電腦：小悠 壓縮 ${count} 次，自動交接沒成功\n這次自動交接沒成功。${NEW_SENTENCE}\n想現在就交接：到 設定 → 設備 → 工作電腦 → 工作管理員，按「交接」。`)
    assert.doesNotMatch(r.body, /\d+\s*%/, '信裡沒有百分比數字')
  }
})

test('其餘各種信的文字一個字都不變（套用前後逐字相同）；舊版電腦的 remind_failed 也一樣', { skip }, async () => {
  const before = await boot(f => f < F)
  const after = await boot()
  for (const [kind, o] of [['auto', { count: 3, n: 3 }], ['auto', { count: 9, n: 9 }], ['remind_quota', { reason: '5 小時', pct: 8 }], ['remind_quota', { reason: '每週', pct: null }], ['remind_unknown', { pct: null }], ['remind_off', {}], ['remind_failed', { count: 4, pct: null }]]) {
    const b = await send(before, { kind, count: 3, ...o })
    const a = await send(after, { kind, count: 3, ...o })
    assert.equal(a.body, b.body, `${kind} ${JSON.stringify(o)}`)
    assert.equal(a.mails, 1)
  }
  for (const bad of [{ kind: 'bogus' }, { kind: 'remind_failed_retry', reason: '5 小時' }, { kind: 'remind_failed_retry', pct: 101 }, { count: 0 }]) {
    assert.deepEqual((await send(after, bad)).res, (await send(before, bad)).res, JSON.stringify(bad))
  }
})

test('函式只有一支、只有 service_role 能呼叫；回復後信文回到 90%，可以再套回去', { skip }, async () => {
  const db = await boot()
  const count = async () => (await db.query(`select count(*)::int n from pg_proc where proname = 'asn_relay_compact_notice'`)).rows[0].n
  const can = async () => (await db.query(`select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u, has_function_privilege('service_role', $1, 'execute') s`, [SIG])).rows[0]
  assert.equal(await count(), 1)
  assert.deepEqual(await can(), { a: false, u: false, s: true })
  await apply(db, F)
  assert.equal(await count(), 1, '重跑本張不多出同名函式')
  await db.exec(down)
  assert.equal(await count(), 1)
  assert.deepEqual(await can(), { a: false, u: false, s: true })
  assert.match((await send(db, { kind: 'remind_failed_retry', pct: null })).body, /之後用量再到 90% 時/, '回復＝上一版的文字')
  assert.match((await send(db, { kind: 'auto', n: 2 })).body, /取消勾選「壓縮 2 次自動交接」/, '回復後其餘照常')
  await apply(db, F)
  assert.equal(await count(), 1)
  assert.match((await send(db, { kind: 'remind_failed_retry', pct: null })).body, /之後用量再快滿時/)
})

closeAtEnd()
