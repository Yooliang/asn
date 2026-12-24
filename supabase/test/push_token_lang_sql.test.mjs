import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LANGS } from '../../app/ui/lib/i18n/lang.mjs'

const DIR = new URL('../migrations/', import.meta.url)
const MIG = '20261225100000_push_token_lang.sql'
const PREV = '20261113200000_push_confirm.sql', BASE = '20261109100000_push_tokens.sql'
const raw = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r\n/g, '\n')
const read = f => raw(f).replace(/create extension if not exists \w+[^;]*;/g, '')
const down = fs.readFileSync(new URL(`../rollback/${MIG.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const fn = (src, name) => src.match(new RegExp(`create or replace function public\\.${name}[\\s\\S]*?\\$function\\$;`))[0].split('\n').filter(l => !l.trim().startsWith('--')).join('\n')

test('#6472 靜態：要推誰的條件一個字都沒動，只多帶語言', () => {
  const plain = fn(raw(MIG), 'asn_relay_push_targets').replaceAll(", 'lang', t.lang", '').replaceAll(", 'lang', lang", '').replace(', t.lang', '')
  assert.equal(plain, fn(raw(PREV), 'asn_relay_push_targets'))
})

test('#6472 靜態：回復檔換回上一版的兩支函式，並拿掉欄位', () => {
  assert.equal(fn(down, 'asn_relay_push_register'), fn(raw(BASE), 'asn_relay_push_register'))
  assert.equal(fn(down, 'asn_relay_push_targets'), fn(raw(PREV), 'asn_relay_push_targets'))
  assert.match(down, /drop column if exists lang;/)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PH = 'phn1a1', PH2 = 'phn2b2'
const TOK = 'f'.repeat(40) + ':APA91b_tok-1', TOK2 = 'e'.repeat(40) + ':APA91b_tok-2'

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
  for (const f of files) await db.exec(read(f))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('${PH}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機', 'android'),
      ('${PH2}', '另一支', 'k5', 'bell-ph2', 'member', '${T1}', '${U1}', 'active', '手機', 'android');`)
  return db
}
async function rpc(db, name, args) {
  const keys = Object.keys(args)
  return (await db.query(`select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}
const reg = (db, node, token, lang) => rpc(db, 'asn_relay_push_register', { p_node: node, p_token: token, ...(lang === undefined ? {} : { p_lang: lang }) })
const langs = async (db, kind) => {
  await db.exec('update relay.push_tokens set last_sent_at = null')
  return Object.fromEntries((await rpc(db, 'asn_relay_push_targets', { p_user: U1, p_kind: kind })).targets.map(t => [t.node, t.lang]))
}

test('#6472 兩支手機各自一種語言，三種通知都帶得出來', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await reg(db, PH, TOK, 'en'), { ok: true })
  assert.deepEqual(await reg(db, PH2, TOK2, 'zh-Hant'), { ok: true })
  for (const kind of ['owner_mail', 'waiting', 'confirm']) assert.deepEqual(await langs(db, kind), { [PH]: 'en', [PH2]: 'zh-Hant' }, kind)
})

test('#6472 舊版不帶語言：照舊成功，新登記是繁中；已經選英文的不會被蓋回去', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await reg(db, PH, TOK), { ok: true })
  assert.deepEqual(await langs(db, 'owner_mail'), { [PH]: 'zh-Hant' })
  await reg(db, PH, TOK, 'en')
  await reg(db, PH, TOK2)
  assert.deepEqual(await langs(db, 'owner_mail'), { [PH]: 'en' }, '換權杖沒帶語言，維持原本的')
  await reg(db, PH, TOK2, 'zh-Hant')
  assert.deepEqual(await langs(db, 'owner_mail'), { [PH]: 'zh-Hant' })
})

test('#6472 只收畫面有的那幾種語言', { skip }, async () => {
  const db = await boot()
  for (const lang of LANGS) assert.deepEqual(await reg(db, PH, TOK, lang), { ok: true }, lang)
  for (const lang of ['ja', 'EN', '', 'zh']) assert.equal((await reg(db, PH2, TOK2, lang)).error, 'bad_request', lang)
  assert.deepEqual(Object.keys(await langs(db, 'owner_mail')), [PH], '不認得的語言沒有存進去')
})

test('#6472 回復檔跑得回去：權杖還在、舊寫法能登記，再套一次也成功', { skip }, async () => {
  const db = await boot()
  await reg(db, PH, TOK, 'en')
  await db.exec(down)
  assert.deepEqual((await db.query('select node, token from relay.push_tokens')).rows, [{ node: PH, token: TOK }])
  assert.deepEqual(await reg(db, PH2, TOK2), { ok: true })
  assert.deepEqual((await rpc(db, 'asn_relay_push_targets', { p_user: U1, p_kind: 'confirm' })).targets, [{ node: PH, token: TOK }, { node: PH2, token: TOK2 }])
  await assert.rejects(reg(db, PH, TOK, 'en'), /does not exist/)
  await db.exec(read(MIG))
  assert.deepEqual(await langs(db, 'confirm'), { [PH]: 'zh-Hant', [PH2]: 'zh-Hant' })
})

test('#6472 新的登記函式只有後台能呼叫，舊的兩個參數那支不留著', { skip }, async () => {
  const db = await boot()
  const { rows } = await db.query(`select pg_get_function_identity_arguments(p.oid) args, has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth, has_function_privilege('service_role', p.oid, 'execute') svc, p.prosecdef def from pg_proc p where p.proname = 'asn_relay_push_register'`)
  assert.deepEqual(rows, [{ args: 'p_node text, p_token text, p_lang text', anon: false, auth: false, svc: true, def: true }])
})

closeAtEnd()
