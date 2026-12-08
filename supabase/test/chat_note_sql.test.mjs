// #3066 一對一對話的系統小字：20261208233000_chat_note.sql
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止。重點是「只給本人裝置看」：
// 收發橋整台拉信（asn_relay_inbox）拿不到；本人的 ASN 視窗、手機、網頁與往來記錄拿得到。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261208233000_chat_note.sql'
const PREV = '20261130300000_inbox_partner_id.sql' // 本張之前最後一次定義整台拉信函式的檔
const INBOX = 'public.asn_relay_inbox'
const SIG = 'public.asn_relay_chat_note(text, text, text)'
const DIR = new URL('../migrations/', import.meta.url)
const rd = (s) => s.replace(/\r+\n/g, '\n')
const read = (f) => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const body = (sql) => {
  const s = sql.indexOf(`create or replace function ${INBOX}(`)
  assert.ok(s >= 0, INBOX)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 5) + 11)
}
const FILTER = "      and (m.kind is null or m.kind not like 'sys:%')\n"

test('靜態：整台拉信只多一個條件；回復檔逐字等於上一版；版本號沒撞；只開給 service_role', () => {
  assert.equal(files.filter((f) => f.startsWith('20261208233000_')).length, 1)
  assert.equal(files.filter((f) => f < F && read(f).includes(`create or replace function ${INBOX}(`)).at(-1), PREV)
  assert.equal(body(down), body(read(PREV)))
  assert.equal(body(read(F)).replace(FILTER, ''), body(read(PREV)))
  assert.ok(read(F).includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
  assert.ok(read(F).includes(`grant execute on function ${SIG} to service_role;`))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2', PHN = 'phn7a1', WEB = 'web5c3', OTHER = 'oth4d4'
const PID = 'p_0123456789abcdef0123', FOREIGN = 'p_aaaaaaaaaaaaaaaaaaaa'
const PUB = 'a'.repeat(43)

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
  for (const f of files.filter((f) => f <= F)) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PC}', '工作電腦', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦'),
      ('${PHN}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${OTHER}', '另一台', 'k4', 'bell-o', 'member', '${T1}', '${U1}', 'active', '電腦');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, kind, created_via, platform) values
      ('${WEB}', '網頁', 'web:k3', 'bell-web', 'member', '${T1}', '${U1}', 'active', '網頁', 'web', 'web-login', 'web');
    insert into relay.device_keys(node, tenant_id, sign_pub) values ('${PC}', '${T1}', '${PUB}');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${PID}', '${T1}', '${PC}', '甲'), ('${FOREIGN}', '${T1}', '${OTHER}', '乙');`)
  return db
}
const one = async (db, sql, args = []) => (await db.query(sql, args)).rows[0].r
const send = (db, code, pid = PID, node = PC) => one(db, 'select public.asn_relay_chat_note($1, $2, $3) r', [node, pid, code])
const online = (db) => db.exec(`insert into relay.asn_presence(node, window_name, version, status) values ('${PC}', '工作電腦-ASN', '0.3.0', 'online'), ('${PHN}', '手機-ASN', '0.3.0', 'online'), ('${WEB}', 'web', '0.3.0', 'online')`)
const rows = async (db) => (await db.query(`select to_node, to_agent, kind, from_agent, from_partner_id, body, acked_at is not null acked from relay.messages order by to_node`)).rows
/** 收發橋整台拉信：它不排除任何視窗名時看得到什麼（舊版、新版都只走這一支） */
const bridgePull = (db, node) => one(db, 'select public.asn_relay_inbox($1) r', [node])

