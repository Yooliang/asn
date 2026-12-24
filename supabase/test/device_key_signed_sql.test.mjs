import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'

const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r\n/g, '\n').replace(/create extension if not exists \w+[^;]*;/g, '')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const D = 'wrk9b2', Z = 'hom7a1', Q = 'qqq3c4'
const A = 'a'.repeat(43), B = 'b'.repeat(43)
const fpOf = pub => createHash('sha256').update(`asn-device-fp-v1\n${pub}`).digest('hex').slice(0, 16)

closeAtEnd()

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
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '財務員');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${D}', '工作機', 'k1', 'bell-d', 'member', '${T1}', '${U1}', 'active', '電腦'),
      ('${Z}', '家用機', 'k2', 'bell-z', 'member', '${T1}', '${U1}', 'active', '電腦'),
      ('${Q}', '財務室', 'k3', 'bell-q', 'member', '${T2}', '${U2}', 'active', '電腦');`)
  return db
}
async function rpc(db, fn, args = {}) {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}
const signed = (db, node, pub, user) => rpc(db, 'asn_relay_device_key_publish_signed', { p_node: node, p_sign_pub: pub, p_platform: 'desktop', p_signed_user: user })
const unsigned = (db, node, pub) => rpc(db, 'asn_relay_device_key_publish', { p_node: node, p_sign_pub: pub, p_platform: 'desktop' })
const row = async (db, node) => (await db.query(`select sign_pub, signed_by from relay.device_keys where node = '${node}'`)).rows[0]
const trusted = (db, asker, node, pub) => rpc(db, 'asn_device_key_trusted', { p_asker: asker, p_node: node, p_sign_pub: pub })
const mails = async db => (await db.query(`select body from relay.messages where kind = 'notice:device_key' order by created_at`)).rows.map(r => r.body)

test('#4072 同一把公鑰先沒簽章、登入後補簽要寫得進去；之後沒簽章再傳不降級', { skip }, async () => {
  const db = await boot()
  await unsigned(db, D, A)
  assert.equal((await row(db, D)).signed_by, null)
  assert.equal((await signed(db, D, A, U1)).ok, true)
  assert.equal((await row(db, D)).signed_by, U1)
  assert.equal((await unsigned(db, D, A)).ok, true)
  assert.equal((await row(db, D)).signed_by, U1)
})

test('#4072 簽章的人不是這個節點的主人：當沒簽章', { skip }, async () => {
  const db = await boot()
  assert.equal((await signed(db, D, A, U2)).ok, true)
  assert.equal((await row(db, D)).signed_by, null)
})

test('#4072 已帶證明的公鑰不准用沒簽章的請求換掉；舊的三參數、兩參數版本走同一段', { skip }, async () => {
  const db = await boot()
  await signed(db, D, A, U1)
  assert.equal((await unsigned(db, D, B)).error, 'sign_required')
  assert.equal((await rpc(db, 'asn_relay_device_key_publish', { p_node: D, p_sign_pub: B })).error, 'sign_required')
  assert.equal((await signed(db, D, B, U2)).error, 'sign_required')
  assert.deepEqual(await row(db, D), { sign_pub: A, signed_by: U1 })
})

test('#4072 節點換了主人後，舊主人的證明不再擋沒簽章的新公鑰', { skip }, async () => {
  const db = await boot()
  await signed(db, D, A, U1)
  await db.exec(`update relay.nodes set owner_user = '${U2}' where id = '${D}'`)
  assert.equal((await unsigned(db, D, B)).ok, true)
  assert.deepEqual(await row(db, D), { sign_pub: B, signed_by: null })
})

test('#4072 帶簽章換公鑰：接受、當下寄一封不含指紋的通知', { skip }, async () => {
  const db = await boot()
  await signed(db, D, A, U1)
  assert.equal((await mails(db)).length, 0)
  const r = await signed(db, D, B, U1)
  assert.equal(r.ok, true)
  assert.deepEqual(await row(db, D), { sign_pub: B, signed_by: U1 })
  const m = await mails(db)
  assert.equal(m.length, 1)
  assert.match(m[0], /^工作機：換了裝置金鑰/)
  assert.doesNotMatch(m[0], /指紋|[0-9a-f]{16}|按忘記再連/)
  assert.match(m[0], /同一個帳號、已更新的 ASN 會自動接受新金鑰，不用按忘記/)
})

test('#4072 換鑰匙通知：最後一份定義 publish_signed 的 migration 講自動接受、不叫人按忘記，其餘照舊', () => {
  const defs = files.filter(f => read(f).includes('create or replace function public.asn_relay_device_key_publish_signed('))
  const at = defs.indexOf('20261216100000_device_key_notice_auto_accept.sql')
  const last = read(defs.at(-1))
  const mine = read(defs[at])
  const prev = read(defs[at - 1])
  const fn = s => s.match(/create or replace function public\.asn_relay_device_key_publish_signed\([\s\S]*?\$function\$;/)[0]
  const notice = s => fn(s).match(/'：換了裝置金鑰' \|\| E'\\n'\s*\|\| '([^']*)'/)[1]
  assert.doesNotMatch(notice(last), /認得的電腦」按忘記/)
  assert.match(notice(last), /自動接受新金鑰/)
  assert.match(notice(last), /還沒更新的電腦會先拒絕連線/)
  assert.equal(notice(mine), notice(last))
  assert.equal(fn(mine).replace(notice(mine), ''), fn(prev).replace(notice(prev), ''))
  const down = fs.readFileSync(new URL(`../rollback/${defs[at].replace('.sql', '_down.sql')}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.equal(fn(down), fn(prev))
})

