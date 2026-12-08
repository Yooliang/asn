// #3062「換班接手在等子代理」改用自己的通知種類：20261208230000_handoff_wait_notice_topic.sql
// 靜態：交易內、不動表；通知函式只比上一版多一個分支與一行註解；回復檔本體逐字＝上一版。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈；種類、網頁收不到、其他種類不變、回復後的行為。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261208230000_handoff_wait_notice_topic.sql'
const PREV_NOTICE = '20261207210000_other_account_auto.sql'
const PREV_DENY = '20261124210000_device_replace.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const body = (sql, name) => {
  const s = sql.indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 10) + 11)
}
const NOTICE = 'public.asn_relay_waiting_notice'
const DENY = 'relay.web_denied_notice'
const SIG = `${NOTICE}(text, text, text, text, text, text)`
const deniedList = sql => [...body(sql, DENY).matchAll(/'(notice:[a-z_]+)'/g)].map(m => m[1])

test('靜態：交易內、權限照舊、不動表；通知函式只多換班等待那一支；回復檔本體逐字＝上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261208230000_')).length, 1, '版本號沒撞')
  assert.equal(files.filter(f => f < F && read(f).includes(`create or replace function ${NOTICE}(`)).at(-1), PREV_NOTICE)
  assert.equal(files.filter(f => f < F && read(f).includes(`create or replace function ${DENY}(`)).at(-1), PREV_DENY)
  for (const f of [mig, down]) {
    assert.match(f, /^begin;$/m)
    assert.match(f, /^commit;$/m)
    assert.doesNotMatch(f, /grant [^;]*to (anon|authenticated|public)/)
    assert.doesNotMatch(f, /create table|drop |alter table|create policy|truncate|delete from|update relay/i)
    assert.ok(f.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
    assert.ok(f.includes(`grant execute on function ${SIG} to service_role;`))
  }
  assert.ok(mig.includes(`revoke all on function ${DENY}(text) from public, anon, authenticated;`))
  assert.deepEqual(deniedList(mig), [...deniedList(read(PREV_DENY)), 'notice:handoff_wait'], '不收清單只多一種')
  const was = body(read(PREV_NOTICE), NOTICE).split('\n')
  const now = body(mig, NOTICE).split('\n')
  assert.equal(now.length, was.length)
  const changed = now.map((l, i) => [was[i], l]).filter(([a, b]) => a !== b)
  assert.equal(changed.length, 2, '只改寄送那行和它上面的註解')
  assert.equal(changed[1][1], changed[1][0].replace(`else 'waiting' end`, `when p_kind = 'handoff_wait' then 'handoff_wait' else 'waiting' end`))
  assert.equal(body(down, NOTICE), body(read(PREV_NOTICE), NOTICE), '通知函式回復成上一版')
  assert.ok(!down.includes(`create or replace function ${DENY}(`), '不收清單不回復')
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2', PH = 'phn1a1', WEB = 'web7c7'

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
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('${PC}', '30家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('${PH}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機', 'android');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, platform, tenant_id, owner_user, status, last_seen_at, created_via) values
      ('${WEB}', '網頁', 'web:${WEB}', 'bell-web', 'web', 'member', 'web', '${T1}', '${U1}', 'active', now(), 'web-login');
    update relay.nodes set last_seen_at = now() where id in ('${PC}', '${PH}');
    insert into relay.asn_presence(node, window_name, version, status, updated_at) values
      ('${WEB}', '網頁', '0.3.0', 'online', now()), ('${PH}', '手機', '0.3.0', 'online', now());`)
  return db
}

const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
// 每次先把舊信往前推，名額與「這次寄了什麼」互不影響
async function notice(db, kind, detail = null, tool = null) {
  await db.query(`update relay.messages set created_at = now() - interval '2 hours'`)
  const res = await one(db, `${NOTICE}($1, $2, $3, $4, $5)`, [PC, 'asn雯', kind, detail, tool])
  const rows = (await db.query(`select to_node, kind, body from relay.messages where from_node = $1 and created_at > now() - interval '1 hour' order by to_node`, [PC])).rows
  return { res, rows }
}
const history = async (db, node) => JSON.stringify(await one(db, 'public.asn_chat_history($1, $2, $3, $4)', [U1, node, PC, 'ASN 通知']))
const nodesOf = rows => [...new Set(rows.map(r => r.to_node))]
const kindsOf = rows => [...new Set(rows.map(r => r.kind))]

test('換班等待用自己的種類；手機收得到，網頁沒有列、歷史也看不到（拿掉本張會紅）', { skip }, async () => {
  const db = await boot()
  // 對照組：不在不收清單的種類網頁收得到，證明這個情境真的會寄到網頁
  const seen = await notice(db, 'account_stuck')
  assert.ok(nodesOf(seen.rows).includes(WEB), '對照組要寄得到網頁')
  assert.match(await history(db, WEB), /ASN 沒有按完/)

  const { res, rows } = await notice(db, 'handoff_wait', '25', '3')
  assert.equal(res.notify, 'sent', JSON.stringify(res))
  assert.deepEqual(kindsOf(rows), ['notice:handoff_wait'])
  assert.ok(nodesOf(rows).includes(PH), `手機收得到：${JSON.stringify(nodesOf(rows))}`)
  assert.ok(!nodesOf(rows).includes(WEB), '網頁不收')
  assert.ok(!res.bell_topics.includes('bell-web'), '不敲網頁的門鈴')
  assert.match(await history(db, PH), /換班接手在等 3 個子代理做完/)
  assert.doesNotMatch(await history(db, WEB), /換班接手在等/)
})

const OTHER_CALLS = [
  ['permission', null, 'Bash'], ['input', 'Pick one', null], ['other', null, null], ['login', null, null],
  ['stuck_prompt', 'Do you want to proceed?', null], ['forward_stuck', 'frame', '3'], ['forward_stuck_manual', 'no_id', '4'],
  ['partner_down', null, '2'], ['account_continued', null, null], ['account_stuck', null, null],
]

test('其他等待種類套用前後的種類、內文、收件設備都一樣', { skip }, async () => {
  const before = await boot(f => f < F)
  const after = await boot()
  for (const [kind, detail, tool] of OTHER_CALLS) {
    const x = await notice(before, kind, detail, tool)
    const y = await notice(after, kind, detail, tool)
    assert.ok(x.rows.length, kind)
    assert.deepEqual(y.rows, x.rows, kind)
  }
  const old = await notice(before, 'handoff_wait', '25', '3')
  assert.deepEqual(kindsOf(old.rows), ['notice:waiting'], '套用前和等待確認同一種')
})

test('換班等待的名額和等待確認分開算', { skip }, async () => {
  const db = await boot()
  await notice(db, 'permission', null, 'Bash')
  const call = kind => one(db, `${NOTICE}($1, $2, $3, $4, $5)`, [PC, 'asn雯', kind, null, null])
  for (let i = 1; i < 6; i++) assert.equal((await call('permission')).notify, 'sent', `第 ${i + 1} 封`)
  assert.equal((await call('permission')).notify, 'rate_limited')
  assert.equal((await call('handoff_wait')).notify, 'sent')
})

test('回復後換班等待回到等待確認那一種；先前寄出的那則網頁仍然看不到', { skip }, async () => {
  const db = await boot()
  await notice(db, 'handoff_wait', '25', '3')
  await db.exec(down)
  assert.doesNotMatch(await history(db, WEB), /換班接手在等/)
  const { rows } = await notice(db, 'handoff_wait', '25', '3')
  assert.deepEqual(kindsOf(rows), ['notice:waiting'])
  assert.ok(!nodesOf(rows).includes(WEB))
})

closeAtEnd()
