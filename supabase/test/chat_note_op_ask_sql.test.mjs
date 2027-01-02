// #3163 對話系統小字多兩類：20261209100000_chat_note_op_ask.sql
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CHAT_NOTE_TEXT } from '../../app/ui/lib/chat/chat-note.mjs'

closeAtEnd()
const F = '20261209100000_chat_note_op_ask.sql'
const PREV = '20261208233000_chat_note.sql'
const SIG = 'public.asn_relay_chat_note(text, text, text)'
const DIR = new URL('../migrations/', import.meta.url)
const rd = (s) => s.replace(/\r+\n/g, '\n')
const read = (f) => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const LATEST = files.filter((f) => read(f).includes('create or replace function relay.chat_note_text(')).at(-1)
const fn = (sql, name) => {
  const s = sql.indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 5) + 11)
}
const golden = JSON.parse(fs.readFileSync(new URL('../../app/test/golden/op-note-3163.json', import.meta.url), 'utf8'))
const CODES = [...new Set(['handover_ok', 'handover_noshow', 'handover_kept', 'ask_allowed', 'ask_allowed_always', 'ask_denied', 'op_failed', ...[...golden.reasons, ...golden.queued].map((r) => r.code)])]

test('靜態：回復檔兩支函式逐字等於上一版；版本號沒撞；只開給 service_role', () => {
  assert.equal(files.filter((f) => f.startsWith('20261209100000_')).length, 1)
  for (const name of ['relay.chat_note_text', 'public.asn_relay_chat_note']) assert.equal(fn(down, name), fn(read(PREV), name), name)
  assert.ok(read(F).includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
  assert.ok(read(F).includes(`grant execute on function ${SIG} to service_role;`))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2', PHN = 'phn7a1'
const PID = 'p_0123456789abcdef0123'
const PUB = 'a'.repeat(43)

async function boot(upTo = F) {
  const steps = [`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`, ...files.filter((f) => f <= upTo).map((f) => read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))]
  const db = track(await PGlite.after(steps))
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PC}', '工作電腦', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦'),
      ('${PHN}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機');
    insert into relay.device_keys(node, tenant_id, sign_pub) values ('${PC}', '${T1}', '${PUB}');
    do $$ begin if to_regprocedure('public.asn_relay_dm_rooms_set(uuid, boolean)') is not null then perform public.asn_relay_dm_rooms_set('${U1}', false); end if; end $$;
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${PID}', '${T1}', '${PC}', '甲');`)
  return db
}
const send = async (db, code) => (await db.query('select public.asn_relay_chat_note($1, $2, $3) r', [PC, PID, code])).rows[0].r
const online = (db) => db.exec(`insert into relay.asn_presence(node, window_name, version, status) values ('${PC}', '工作電腦-ASN', '0.3.0', 'online'), ('${PHN}', '手機-ASN', '0.3.0', 'online')`)
const rows = async (db) => (await db.query('select id, fanout_id, kind, body from relay.messages')).rows

test('實跑：每個代碼的句子和畫面那份逐字相同；允許／拒絕不接名字；回傳編號就是那一則', { skip }, async () => {
  const db = await boot(LATEST)
  for (const hasAsn of [false, true]) {
    if (hasAsn) await online(db)
    for (const code of CODES) {
      await db.exec('delete from relay.messages')
      const r = await send(db, code)
      assert.equal(r.notify, 'sent', `${code} ${JSON.stringify(r)}`)
      const got = await rows(db)
      assert.ok(got.length >= 1, code)
      for (const m of got) {
        assert.equal(m.kind, `sys:${code}`)
        assert.equal(m.body, (code.startsWith('ask_') ? '' : '甲') + CHAT_NOTE_TEXT[code], code)
        assert.equal(m.fanout_id ?? m.id, r.id, code)
      }
    }
  }
  assert.deepEqual(Object.keys(CHAT_NOTE_TEXT).sort(), [...CODES].sort())
})

test('實跑：操作失敗與允許／拒絕合用每小時 20 則，超過回沒記到；換班結果另算，兩邊互不擠', { skip }, async () => {
  const db = await boot()
  await online(db)
  const mix = ['ask_allowed', 'ask_denied', 'op_failed', 'fail_busy']
  for (let i = 0; i < 20; i++) assert.equal((await send(db, mix[i % 4])).notify, 'sent', `第 ${i + 1} 則`)
  for (const code of mix) assert.equal((await send(db, code)).notify, 'rate_limited', code)
  // 寄信本身另有「同一台每分鐘 30 封」的上限，和這裡要驗的每小時額度無關：把前面那批挪出這一分鐘
  await db.exec(`update relay.messages set created_at = now() - interval '2 minutes'`)
  for (let i = 0; i < 20; i++) assert.equal((await send(db, 'handover_ok')).notify, 'sent', `換班第 ${i + 1} 則`)
  assert.equal((await send(db, 'handover_kept')).notify, 'rate_limited')
  // 反過來：換班那份滿了，另一份騰出一格照樣記得到
  await db.exec(`delete from relay.messages where kind not like 'sys:handover%'`)
  assert.equal((await send(db, 'ask_allowed')).notify, 'sent')
})

test('實跑：權限不變；回復後新代碼不收、換班結果照寄', { skip }, async () => {
  const db = await boot()
  await online(db)
  const can = (await db.query(`select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u, has_function_privilege('service_role', $1, 'execute') s`, [SIG])).rows[0]
  assert.deepEqual(can, { a: false, u: false, s: true })
  await db.exec(down)
  assert.deepEqual(await send(db, 'ask_allowed'), { error: 'bad_request' })
  assert.equal((await send(db, 'handover_ok')).notify, 'sent')
})
