import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const MIG = read('migrations/20261226610000_login_resend.sql')
const DOWN = read('rollback/20261226610000_login_resend_down.sql')
const PREV = read('migrations/20261216060000_device_key_bind_code.sql')
const fnOf = s => s.match(/create or replace function public\.asn_device_code_poll[\s\S]*?\$function\$;/)[0]

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
closeAtEnd()

const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'

async function setup(via = 'device-code') {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.tenants(id uuid primary key, owner_name text);
    create table relay.nodes(id text primary key, key_hash text not null, status text default 'active', last_seen_at timestamptz, tenant_id uuid, created_via text);
    create table relay.device_codes(id uuid primary key default gen_random_uuid(), device_hash text, interval_s int default 5, status text, node_id text, bell_topic text,
      last_poll_at timestamptz, expires_at timestamptz default now() + interval '10 minutes', bind_vendor text, bind_account text, for_node text);
    create function relay.asn_device_code_sweep() returns void language sql as $$ select $$;
    insert into relay.tenants values ('${T1}', '擁有者');
    insert into relay.nodes(id, key_hash, tenant_id, created_via) values ('n1', 'pending:x', '${T1}', '${via}');
    insert into relay.device_codes(device_hash, status, node_id, bell_topic) values ('dev1', 'approved', 'n1', 'bell-1');`)
  await db.exec(MIG)
  return db
}
const poll = async (db, keyHash, dev = 'dev1') => (await db.query('select public.asn_device_code_poll($1, $2) r', [dev, keyHash])).rows[0].r
const keyHash = async db => (await db.query(`select key_hash from relay.nodes where id = 'n1'`)).rows[0].key_hash

test('核准的回應沒送到：同一台再問一次，拿到同一個節點和新的金鑰，舊的那把不能用', { skip }, async () => {
  const db = await setup()
  const first = await poll(db, 'K1')
  assert.equal(first.status, 'approved')
  assert.deepEqual(await poll(db, 'K2'), first)
  assert.equal(await keyHash(db), 'K2')
  assert.deepEqual(await poll(db, 'K3'), first)
  assert.equal(await keyHash(db), 'K3')
})

test('金鑰用過了就不再給，用著的那把不變', { skip }, async () => {
  const db = await setup()
  await poll(db, 'K1')
  await db.exec(`update relay.nodes set last_seen_at = clock_timestamp() where id = 'n1'`)
  assert.deepEqual(await poll(db, 'K2'), { status: 'expired' })
  assert.equal(await keyHash(db), 'K1')
})

test('交出去超過一分鐘就不再給', { skip }, async () => {
  const db = await setup()
  await poll(db, 'K1')
  await db.exec(`update relay.device_codes set last_poll_at = last_poll_at - interval '61 seconds';
    update relay.nodes n set last_seen_at = c.last_poll_at from relay.device_codes c where c.node_id = n.id`)
  assert.deepEqual(await poll(db, 'K2'), { status: 'expired' })
  assert.equal(await keyHash(db), 'K1')
})

test('節點已經撤銷就不再給', { skip }, async () => {
  const db = await setup()
  await poll(db, 'K1')
  await db.exec(`update relay.nodes set status = 'left', key_hash = 'revoked:x' where id = 'n1'`)
  assert.deepEqual(await poll(db, 'K2'), { status: 'expired' })
  assert.equal(await keyHash(db), 'revoked:x')
})

test('雲端代理的加入碼照舊只能用一次', { skip }, async () => {
  const db = await setup('cloud-invite')
  assert.equal((await poll(db, 'K1')).status, 'approved')
  assert.deepEqual(await poll(db, 'K2'), { status: 'expired' })
  assert.equal(await keyHash(db), 'K1')
})

test('沒帶金鑰雜湊的重問不會動到節點；還沒核准時問太快照舊請它慢一點', { skip }, async () => {
  const db = await setup()
  await poll(db, 'K1')
  assert.deepEqual(await poll(db, null), { status: 'expired' })
  assert.equal(await keyHash(db), 'K1')
  await db.exec(`insert into relay.device_codes(device_hash, status) values ('dev2', 'pending')`)
  assert.deepEqual(await poll(db, 'K', 'dev2'), { status: 'pending' })
  assert.deepEqual(await poll(db, 'K', 'dev2'), { error: 'slow_down' })
})

test('只授權 service_role；回復檔跟上一版逐字相同，退回後交出去就作廢', { skip }, async () => {
  for (const s of [MIG, DOWN]) {
    assert.match(s, /revoke all on function public\.asn_device_code_poll\(text, text\) from public, anon, authenticated;/)
    assert.match(s, /grant execute on function public\.asn_device_code_poll\(text, text\) to service_role;/)
  }
  assert.equal(fnOf(DOWN), fnOf(PREV))
  const db = await setup()
  await db.exec(DOWN)
  await poll(db, 'K1')
  assert.deepEqual(await poll(db, 'K2'), { status: 'expired' })
  assert.equal(await keyHash(db), 'K1')
})
