// 壓縮自動交接通知講設定的次數、失敗信一輪一封（新版電腦寄 remind_failed_retry）、失敗信不寫原因（後台不知道原因，#2705）：20261204130000_compact_notice_n.sql
// 靜態：回復檔的函式逐字等於上一版；權限與屬性；只換一支函式、不動表與資料。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止；「套用前」＝只套檔名小於本張的檔。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261204130000_compact_notice_n.sql'
const PREVIOUS = '20261130740000_term_perm_notice_partner_id.sql'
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
const OLD_SIG = `${FN}(text, text, integer, text, text, integer, text)`
const NEW_SIG = `${FN}(text, text, integer, text, text, integer, text, integer)`
// 曾經有過、已經拿掉的「第 3 次還沒成功」那一種：用組字寫，整個 repo 就查不到那個舊名字；新函式要把它當不合法的種類退回
const OLD_AGAIN = ['remind_failed', 'again'].join('_')

test('靜態：回復檔的函式逐字等於上一版，而且上一版就是本張之前最後一次定義它的檔', () => {
  assert.equal(files.filter(f => f.startsWith('20261204130000_')).length, 1, '版本號沒撞')
  assert.deepEqual(files.filter(f => f > PREVIOUS && f < F && read(f).toLowerCase().includes(`create or replace function ${FN}(`)), [], '本張之前最後一次定義')
  assert.equal(body(down, FN), body(read(PREVIOUS), FN))
  assert.notEqual(body(mig, FN), body(down, FN))
})

test('靜態：兩邊都在交易內、security definer 加空 search_path、權限只給 service_role、新舊簽章各自先刪另一邊；不動表與資料', () => {
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.match(code(sql), /security definer\s+set search_path (to|=) ''/i)
    assert.doesNotMatch(code(sql).replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY'), /alter table|drop table|drop column|truncate|delete from|update relay|insert into/i)
    assert.doesNotMatch(code(sql), /grant [^;]*to (anon|authenticated|public)/i)
  }
  assert.ok(mig.includes(`drop function if exists ${OLD_SIG};`))
  assert.ok(down.includes(`drop function if exists ${NEW_SIG};`))
  for (const [sql, sig] of [[mig, NEW_SIG], [down, OLD_SIG]]) {
    assert.ok(sql.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(sql.includes(`grant execute on function ${sig} to service_role;`), sig)
  }
  assert.match(mig, /^-- 回復：supabase\/rollback\/20261204130000_compact_notice_n_down\.sql/m)
  assert.ok(fs.existsSync(new URL('../rollback/20261204130000_compact_notice_n_down.sql', DIR)))
})

let PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2', PUB = 'a'.repeat(43)
const P1 = `p_${'1'.padStart(20, '0')}`

const apply = (db, f) => db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
async function boot(include = f => f <= F) {
  const db = track(await PGlite.after([`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`, ...files.filter(include).map(f => read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))]))
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');`)
  await db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, last_seen_at)
    values ($1, '工作電腦', 'k', 'bell-1', 'member', $2, $3, 'active', '電腦', now())`, [PC, T1, U1])
  await db.query('insert into relay.device_keys(node, tenant_id, sign_pub) values ($1, $2, $3)', [PC, T1, PUB])
  await db.query(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ($1, $2, $3, '小悠')`, [P1, T1, PC])
  return db
}

