import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const base = read('../migrations/20261024120000_device_code.sql')
const claim = read('../migrations/20261214020000_cloud_claim.sql')
const mig = read('../migrations/20261215040000_cloud_claim_muse.sql')
const down = read('../rollback/20261215040000_cloud_claim_muse_down.sql')

test('#3835 靜態：綁定檢查與核准函式都收 muse，回復檔回到三家，版本號沒撞', () => {
  assert.ok(mig.includes("bind_vendor in ('claude', 'codex', 'grok', 'muse')"))
  assert.ok(mig.includes("p_vendor not in ('claude', 'codex', 'grok', 'muse')"))
  assert.ok(down.includes("bind_vendor in ('claude', 'codex', 'grok')"))
  assert.ok(down.includes("p_vendor not in ('claude', 'codex', 'grok')"))
  assert.doesNotMatch(down, /'muse'\)/)
  const files = fs.readdirSync(new URL('../migrations/', import.meta.url))
  assert.equal(files.filter(f => f.startsWith('20261215040000_')).length, 1, '版本號沒撞')
  assert.ok(files.every(f => f <= '20261215040000_cloud_claim_muse.sql'), '時間戳晚於現有全部')
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite（pglite）'

const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'

async function setup() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.tenants(id uuid primary key, owner_user uuid, id_prefix text, status text default 'active', owner_name text);
    create table relay.nodes(id text primary key, name text, key_hash text not null, bell_topic text not null, kind text, role text default 'member',
      can_invite boolean default false, machine text, status text default 'active', last_seen_at timestamptz, tenant_id uuid, owner_user uuid,
      device_id text, created_via text, created_at timestamptz default now());
    create table relay.account_events(user_id uuid, event text, node text, detail jsonb, at timestamptz default now());
    insert into relay.tenants values ('${T1}', '${U1}', 't1-', 'active', '良糕');
    create function relay.asn_ensure_tenant(p_user uuid, p_x text) returns relay.tenants language sql as
      $$ select * from relay.tenants where owner_user = p_user $$;`)
  await db.exec(base)
  await db.exec(claim)
  await db.exec(mig)
  return db
}
const one = async (db, sql, params) => (await db.query(sql, params)).rows[0].r
const startCloud = (db, dev, usr) =>
  one(db, 'select public.asn_device_code_start(p_ip_hash => $1, p_device_hash => $2, p_user_hash => $3, p_interval => 5, p_kind => $4, p_label => $5) r', ['ip-' + usr, dev, usr, 'cloud', '芋圓'])
const approveBind = (db, vendor, account, usr) => one(db, 'select public.asn_device_code_approve(p_user => $1, p_user_hash => $2, p_node_id => null, p_name => null, p_bell_topic => $3, p_vendor => $4, p_account => $5) r', [U1, usr, 'bell-' + usr, vendor, account])
const poll = (db, dev) => one(db, 'select public.asn_device_code_poll($1,$2) r', [dev, 'KH-' + dev])

test('#3835 實跑：核准時綁 muse 帳號收得下，代理輪詢拿金鑰時一併知道要回報 muse 帳號', { skip }, async () => {
  const db = await setup()
  await startCloud(db, 'dev1', 'usr1')
  assert.deepEqual(await approveBind(db, 'gemini', 'me@example.test', 'usr1'), { error: 'bad_request' }, '沒開放的廠牌照舊不收')
  const a = await approveBind(db, 'muse', 'me@example.test', 'usr1')
  assert.equal(a.bind_vendor, 'muse')
  assert.equal(a.bind_account, 'me@example.test')
  assert.equal(a.kind, 'cloud')
  await db.exec(`update relay.device_codes set last_poll_at = now() - interval '1 minute'`)
  const p = await poll(db, 'dev1')
  assert.equal(p.status, 'approved')
  assert.equal(p.bind_vendor, 'muse')
  assert.equal(p.bind_account, 'me@example.test')
  await db.exec(`update relay.device_codes set bind_vendor = 'muse', bind_account = 'two@example.test'`)
  await assert.rejects(db.exec(`update relay.device_codes set bind_vendor = 'gemini', bind_account = 'me@example.test'`))
})

test('#3835 實跑：回復檔套得上，muse 綁定清掉、核准不再收 muse，原本三家照舊', { skip }, async () => {
  const db = await setup()
  await startCloud(db, 'dev1', 'usr1')
  const a = await approveBind(db, 'muse', 'me@example.test', 'usr1')
  assert.equal(a.bind_vendor, 'muse')
  await db.exec(down)
  const row = (await db.query('select bind_vendor, bind_account from relay.device_codes')).rows[0]
  assert.deepEqual(row, { bind_vendor: null, bind_account: null })
  await startCloud(db, 'dev2', 'usr2')
  assert.deepEqual(await approveBind(db, 'muse', 'me@example.test', 'usr2'), { error: 'bad_request' })
  const b = await approveBind(db, 'claude', 'me@example.test', 'usr2')
  assert.equal(b.bind_vendor, 'claude')
})
