import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { TEXT as KNOWN } from '../../app/ui/lib/device/known-peers.mjs'
import { DEVICE_TEXT } from '../../app/ui/lib/device/device-order.mjs'
import { SETTING_CATS } from '../../app/ui/lib/settings/settings-cats.mjs'

const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r\n/g, '\n').replace(/create extension if not exists \w+[^;]*;/g, '')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const D = 'wrk9b2', Z = 'hom7a1', Q = 'qqq3c4'
const A = 'a'.repeat(43)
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
const mails = async (db, topic = 'device_key') => (await db.query(`select body from relay.messages where kind = $1 order by created_at`, [`notice:${topic}`])).rows.map(r => r.body)

const DEVICES = SETTING_CATS.find(c => c.key === 'devices').title

test('設備金鑰變了：信裡叫人去的地方，設定裡真的有', { skip }, async () => {
  const db = await boot()
  await rpc(db, 'asn_relay_device_key_alert', { p_node: Z, p_peer: D, p_kind: 'changed', p_fp: fpOf(A) })
  assert.deepEqual(await mails(db), [
    `家用機：「工作機」的設備金鑰變了\n新指紋 ${fpOf(A)}，已拒絕連線。如果是你重裝了那台，請到「家用機」的設定 → ${DEVICES}，開「工作機」的「${DEVICE_TEXT.detail}」按「${KNOWN.reaccept}」，再連一次；不是的話請不要按，並檢查登入帳號的安全。`,
  ])
})

test('沒登記過的設備第一次連到：不叫人去按已經不在的「忘記」', { skip }, async () => {
  const db = await boot()
  await rpc(db, 'asn_relay_device_key_alert', { p_node: Z, p_peer: D, p_kind: 'first', p_fp: fpOf(A) })
  assert.deepEqual(await mails(db), [
    `家用機：「工作機」第一次連到「家用機」\n已記住它的設備金鑰（指紋 ${fpOf(A)}）。如果不是你，請檢查登入帳號的安全。`,
  ])
})

test('ASN 意外關閉、回信寄件匣壞了：第一行寫是哪一台；沒取名的設備也認得出來', { skip }, async () => {
  const db = await boot()
  await db.exec(`update relay.nodes set name = '' where id = '${D}'`)
  for (const node of [Z, D]) {
    assert.equal((await rpc(db, 'asn_relay_app_crash_notice', { p_node: node })).notify, 'sent')
    assert.equal((await rpc(db, 'asn_relay_outbox_bad_notice', { p_node: node })).notify, 'sent')
  }
  assert.deepEqual(await mails(db, 'app_crash'), ['家用機', '電腦（K9B2）'].map(n => `${n}：ASN 剛才意外關閉，現在已重新開啟\n關閉期間夥伴會顯示離線，請到名單確認它們都回來了。`))
  assert.deepEqual(await mails(db, 'outbox_bad'), ['家用機', '電腦（K9B2）'].map(n => `${n}：回信寄件匣檔案壞了\n裡面還沒寄出的回信無法再寄，可能有夥伴的回信沒送到對方。`))
})

test('後台現在會寄的通知，沒有一種叫人去「認得的電腦」，也沒有一種只寫「這台電腦」', { skip }, async () => {
  const db = await boot()
  const { rows } = await db.query(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'relay') and p.prosrc ~ 'send_notice\\(' and p.prosrc ~ '認得的電腦|這台電腦'`)
  assert.deepEqual(rows, [])
})

test('rollback 換回套用前的那幾份', { skip }, async () => {
  const db = await boot()
  const src = async () => (await db.query(`select proname, prosrc from pg_proc where proname in ('asn_relay_device_key_alert', 'asn_relay_app_crash_notice', 'asn_relay_outbox_bad_notice') order by 1`)).rows.map(r => r.prosrc.trim())
  const now = await src()
  await db.exec(fs.readFileSync(new URL('../rollback/20261224487800_notice_say_where_down.sql', import.meta.url), 'utf8'))
  const was = [['asn_relay_app_crash_notice', '20261209300000_app_crash_notice.sql'], ['asn_relay_device_key_alert', '20261216050000_device_key_signed.sql'], ['asn_relay_outbox_bad_notice', '20261112900000_outbox_bad_notice.sql']]
    .map(([fn, f]) => read(f).split(`function public.${fn}(`)[1].split(/\bas \$\w*\$/)[1].split(/\$\w*\$/)[0].trim())
  assert.deepEqual(await src(), was)
  now.forEach((s, i) => assert.notEqual(s, was[i]))
})