test('實跑：三種換班結果各一句，寄件名與夥伴編號由後台填，收件人只有本人的裝置與網頁', { skip }, async () => {
  const db = await boot()
  await online(db)
  for (const [code, text] of [['handover_ok', '甲 已換班，新視窗接手了。'], ['handover_noshow', '甲 換班未完成：舊視窗已關閉，新視窗沒有出現。'], ['handover_kept', '甲 沒有換班，舊視窗還在。']]) {
    await db.exec('delete from relay.messages')
    const r = await send(db, code)
    assert.equal(r.notify, 'sent', JSON.stringify(r))
    assert.deepEqual([...r.bell_topics].sort(), ['bell-pc', 'bell-ph', 'bell-web'])
    const got = await rows(db)
    assert.deepEqual(got.map((m) => [m.to_node, m.to_agent]), [[PHN, '手機-ASN'], [WEB, 'web'], [PC, '工作電腦-ASN']])
    for (const m of got) assert.deepEqual([m.kind, m.from_agent, m.from_partner_id, m.body], [`sys:${code}`, '甲', PID, text])
  }
})

test('實跑：收發橋整台拉信拿不到；本人 ASN 用視窗名收得到；同一時間的一般信照常拉得到', { skip }, async () => {
  const db = await boot()
  await online(db)
  await send(db, 'handover_ok')
  await one(db, `select public.asn_relay_send($1, '甲', $2, '丙', '一般信', null) r`, [PC, PC])
  assert.deepEqual((await bridgePull(db, PC)).map((m) => m.body), ['一般信'])
  const mine = await one(db, `select public.asn_relay_inbox_agent($1, '工作電腦-ASN') r`, [PC])
  assert.deepEqual(mine.map((m) => [m.kind, m.from_partner_id]), [['sys:handover_ok', PID]])
})

test('實跑：沒有任何 ASN 在線時留的那一列直接標已收，橋拉不到；往來記錄看得到（手機、網頁）', { skip }, async () => {
  const db = await boot()
  assert.equal((await send(db, 'handover_kept')).notify, 'sent')
  const got = await rows(db)
  assert.equal(got.length, 1)
  assert.match(got[0].to_agent, /^u:[0-9a-f]{12}$/)
  assert.equal(got[0].acked, true)
  assert.deepEqual(await bridgePull(db, got[0].to_node), [])
  for (const viewer of [PHN, WEB]) {
    const h = await one(db, `select to_jsonb(public.asn_chat_history($1, $2, $3, '甲', 100, $4)) r`, [U1, viewer, PC, PID])
    assert.match(JSON.stringify(h), /sys:handover_kept/, viewer)
  }
})

test('實跑：沒有在線 ASN、手機近期開過且網頁開著：電腦那一列不留未收，收信監控不誤判卡住，手機與網頁照樣收得到', { skip }, async () => {
  const db = await boot()
  await db.exec(`update relay.nodes set platform = 'android' where id = '${PHN}';
    update relay.nodes set platform = 'windows', last_seen_at = now() where id = '${PC}';
    insert into relay.asn_presence(node, window_name, version, status, updated_at) values
      ('${PHN}', '手機-ASN', '0.3.0', 'online', now() - interval '1 day'), ('${WEB}', 'web', '0.3.0', 'online', now())`)
  // 監控的前提：這台 7 天內確認過寄給本人代號的信
  const alias = await one(db, 'select public.asn_person_alias($1) r', [U1])
  await db.query(`insert into relay.messages (from_node, from_agent, to_node, to_agent, body, tenant_id, acked_at, created_at)
    values ($1, '甲', $2, $3, '舊信', $4, now() - interval '1 day', now() - interval '1 day')`, [OTHER, PC, alias, T1])

  assert.equal((await send(db, 'handover_ok')).notify, 'sent')
  const sys = (await rows(db)).filter((m) => m.kind)
  assert.deepEqual(sys.map((m) => [m.to_node, m.to_agent, m.acked]), [[PHN, '手機-ASN', false], [WEB, 'web', false], [PC, alias, true]])
  await db.exec(`update relay.messages set created_at = now() - interval '2 hours' where kind is not null`)
  assert.deepEqual(await bridgePull(db, PC), [])
  await db.query('select public.asn_relay_inbox_watch(false)')
  assert.deepEqual((await db.query('select state, last_count from relay.inbox_watch where node = $1', [PC])).rows, [{ state: 'ok', last_count: 0 }])
  for (const [node, win] of [[PHN, '手機-ASN'], [WEB, 'web']]) {
    const got = await one(db, 'select public.asn_relay_inbox_agent($1, $2) r', [node, win])
    assert.deepEqual(got.map((m) => m.kind), ['sys:handover_ok'], node)
    const h = await one(db, `select to_jsonb(public.asn_chat_history($1, $2, $3, '甲', 100, $4)) r`, [U1, node, PC, PID])
    assert.match(JSON.stringify(h), /sys:handover_ok/, node)
  }
})

