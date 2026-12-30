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

const changed = db => rpc(db, 'asn_relay_device_key_alert', { p_node: Z, p_peer: D, p_kind: 'changed', p_fp: fpOf(A) })
const seen = (db, name, kind) => db.query(`insert into relay.asn_presence (node, window_name, kind, version, status) values ($1, $2, $3, '0.4.19', 'online')`, [Z, name, kind])
const SCREEN = `家用機：「工作機」的設備金鑰變了\n新指紋 ${fpOf(A)}，已拒絕連線。如果是你重裝了那台，請到「家用機」的設定 → 設備，開「工作機」的「詳情」按「重新認這台」，再連一次；不是的話請不要按，並檢查登入帳號的安全。`

test('沒有畫面的主機收到金鑰變了：不叫人去它沒有的設定頁，說明做得到的辦法', { skip }, async () => {
  const db = await boot()
  await seen(db, 'main', 'headless')
  assert.equal((await changed(db)).notify, 'sent')
  assert.deepEqual(await mails(db), [
    `家用機：「工作機」的設備金鑰變了\n新指紋 ${fpOf(A)}，已拒絕連線。「家用機」沒有畫面，不能在那台重新認它。如果是你重裝了「工作機」，請把它的 ASN 更新到最新版、登入同一個帳號，再連一次就會自動認得；不是的話，請檢查登入帳號的安全。`,
  ])
})

test('同一台也開著有畫面的 ASN，或還沒回報過：照舊叫人到設定按「重新認這台」', { skip }, async () => {
  const db = await boot()
  await changed(db)
  await db.exec('delete from relay.device_key_alerts; delete from relay.messages')
  await seen(db, 'main', 'headless')
  await seen(db, 'win', null)
  await changed(db)
  assert.deepEqual(await mails(db), [SCREEN])
})

test('訂閱失效：叫人去的是設定裡真的有的「帳號」頁', { skip }, async () => {
  const db = await boot()
  const row = { vendor: 'claude', email: 'a@x.test', plan: 'pro', current: true, sub_state: 'lapsed' }
  assert.equal((await rpc(db, 'asn_relay_acct_report', { p_node: Z, p_accounts: JSON.stringify([row]) })).count, 1)
  assert.deepEqual(await mails(db, 'subscription'), ['家用機：Claude 訂閱已失效\n帳號 a@x.test 的訂閱已失效，這台的 Claude 夥伴會停擺。請到設定 → 帳號切換帳號，或去續訂。'])
})

test('後台會寄的通知，不再出現已經沒有的「設備與帳號」和「按忘記」', { skip }, async () => {
  const db = await boot()
  const { rows } = await db.query(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'relay') and p.prosrc ~ 'send_notice\\(' and p.prosrc ~ '設備與帳號|按忘記'`)
  assert.deepEqual(rows, [])
})

test('rollback 換回套用前的三份，也拿掉新加的那支', { skip }, async () => {
  const db = await boot()
  await db.exec(fs.readFileSync(new URL('../rollback/20261226503000_notice_real_place_down.sql', import.meta.url), 'utf8'))
  for (const [fn, f] of [['asn_relay_device_key_alert', '20261224487900_device_key_repaired_notice.sql'], ['asn_relay_acct_report', '20261209200000_acct_quota_fail.sql'], ['asn_relay_device_key_publish_signed', '20261216100000_device_key_notice_auto_accept.sql']]) {
    const plain = t => t.split('\n').filter(l => !/^\s*--/.test(l)).join('\n')
    const was = read(f).split(`public.${fn}(`)[1].split('$function$')[1]
    assert.equal((await db.query('select prosrc from pg_proc where proname = $1', [fn])).rows[0].prosrc, plain(was), fn)
  }
  assert.equal((await db.query(`select 1 from pg_proc where proname = 'node_no_screen'`)).rows.length, 0)
  await seen(db, 'main', 'headless')
  await changed(db)
  assert.deepEqual(await mails(db), [SCREEN])
})