/** 一次寄一封：先把先前寄的信挪出限流時間窗；回函式回傳與這封信的內文（沒寄出就是 null）。沒給 n 就完全不送 p_n（舊版 Edge 的呼叫方式） */
async function send(db, o = {}) {
  await db.exec(`update relay.messages set created_at = now() - interval '2 hours'`)
  const has = k => Object.hasOwn(o, k)
  const args = { p_node: PC, p_window: has('name') ? o.name : '小悠', p_count: o.count ?? 16, p_kind: o.kind ?? 'auto', p_reason: o.reason ?? null, p_pct: has('pct') ? o.pct : 62,
    ...(o.pid === undefined ? {} : { p_partner_id: o.pid }), ...(o.n === undefined ? {} : { p_n: o.n }) }
  const keys = Object.keys(args)
  const res = (await db.query(`select public.asn_relay_compact_notice(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  const mails = (await db.query(`select body from relay.messages where created_at > now() - interval '1 hour'`)).rows
  return { res, body: mails.length ? mails[0].body : null, mails: mails.length }
}

test('成功信：教人取消勾選時寫設定的次數，實際壓縮的次數寫在前面；數字夾在 2～10', { skip }, async () => {
  const db = await boot()
  const r = await send(db, { n: 2 })
  assert.equal(r.res.notify, 'sent')
  assert.match(r.body, /「小悠」這次開窗後已壓縮 16 次，額度還夠/)
  assert.match(r.body, /取消勾選「壓縮 2 次自動交接」/, '設定是 2 次')
  assert.doesNotMatch(r.body, /壓縮 16 次自動交接/, '以前寫成實際壓縮的 16 次，設定裡根本沒有這個選項')
  for (const [n, want] of [[1, 2], [0, 2], [-5, 2], [7, 7], [10, 10], [11, 10], [500, 10]]) {
    assert.match((await send(db, { n })).body, new RegExp(`取消勾選「壓縮 ${want} 次自動交接」`), `n=${n}`)
  }
})

test('舊版電腦不帶 n（具名參數少一個）：照常寄、不寫數字，也不會被當成兩支同名函式分不出', { skip }, async () => {
  const db = await boot()
  const r = await send(db, {})
  assert.equal(r.res.notify, 'sent')
  assert.match(r.body, /取消勾選「壓縮 N 次自動交接」/)
  assert.doesNotMatch(r.body, /「壓縮 \d+ 次自動交接」/)
  assert.match(r.body, /已壓縮 16 次/, '實際壓縮的次數照寫')
  assert.equal((await send(db, { pid: P1, name: null })).res.notify, 'sent', '帶夥伴編號也照舊')
})

test('其餘四種信的文字一個字都不變（套用前後逐字相同）', { skip }, async () => {
  const before = await boot(f => f < F)
  const after = await boot()
  for (const [kind, o] of [['auto', { count: 3, n: 3 }], ['remind_quota', { reason: '5 小時', pct: 8 }], ['remind_quota', { reason: '每週', pct: null }], ['remind_unknown', { pct: null }], ['remind_off', {}]]) {
    // 成功信的取消勾選那句原本寫實際次數（count），這裡讓設定的次數等於實際次數，其餘字都要相同
    const b = await send(before, { kind, count: 3, ...o, n: undefined })
    const a = await send(after, { kind, count: 3, ...o })
    assert.equal(a.body, b.body, kind)
    assert.equal(a.mails, 1)
  }
})

test('每一輪叫了沒成功就寄一封 remind_failed_retry：白話、不加（收發室）開頭（寄給本人的通知本來就沒有）、不含檔名與內部代號、不說沒驗證過的話；不說「不再試」、不分第幾次', { skip }, async () => {
  const db = await boot()
  const first = await send(db, { kind: 'remind_failed_retry', count: 3, n: 3, pct: null })
  assert.equal(first.res.notify, 'sent')
  const text = /^工作電腦：小悠 壓縮 \d+ 次，自動交接沒成功\n這次自動交接沒成功。之後用量再到 90% 時，我會再叫它交接一次。\n想現在就交接：到 設定 → 設備 → 工作電腦 → 工作管理員，按「交接」。$/
  assert.match(first.body, text)
  // 第 4、5、6 輪各失敗一次：信的種類只有這一種，每一輪都寄得出去（不是只寄第一次）；信裡的壓縮次數是實際次數
  const mails = [first.body]
  for (const count of [5, 6, 7]) {
    const r = await send(db, { kind: 'remind_failed_retry', count, n: 3, pct: null })
    assert.equal(r.res.notify, 'sent', `壓縮 ${count} 次那一輪的失敗信`)
    assert.match(r.body, text)
    assert.match(r.body, new RegExp(`^工作電腦：小悠 壓縮 ${count} 次，自動交接沒成功\\n`))
    mails.push(r.body)
  }
  for (const m of mails) {
    assert.doesNotMatch(m, /（收發室）/, '寄給本人的通知本文從來沒有這個前綴；那個前綴規則只管寄給夥伴視窗或群組的訊息')
    assert.doesNotMatch(m, /舊視窗沒有動/, '沒驗證過的肯定語句')
    assert.doesNotMatch(m, /做了這些：只寄這封信/, '那句不是真的：電腦端已經請舊視窗寫交接檔')
    assert.doesNotMatch(m, /最多試|不會再自動試|不再自動試|請你自己交接|試了|第 \d+ 次|上限/, '自動交接沒有次數上限：不寫「最多試幾次」、不說「不會再試」、不分第幾次')
    assert.doesNotMatch(m, /可能|一直在忙|等了|最久|小時|寫完|因為|原因|下一輪|輪/, '後台不知道換班為什麼沒成功：不寫死任何原因，也不用使用者看不到定義的「輪」')
    assert.doesNotMatch(m, /remind_|compact|\.json|\.mjs|\.rs|ledger|tries/i, '不含檔名與內部代號')
  }
})

test('舊種類 remind_failed 留給舊版電腦：拿掉不真實的那句、也不寫原因；其餘（含錯誤回應）不變', { skip }, async () => {
  const db = await boot()
  const r = await send(db, { kind: 'remind_failed', count: 4, pct: null })
  assert.match(r.body, /^工作電腦：小悠 壓縮 4 次，請交接\n「小悠」這次開窗後已壓縮 4 次，這次自動交接沒成功，所以只提醒。\n到 設定 → 設備 → 工作電腦 → 工作管理員，按「交接」。$/)
  assert.doesNotMatch(r.body, /做了這些|（收發室）|舊視窗沒有動/)
  assert.doesNotMatch(r.body, /可能|一直在忙|等了|最久|小時|寫完|因為|原因/, '後台不知道原因：不寫死')
  for (const bad of [{ kind: 'bogus' }, { kind: 'remind_failed_final' }, { kind: 'remind_failed_retry', reason: '5 小時' }, { kind: 'remind_failed_retry', pct: 101 }, { kind: OLD_AGAIN }, { count: 0 }, { count: 101 }, { name: '' }]) {
    assert.deepEqual((await send(db, bad)).res, { error: 'bad_request' }, JSON.stringify(bad))
  }
  assert.deepEqual((await send(db, { pid: 'p_1' })).res, { error: 'bad_request' })
  assert.deepEqual((await send(db, { pid: `p_${'9'.padStart(20, '0')}` })).res, { error: 'not_found' })
})

test('函式只有一支、只有 service_role 能呼叫；回復後回到套用前的行為，可以再套回去', { skip }, async () => {
  const db = await boot()
  const count = async () => (await db.query(`select count(*)::int n from pg_proc where proname = 'asn_relay_compact_notice'`)).rows[0].n
  const can = async sig => (await db.query(`select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u, has_function_privilege('service_role', $1, 'execute') s`, [sig])).rows[0]
  assert.equal(await count(), 1)
  assert.deepEqual(await can(NEW_SIG), { a: false, u: false, s: true })
  await apply(db, F)
  assert.equal(await count(), 1, '重跑本張不多出同名函式')
  await db.exec(down)
  assert.equal(await count(), 1)
  assert.deepEqual(await can(OLD_SIG), { a: false, u: false, s: true })
  const r = await send(db, { kind: 'auto', count: 16 })
  assert.match(r.body, /取消勾選「壓縮 16 次自動交接」/, '回復＝上一版的文字')
  assert.deepEqual((await send(db, { kind: 'remind_failed_retry' })).res, { error: 'bad_request' }, '上一版不認新種類')
  await apply(db, F)
  assert.equal(await count(), 1)
  assert.match((await send(db, { kind: 'auto', n: 2 })).body, /取消勾選「壓縮 2 次自動交接」/)
})

closeAtEnd()