test('實跑：同一台每小時最多 20 則', { skip }, async () => {
  const db = await boot()
  await online(db)
  for (let i = 0; i < 20; i++) assert.equal((await send(db, 'handover_ok')).notify, 'sent', `第 ${i + 1} 則`)
  assert.equal((await send(db, 'handover_ok')).notify, 'rate_limited')
  assert.equal((await rows(db)).length, 60)
})

test('靜態：壓縮通知只多 auto_noshow 那幾行；回復檔逐字等於上一版', () => {
  const fn = 'public.asn_relay_compact_notice'
  const cut = (sql) => sql.slice(sql.indexOf(`create or replace function ${fn}(`), sql.indexOf('$function$;', sql.indexOf(`create or replace function ${fn}(`)) + 11)
  const prev = cut(read('20261208160000_compact_notice_advanced_location.sql'))
  assert.equal(cut(down), prev)
  const undone = cut(read(F))
    .replace("'auto', 'auto_noshow', ", "'auto', ")
    .replace(" when 'auto_noshow' then '自動交接未完成'", '')
    .replace(/ {11}when 'auto_noshow'\n[\s\S]*?(?= {11}when 'remind_quota')/, '')
  assert.equal(undone, prev)
})

test('實跑：沒確認到新視窗的通知信不寫「已自動交接」（#3065）', { skip }, async () => {
  const db = await boot()
  await db.query(`select public.asn_relay_compact_notice(p_node => $1, p_window => '甲', p_count => 3, p_kind => 'auto_noshow', p_reason => null, p_pct => 62)`, [PC])
  const mails = (await db.query('select body from relay.messages')).rows
  assert.ok(mails.length > 0)
  assert.equal(mails[0].body, '工作電腦：甲 壓縮 3 次，自動交接未完成\\n「甲」自動交接時舊視窗已經關閉，但沒有確認到新視窗出現。\\n請到 工作電腦 看一下新視窗有沒有開起來；交接檔已經寫好。'.replaceAll('\\n', '\n'))
})

test('實跑：只能替自己這台的夥伴寄；清單外的代碼不收；回復後函式不見、整台拉信照舊', { skip }, async () => {
  const db = await boot()
  await online(db)
  assert.deepEqual(await send(db, 'handover_ok', FOREIGN), { error: 'not_found' })
  assert.deepEqual(await send(db, 'done'), { error: 'bad_request' })
  assert.deepEqual(await send(db, 'handover_ok', PID, 'nobody'), { error: 'forbidden' })
  assert.equal((await rows(db)).length, 0)
  const can = (await db.query(`select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u, has_function_privilege('service_role', $1, 'execute') s`, [SIG])).rows[0]
  assert.deepEqual(can, { a: false, u: false, s: true })
  await send(db, 'handover_ok')
  await db.exec(down)
  assert.equal((await db.query(`select to_regprocedure($1)::text r`, [SIG])).rows[0].r, null)
  assert.deepEqual((await bridgePull(db, PHN)).map((m) => m.kind), ['sys:handover_ok'], '上一版沒有那個條件')
})