test('#4072 沒登記平台的已簽章公鑰，之後沒簽章只補平台不掉簽章', { skip }, async () => {
  const db = await boot()
  await rpc(db, 'asn_relay_device_key_publish_signed', { p_node: D, p_sign_pub: A, p_platform: null, p_signed_user: U1 })
  assert.equal((await unsigned(db, D, A)).ok, true)
  assert.deepEqual((await db.query(`select platform, signed_by from relay.device_keys where node = '${D}'`)).rows[0], { platform: 'desktop', signed_by: U1 })
})

test('#4072 第一次連到：回報的指紋跟登記的公鑰對不上就照樣放指紋', { skip }, async () => {
  const db = await boot()
  await signed(db, D, A, U1)
  await rpc(db, 'asn_relay_device_key_alert', { p_node: Z, p_peer: D, p_kind: 'first', p_fp: fpOf(B) })
  const m = await mails(db)
  assert.equal(m.length, 1)
  assert.ok(m[0].includes(`指紋 ${fpOf(B)}`))
  assert.doesNotMatch(m[0], /同一個帳號/)
})

test('#4072 帶不帶證明在讀的時候比：同主人、同一把公鑰才算', { skip }, async () => {
  const db = await boot()
  await signed(db, D, A, U1)
  assert.equal(await trusted(db, Z, D, A), true)
  assert.equal(await trusted(db, Z, D, B), false, '公鑰對不上')
  assert.equal(await trusted(db, Q, D, A), false, '別人的電腦')
  await unsigned(db, Z, B)
  assert.equal(await trusted(db, D, Z, B), false, '沒簽章')
})

test('#4072 取公鑰帶 signed；第一次連到的通知對帶證明的對象不放指紋', { skip }, async () => {
  const db = await boot()
  await signed(db, D, A, U1)
  assert.deepEqual(await rpc(db, 'asn_device_key_get', { p_user: U1, p_node: D }), { sign_pub: A, signed: true })
  await unsigned(db, Z, B)
  assert.equal((await rpc(db, 'asn_device_key_get', { p_user: U1, p_node: Z })).signed, false)
  await rpc(db, 'asn_relay_device_key_alert', { p_node: Z, p_peer: D, p_kind: 'first', p_fp: fpOf(A) })
  await rpc(db, 'asn_relay_device_key_alert', { p_node: D, p_peer: Z, p_kind: 'first', p_fp: fpOf(B) })
  const m = await mails(db)
  assert.equal(m.length, 2)
  assert.doesNotMatch(m[0], /指紋/)
  assert.ok(m[1].includes(`指紋 ${fpOf(B)}`))
})

test('#4072 新函式只給 service_role', { skip }, async () => {
  const db = await boot()
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`)
    await assert.rejects(signed(db, D, A, U1), /permission denied/)
    await assert.rejects(trusted(db, Z, D, A), /permission denied/)
    await db.exec('reset role')
  }
})
