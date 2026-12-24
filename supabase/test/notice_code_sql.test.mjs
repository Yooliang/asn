import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261225110000_notice_code.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F), down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const body = (sql, name) => sql.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$function\\$;`))[0].split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const FNS = [
  ['asn_relay_send_notice', '20261216130000_notice_priority.sql'],
  ['asn_relay_inbox', '20261224150000_inbox_resume_cursor.sql'],
  ['asn_relay_inbox_agent', '20261212160000_node_kind_only.sql'],
]
const ADDED = [
  [', p_code text default null, p_params jsonb default null)', ')'],
  ["  if not coalesce(relay.notice_code_ok(p_topic, p_code, p_params), false) then\n    return jsonb_build_object('error', 'bad_code');\n  end if;\n", ''],
  [',\n      notice_code = p_code, notice_params = p_params', ''],
  ["\n      || case when m.notice_code is null then '{}'::jsonb\n         else jsonb_build_object('notice_code', m.notice_code, 'notice_params', coalesce(m.notice_params, '{}'::jsonb)) end", ''],
]

test('#6491 靜態：三支函式只多代碼與參數，其他一個字都沒動；回復檔換回上一版', () => {
  for (const [name, prev] of FNS) {
    assert.equal(ADDED.reduce((s, [a, b]) => s.replace(a, b), body(mig, name)), body(read(prev), name), name)
    assert.equal(body(down, name), body(read(prev), name), `${name} 回復`)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2', PH = 'phn1a1'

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
  for (const f of files) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('${PC}', '30家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('${PH}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機', 'android');
    update relay.nodes set last_seen_at = now();
    insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('${PH}', '手機', '0.4.0', 'online', now());`)
  return db
}
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const BODY = '30家用：夥伴「小文」在等你回答'
const send = (db, topic, code, params) => one(db, 'public.asn_relay_send_notice(p_node => $1, p_topic => $2, p_body => $3, p_limit => 100, p_code => $4, p_params => $5)', [PC, topic, BODY, code, params === null ? null : JSON.stringify(params)])
const inbox = db => one(db, 'public.asn_relay_inbox($1)', [PH])
const byAgent = async db => one(db, 'public.asn_relay_inbox_agent($1, $2)', [PH, (await inbox(db))[0].to_agent])
const CODE = 'notice.waiting.input', PARAMS = { device: '30家用', name: '小文', minutes: 2 }

test('#6491 帶代碼寄出：兩支收信都拿得到代碼與參數，中文內文照舊', { skip }, async () => {
  const db = await boot()
  assert.equal((await send(db, 'waiting', CODE, PARAMS)).notify, 'sent')
  for (const got of [await inbox(db), await byAgent(db)]) {
    assert.deepEqual(got.map(m => [m.body, m.kind, m.notice_code, m.notice_params]), [[BODY, 'notice:waiting', CODE, PARAMS]])
  }
})

test('#6491 只有代碼沒有參數：參數是空物件', { skip }, async () => {
  const db = await boot()
  assert.equal((await send(db, 'waiting', CODE, null)).notify, 'sent')
  assert.deepEqual((await inbox(db)).map(m => [m.notice_code, m.notice_params]), [[CODE, {}]])
})

test('#6491 不帶代碼的舊呼叫照舊；收信的欄位跟改之前一模一樣，舊版不會看到多的欄位', { skip }, async () => {
  const db = await boot()
  assert.equal((await one(db, 'public.asn_relay_send_notice($1, $2, $3)', [PC, 'waiting', BODY])).notify, 'sent')
  const now = [await inbox(db), await byAgent(db)]
  await db.exec(down)
  const before = [await inbox(db), await byAgent(db)]
  assert.deepEqual(now, before)
  assert.ok(now.flat().length === 2 && now.flat().every(m => !('notice_code' in m) && !('notice_params' in m)))
})

test('#6491 夥伴在等你那支照舊寄得出去', { skip }, async () => {
  const db = await boot()
  const res = await one(db, 'public.asn_relay_waiting_notice($1, $2, $3)', [PC, '小文', 'input'])
  assert.equal(res.notify, 'sent', JSON.stringify(res))
  assert.equal((await inbox(db)).length, 1)
})

test('#6491 代碼要跟種類對得上，參數只收文字與數字；不對就整則退回、不寄', { skip }, async () => {
  const db = await boot()
  const bad = [
    ['waiting', 'notice.quota.input', null], ['waiting', 'waiting.input', null], ['waiting', 'notice.waiting', null], ['waiting', 'notice.waiting.Input', null],
    ['waiting', 'notice.waiting.input.more', null], ['waiting', '', null], ['waiting', null, { name: '小文' }],
    ['waiting', CODE, ['小文']], ['waiting', CODE, '小文'], ['waiting', CODE, { name: null }], ['waiting', CODE, { name: { a: 1 } }], ['waiting', CODE, { name: true }],
    ['waiting', CODE, { '名字': '小文' }], ['waiting', CODE, { 'a b': 1 }], ['waiting', CODE, { name: 'x'.repeat(4001) }],
  ]
  for (const [topic, code, params] of bad) assert.deepEqual(await send(db, topic, code, params), { error: 'bad_code' }, `${code} ${JSON.stringify(params)?.slice(0, 40)}`)
  assert.deepEqual(await inbox(db), [])
})

test('#6491 回復後舊寫法寄得出去，再套一次也成功', { skip }, async () => {
  const db = await boot()
  await send(db, 'waiting', CODE, PARAMS)
  await db.exec(down)
  assert.equal((await one(db, 'public.asn_relay_send_notice($1, $2, $3, 100)', [PC, 'waiting', BODY])).notify, 'sent')
  assert.ok((await inbox(db)).every(m => !('notice_code' in m)))
  await db.exec(mig)
  assert.equal((await send(db, 'waiting', CODE, PARAMS)).notify, 'sent')
  assert.equal((await inbox(db)).filter(m => m.notice_code === CODE).length, 1)
})

test('#6491 寄通知仍然誰都不能直接呼叫，收信只有後台能呼叫；舊的五個參數那支不留著', { skip }, async () => {
  const db = await boot()
  const { rows } = await db.query(`select p.proname n, p.pronargs c, has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth, has_function_privilege('service_role', p.oid, 'execute') svc
    from pg_proc p where p.proname in ('asn_relay_send_notice', 'asn_relay_inbox', 'asn_relay_inbox_agent', 'notice_code_ok') order by 1`)
  assert.deepEqual(rows, [
    { n: 'asn_relay_inbox', c: 5, anon: false, auth: false, svc: true },
    { n: 'asn_relay_inbox_agent', c: 3, anon: false, auth: false, svc: true },
    { n: 'asn_relay_send_notice', c: 7, anon: false, auth: false, svc: false },
    { n: 'notice_code_ok', c: 3, anon: false, auth: false, svc: false },
  ])
})

closeAtEnd()
