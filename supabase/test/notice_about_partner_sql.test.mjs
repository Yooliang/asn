// #3083「在等你選」的通知記下在講哪一位夥伴：20261209000000_notice_about_partner.sql
// 靜態：交易內、權限照舊；三支函式只比上一版多這一欄；回復檔本體逐字＝上一版、不刪欄位。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈；哪幾種會記、兩支收信帶不帶得到、回復後的行為。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261209000000_notice_about_partner.sql'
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
const FNS = [
  ['public.asn_relay_waiting_notice', 'text, text, text, text, text, text', '20261208230000_handoff_wait_notice_topic.sql'],
  ['public.asn_relay_inbox', 'text, text[]', '20261208233000_chat_note.sql'],
  ['public.asn_relay_inbox_agent', 'text, text, text', '20261130300000_inbox_partner_id.sql'],
]
const ADDED = ", 'about_partner_id', m.about_partner_id"

test('靜態：交易內、權限照舊；三支函式只多這一欄；回復檔本體逐字＝上一版、不刪欄位', () => {
  assert.equal(files.filter(f => f.startsWith('20261209000000_')).length, 1, '版本號沒撞')
  for (const f of [mig, down]) {
    assert.match(f, /^begin;$/m)
    assert.match(f, /^commit;$/m)
    assert.doesNotMatch(f, /grant [^;]*to (anon|authenticated|public)/)
    assert.doesNotMatch(f, /create table|drop |create policy|truncate|delete from/i)
    for (const [name, args] of FNS) {
      assert.ok(f.includes(`revoke all on function ${name}(${args}) from public, anon, authenticated;`), name)
      assert.ok(f.includes(`grant execute on function ${name}(${args}) to service_role;`), name)
    }
  }
  assert.match(mig, /^alter table relay\.messages add column if not exists about_partner_id text;$/m)
  for (const [name, , prev] of FNS) {
    assert.equal(files.filter(f => f < F && read(f).includes(`create or replace function ${name}(`)).at(-1), prev, name)
    assert.equal(body(down, name), body(read(prev), name), `${name} 回復成上一版`)
  }
  for (const [name, , prev] of FNS.slice(1)) assert.equal(body(mig, name).replace(ADDED, ''), body(read(prev), name), name)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2', PH = 'phn1a1'
const P_HERE = 'p_' + '1'.repeat(20), P_ELSEWHERE = 'p_' + '2'.repeat(20)

async function boot() {
  const steps = [`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`]
  steps.push(...files.filter(f => f <= F).map(f => read(f).replace(/create extension if not exists \w+[^;]*;/g, '')))
  steps.push(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('${PC}', '30家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('${PH}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機', 'android');
    update relay.nodes set last_seen_at = now() where id in ('${PC}', '${PH}');
    insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('${PH}', '手機', '0.3.0', 'online', now());
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${P_HERE}', '${T1}', '${PC}', 'asn雯'), ('${P_ELSEWHERE}', '${T1}', '${PH}', '別台那位');`)
  const db = track(await PGlite.after(steps))
  return db
}

const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
// 每次先把舊信往前推，名額與「這次寄了什麼」互不影響
async function notice(db, kind, partner = P_HERE) {
  await db.query(`update relay.messages set created_at = now() - interval '2 hours', acked_at = coalesce(acked_at, now())`)
  const res = await one(db, 'public.asn_relay_waiting_notice($1, $2, $3, $4, $5, $6)', [PC, 'asn雯', kind, null, null, partner])
  const rows = (await db.query(`select to_node, to_agent, about_partner_id, from_partner_id from relay.messages where from_node = $1 and created_at > now() - interval '1 hour'`, [PC])).rows
  return { res, rows }
}
const aboutOf = rows => [...new Set(rows.map(r => r.about_partner_id))]

test('等本人選的五種記下在講哪一位，其他種類留空；兩支收信都帶得到（拿掉本張會紅）', { skip }, async () => {
  const db = await boot()
  for (const kind of ['permission', 'input', 'other', 'stuck_prompt', 'account_stuck']) {
    const { res, rows } = await notice(db, kind)
    assert.equal(res.notify, 'sent', `${kind} ${JSON.stringify(res)}`)
    assert.ok(rows.length, kind)
    assert.deepEqual(aboutOf(rows), [P_HERE], kind)
  }
  const { rows } = await notice(db, 'permission')
  const mine = rows.find(r => r.to_node === PH)
  assert.ok(mine, '手機收得到')
  for (const got of [
    await one(db, 'public.asn_relay_inbox($1)', [PH]),
    await one(db, 'public.asn_relay_inbox_agent($1, $2)', [PH, mine.to_agent]),
  ]) assert.deepEqual(got.map(m => m.about_partner_id), [P_HERE])
  for (const kind of ['partner_down', 'account_continued', 'login', 'handoff_wait', 'forward_stuck']) {
    const x = await notice(db, kind)
    assert.ok(x.rows.length, kind)
    assert.deepEqual(aboutOf(x.rows), [null], kind)
  }
})

test('沒帶代號就留空；不是寄件這台自己的夥伴照舊整則退回，不會記到別人', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(aboutOf((await notice(db, 'permission', null)).rows), [null])
  const { res, rows } = await notice(db, 'permission', P_ELSEWHERE)
  assert.equal(res.error, 'not_found')
  assert.deepEqual(rows, [])
})

test('回復後不再記、收信不再帶；欄位和舊資料還在', { skip }, async () => {
  const db = await boot()
  await notice(db, 'permission')
  await db.exec(down)
  const kept = (await db.query('select distinct about_partner_id from relay.messages where about_partner_id is not null')).rows
  assert.deepEqual(kept.map(r => r.about_partner_id), [P_HERE])
  const { rows } = await notice(db, 'permission')
  assert.deepEqual(aboutOf(rows), [null])
  const got = await one(db, 'public.asn_relay_inbox($1)', [PH])
  assert.ok(got.length && got.every(m => !('about_partner_id' in m)))
})

closeAtEnd()
