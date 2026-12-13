import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const base = read('../migrations/20261024120000_device_code.sql')
const claim = read('../migrations/20261214020000_cloud_claim.sql')
const muse = read('../migrations/20261215040000_cloud_claim_muse.sql')
const mig = read('../migrations/20261215050000_cloud_claim_self_report.sql')
const down = read('../rollback/20261215050000_cloud_claim_self_report_down.sql')

test('#3835 C 靜態：自報欄約束收四家、核准不一致有專門錯誤碼、版本號沒撞', () => {
  assert.ok(mig.includes("claim_vendor in ('claude', 'codex', 'grok', 'muse')"))
  assert.ok(mig.includes("'account_mismatch'"))
  const START8 = 'public.asn_device_code_start(text, text, text, integer, text, text, text, text)'
  assert.ok(mig.includes(`revoke all on function ${START8} from public, anon, authenticated;`), '八參數開申請只關給後台')
  assert.ok(mig.includes(`grant execute on function ${START8} to service_role;`))
  assert.ok(down.includes('drop column if exists claim_vendor'))
  const files = fs.readdirSync(new URL('../migrations/', import.meta.url))
  assert.equal(files.filter(f => f.startsWith('20261215050000_')).length, 1, '版本號沒撞')
  assert.ok(files.filter(f=>f.endsWith('.sql')).sort().at(-1) >= '20261215050000_cloud_claim_self_report.sql', '排在既有 migration 後面')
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
    create table relay.asn_user_accounts(user_id uuid, vendor text, account text, primary key (user_id, vendor, account));
    insert into relay.tenants values ('${T1}', '${U1}', 't1-', 'active', '良糕');
    create function relay.asn_ensure_tenant(p_user uuid, p_x text) returns relay.tenants language sql as
      $$ select * from relay.tenants where owner_user = p_user $$;`)
  await db.exec(base)
  await db.exec(claim)
  await db.exec(muse)
  await db.exec(mig)
  return db
}
const one = async (db, sql, params) => (await db.query(sql, params)).rows[0].r
const start = (db, dev, usr, kind, vendor, account) =>
  one(db, 'select public.asn_device_code_start(p_ip_hash => $1, p_device_hash => $2, p_user_hash => $3, p_interval => 5, p_kind => $4, p_label => $5, p_claim_vendor => $6, p_claim_account => $7) r',
    ['ip-' + usr, dev, usr, kind, '芋圓', vendor, account])
const peek = (db, usr) => one(db, 'select public.asn_device_code_peek($1,$2) r', [U1, usr])
const approve = (db, usr, vendor, account) =>
  one(db, 'select public.asn_device_code_approve(p_user => $1, p_user_hash => $2, p_node_id => null, p_name => null, p_bell_topic => $3, p_vendor => $4, p_account => $5) r',
    [U1, usr, 'bell-' + usr, vendor, account])

test('#3835 C 實跑：自報存進申請、peek 回核對資料與新舊兩態、核准一致才綁', { skip }, async () => {
  const db = await setup()
  await start(db, 'dev1', 'usr1', 'cloud', 'muse', 'me@example.test')
  const p1 = await peek(db, 'usr1')
  assert.equal(p1.claim_vendor, 'muse')
  assert.equal(p1.claim_account, 'me@example.test')
  assert.equal(p1.account_state, 'new', '帳號頁還沒有這個帳號')
  await db.exec(`insert into relay.asn_user_accounts values ('${U1}', 'muse', 'me@example.test')`)
  assert.equal((await peek(db, 'usr1')).account_state, 'existing', '已綁過先講清楚，不擋')
  const a = await approve(db, 'usr1', 'muse', 'me@example.test')
  assert.equal(a.bind_vendor, 'muse')
  assert.equal(a.bind_account, 'me@example.test')
})

test('#3835 C 實跑：核准帶的和自報不一致不核准也不綁，申請還在；沒按完成不綁', { skip }, async () => {
  const db = await setup()
  await start(db, 'dev1', 'usr1', 'cloud', 'muse', 'me@example.test')
  assert.deepEqual(await approve(db, 'usr1', 'muse', 'other@example.test'), { error: 'account_mismatch' })
  assert.deepEqual(await approve(db, 'usr1', 'claude', 'me@example.test'), { error: 'account_mismatch' })
  const row = (await db.query('select status, bind_vendor, bind_account from relay.device_codes')).rows[0]
  assert.deepEqual(row, { status: 'pending', bind_vendor: null, bind_account: null }, '不一致什麼都沒綁、碼還能用')
  const a = await approve(db, 'usr1', null, null)
  assert.equal(a.bind_vendor, null, '沒帶帳號核准照舊不綁，自報不會自己變綁定')
  assert.equal(a.bind_account, null)
})

test('#3835 C 實跑：主機帶身分、廠牌沒開放、信箱格式與長度不合格都拒', { skip }, async () => {
  const db = await setup()
  assert.deepEqual(await start(db, 'dev1', 'usr1', null, 'muse', 'me@example.test'), { error: 'bad_request' }, '主機申請不帶身分')
  assert.deepEqual(await start(db, 'dev2', 'usr2', 'cloud', 'gemini', 'me@example.test'), { error: 'bad_request' })
  assert.deepEqual(await start(db, 'dev3', 'usr3', 'cloud', 'muse', 'Me@Example.test'), { error: 'bad_request' }, '沒轉小寫的直接進資料庫也拒')
  assert.deepEqual(await start(db, 'dev4', 'usr4', 'cloud', 'muse', 'a'.repeat(110) + '@example.test'), { error: 'bad_request' }, '超過 120 字拒')
  assert.deepEqual(await start(db, 'dev5', 'usr5', 'cloud', 'muse', null), { error: 'bad_request' }, '只帶一半拒')
  await start(db, 'dev6', 'usr6', 'cloud', 'muse', 'me@example.test')
  await assert.rejects(db.exec(`update relay.device_codes set claim_vendor = 'gemini', claim_account = 'me@example.test'`))
})

test('#3835 C 實跑：回復檔套得上，自報欄拿掉、核准回到第一張（muse 照收）', { skip }, async () => {
  const db = await setup()
  await start(db, 'dev1', 'usr1', 'cloud', 'muse', 'me@example.test')
  await db.exec(down)
  const cols = (await db.query(`select column_name from information_schema.columns where table_schema = 'relay' and table_name = 'device_codes' and column_name like 'claim_%'`)).rows
  assert.deepEqual(cols, [])
  const starts = (await db.query(`select p.pronargs from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'asn_device_code_start' order by p.pronargs`)).rows
  assert.deepEqual(starts, [{ pronargs: 6 }], '回復後開申請只剩六參數版')
  const a = await approve(db, 'usr1', 'muse', 'me@example.test')
  assert.equal(a.bind_vendor, 'muse', '回復後第一張的 muse 綁定還在')
})
