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
const mails = async db => (await db.query(`select body from relay.messages where kind = 'notice:device_key' order by created_at`)).rows.map(r => r.body)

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

test('後台現在會寄的通知，沒有一種還叫人去「認得的電腦」', { skip }, async () => {
  const db = await boot()
  const { rows } = await db.query(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'relay') and p.prosrc like '%認得的電腦%'`)
  assert.deepEqual(rows, [])
})

test('rollback 換回套用前的那一份', { skip }, async () => {
  const db = await boot()
  const src = async () => (await db.query(`select prosrc from pg_proc where proname = 'asn_relay_device_key_alert'`)).rows[0].prosrc
  const now = await src()
  await db.exec(fs.readFileSync(new URL('../rollback/20261224487800_device_key_notice_place_down.sql', import.meta.url), 'utf8'))
  const old = read('20261216050000_device_key_signed.sql').split('function public.asn_relay_device_key_alert(')[1].split('$function$')[1]
  assert.notEqual(now, old)
  assert.equal(await src(), old)
})
