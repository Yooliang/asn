import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const base = read('../migrations/20261024120000_device_code.sql')
const mig = read('../migrations/20261213000000_cloud_claim.sql')
const down = read('../rollback/20261213000000_cloud_claim_down.sql')

test('#3521 靜態：新函式只授權 service_role；舊的四參數 start 先拿掉再建，避免兩個同名函式讓呼叫分不清', () => {
  for (const sig of ['asn_device_code_start(text, text, text, integer, text, text)', 'asn_device_code_peek(uuid, text)',
    'asn_device_code_approve(uuid, text, text, text, text, text, text)', 'asn_device_code_poll(text, text)']) {
    assert.ok(mig.includes(`revoke all on function public.${sig} from public, anon, authenticated;`), sig)
    assert.ok(mig.includes(`grant execute on function public.${sig} to service_role;`), sig)
  }
  assert.doesNotMatch(mig, /grant execute[^;]*to (anon|authenticated|public)/)
  assert.ok(mig.indexOf('drop function if exists public.asn_device_code_start(text, text, text, integer);') < mig.indexOf('create or replace function public.asn_device_code_start('))
  assert.doesNotMatch(mig, /\b(user_code|device_code|key) text/, '資料表不得有明文欄位')
  assert.ok(mig.indexOf('drop function if exists public.asn_device_code_approve(uuid, text, text, text, text);') < mig.indexOf('create or replace function public.asn_device_code_approve('))
  assert.ok(down.includes('drop function if exists public.asn_device_code_approve(uuid, text, text, text, text, text, text);'))
  assert.ok(down.includes('drop function if exists public.asn_device_code_peek(uuid, text);'))
  assert.ok(down.includes('drop function if exists public.asn_device_code_start(text, text, text, integer, text, text);'))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite（pglite）'

const U1 = '11111111-1111-1111-1111-111111111111'
const U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const T2 = 'aaaaaaaa-0000-0000-0000-000000000002'

async function setup({ withMig = true } = {}) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.tenants(id uuid primary key, owner_user uuid, id_prefix text, status text default 'active', owner_name text);
    create table relay.nodes(id text primary key, name text, key_hash text not null, bell_topic text not null, kind text, role text default 'member',
      can_invite boolean default false, machine text, status text default 'active', last_seen_at timestamptz, tenant_id uuid, owner_user uuid,
      device_id text, created_via text, created_at timestamptz default now());
    create table relay.account_events(user_id uuid, event text, node text, detail jsonb, at timestamptz default now());
    insert into relay.tenants values ('${T1}', '${U1}', 't1-', 'active', '良糕'), ('${T2}', '${U2}', null, 'active', null);
    create function relay.asn_ensure_tenant(p_user uuid, p_x text) returns relay.tenants language sql as
      $$ select * from relay.tenants where owner_user = p_user $$;`)
  await db.exec(base)
  if (withMig) await db.exec(mig)
  return db
}
const one = async (db, sql, params) => (await db.query(sql, params)).rows[0].r
const startCloud = (db, name = '小真', dev = 'dev1', usr = 'usr1', ip = 'ip1') =>
  one(db, 'select public.asn_device_code_start(p_ip_hash => $1, p_device_hash => $2, p_user_hash => $3, p_interval => 5, p_kind => $4, p_label => $5) r', [ip, dev, usr, 'cloud', name])
const startHost = (db, dev = 'dev1', usr = 'usr1', ip = 'ip1') =>
  one(db, 'select public.asn_device_code_start(p_ip_hash => $1, p_device_hash => $2, p_user_hash => $3, p_interval => 5) r', [ip, dev, usr])
const peek = (db, user = U1, usr = 'usr1') => one(db, 'select public.asn_device_code_peek($1,$2) r', [user, usr])
const approve = (db, user = U1, usr = 'usr1', name = null) => one(db, 'select public.asn_device_code_approve($1,$2,$3,$4,$5) r', [user, usr, null, name, 'bell-1'])
const approveBind = (db, vendor, account, usr = 'usr1') => one(db, 'select public.asn_device_code_approve(p_user => $1, p_user_hash => $2, p_node_id => null, p_name => null, p_bell_topic => $3, p_vendor => $4, p_account => $5) r', [U1, usr, 'bell-1', vendor, account])
const poll = (db, dev = 'dev1', keyHash = 'KH1') => one(db, 'select public.asn_device_code_poll($1,$2) r', [dev, keyHash])
const node = async (db, id) => (await db.query('select * from relay.nodes where id = $1', [id])).rows[0]
const events = async db => (await db.query('select event, node from relay.account_events order by at')).rows

test('#3521 實跑：雲端代理自己申請、本人先看申請內容再認領、代理輪詢拿到金鑰並知道是哪個帳號認領的', { skip }, async () => {
  const db = await setup()
  assert.ok(!(await startCloud(db, ' 小真 ')).error)
  const left = await one(db, `select extract(epoch from expires_at - created_at)::int r from relay.device_codes`)
  assert.equal(left, 600, '雲端代理的設備碼 10 分鐘內有效')
  assert.deepEqual(await poll(db), { status: 'pending' })
  const p = await peek(db)
  assert.equal(p.kind, 'cloud')
  assert.equal(p.name, '小真')
  assert.ok(p.age_s >= 0 && p.age_s < 60)
  const a = await approve(db)
  assert.equal(a.name, '小真', '沒給名字就用代理自報的')
  assert.equal(a.kind, 'cloud')
  const n = await node(db, a.id)
  assert.equal(n.kind, 'cloud'); assert.equal(n.machine, '雲端代理'); assert.equal(n.created_via, 'cloud-invite')
  assert.equal(n.owner_user, U1); assert.equal(n.tenant_id, T1); assert.equal(n.can_invite, false)
  assert.match(n.key_hash, /^pending:/)
  assert.deepEqual(await events(db), [{ event: 'cloud_node_claimed', node: a.id }])
  await db.exec(`update relay.device_codes set last_poll_at = now() - interval '1 minute'`)
  assert.deepEqual(await poll(db), { status: 'approved', id: a.id, bell_topic: 'bell-1', owner_name: '良糕', bind_vendor: null, bind_account: null })
  assert.equal((await node(db, a.id)).key_hash, 'KH1')
  await db.exec(`update relay.device_codes set last_poll_at = now() - interval '1 minute'`)
  assert.deepEqual(await poll(db), { status: 'expired' }, '只交一次')
})

test('#3521 實跑：本人改的名字優先於代理自報的名字', { skip }, async () => {
  const db = await setup()
  await startCloud(db, '小真')
  const a = await approve(db, U1, 'usr1', '研究助理')
  assert.equal((await node(db, a.id)).name, '研究助理')
})

test('#3521 實跑：無畫面主機照舊——種類 other、device-code、沒給名字不核准且短碼還能再用', { skip }, async () => {
  const db = await setup()
  assert.ok(!(await startHost(db)).error)
  assert.equal(await one(db, `select extract(epoch from expires_at - created_at)::int r from relay.device_codes`), 900, '主機的維持 15 分鐘')
  assert.deepEqual(await peek(db), { kind: 'host', name: null, age_s: (await peek(db)).age_s })
  assert.deepEqual(await approve(db), { error: 'bad_request' })
  const a = await approve(db, U1, 'usr1', '無頭主機')
  const n = await node(db, a.id)
  assert.equal(n.kind, 'other'); assert.equal(n.machine, '無頭主機'); assert.equal(n.created_via, 'device-code')
  assert.equal(a.kind, 'host')
  assert.deepEqual(await events(db), [{ event: 'device_code_approved', node: a.id }])
})

test('#3521 實跑：start 的種類與名字不合格就拒絕；舊用戶端只給四個參數照樣能用', { skip }, async () => {
  const db = await setup()
  const bad = (kind, name) => one(db, 'select public.asn_device_code_start($1,$2,$3,5,$4,$5) r', ['ip9', 'd9', 'u9', kind, name])
  assert.deepEqual(await bad('server', null), { error: 'bad_request' })
  assert.deepEqual(await bad('cloud', 'x'.repeat(41)), { error: 'bad_request' })
  assert.deepEqual(await bad('cloud', 'a\u0007b'), { error: 'bad_request' })
  assert.ok(!(await one(db, 'select public.asn_device_code_start($1,$2,$3,5) r', ['ip8', 'd8', 'u8'])).error)
  assert.ok(!(await startCloud(db, '   ', 'd7', 'u7')).error, '空白名字＝沒給')
  assert.equal((await peek(db, U1, 'u7')).name, null)
})

test('#3521 實跑：偷看錯碼也算進錯碼次數，和核准共用每帳號 15 分鐘 5 次的上限', { skip }, async () => {
  const db = await setup()
  await startCloud(db)
  for (let i = 0; i < 3; i++) assert.deepEqual(await peek(db, U1, 'nope' + i), { error: 'invalid_code' })
  for (let i = 0; i < 2; i++) assert.deepEqual(await approve(db, U1, 'nope' + i, 'x'), { error: 'invalid_code' })
  assert.deepEqual(await peek(db), { error: 'rate_limited' }, '對的碼也先擋')
  assert.deepEqual(await approve(db), { error: 'rate_limited' })
  assert.equal((await peek(db, U2)).kind, 'cloud', '別的帳號不受影響')
})

test('#3521 實跑：雲端代理沿用每帳號 10 個的上限', { skip }, async () => {
  const db = await setup()
  for (let i = 0; i < 10; i++) {
    await db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, kind, tenant_id, owner_user, created_via) values ($1, 'c', 'h', 'b', 'cloud', $2, $3, 'cloud-invite')`, ['c' + i, T1, U1])
  }
  await startCloud(db)
  assert.deepEqual(await approve(db), { error: 'too_many' })
  await startHost(db, 'dev2', 'usr2', 'ip2')
  assert.ok((await approve(db, U1, 'usr2', '主機')).id, '無畫面主機不算雲端代理的名額')
})

test('#3521 實跑：認領了卻沒來領金鑰就到期的雲端代理會作廢', { skip }, async () => {
  const db = await setup()
  await startCloud(db)
  const a = await approve(db)
  await db.exec(`update relay.device_codes set expires_at = now() - interval '1 second'`)
  assert.deepEqual(await poll(db), { status: 'expired' })
  const n = await node(db, a.id)
  assert.equal(n.status, 'left')
  assert.match(n.key_hash, /^revoked:/)
})

test('#3521 實跑：回復檔套得上，回到只有四個參數的 start、沒有 peek', { skip }, async () => {
  const db = await setup()
  await startCloud(db)
  await approve(db)
  await db.exec(down)
  const fns = (await db.query(`select p.proname, pg_get_function_identity_arguments(p.oid) a from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'public' and p.proname like 'asn_device_code_%' order by 1`)).rows
  assert.deepEqual(fns.map(f => f.proname), ['asn_device_code_approve', 'asn_device_code_poll', 'asn_device_code_start'])
  assert.equal(fns.find(f => f.proname === 'asn_device_code_start').a, 'p_ip_hash text, p_device_hash text, p_user_hash text, p_interval integer')
  assert.equal((await db.query(`select count(*)::int c from relay.nodes where created_via = 'cloud-invite' and key_hash like 'pending:%'`)).rows[0].c, 0)
  assert.ok(!(await one(db, 'select public.asn_device_code_start($1,$2,$3,5) r', ['ip5', 'd5', 'u5'])).error)
})

test('#3521 實跑：從帳號卡的「雲端」格配對＝核准時綁定那個帳號，代理輪詢拿到金鑰時一併知道要回報哪個帳號；主機不能綁、格式不對不收', { skip }, async () => {
  const db = await setup()
  await startCloud(db, '小真')
  assert.deepEqual(await approveBind(db, 'claude', null), { error: 'bad_request' })
  assert.deepEqual(await approveBind(db, 'gemini', 'me@example.test'), { error: 'bad_request' })
  assert.deepEqual(await approveBind(db, 'claude', 'Me@Example.test'), { error: 'bad_request' }, '要先轉小寫')
  const a = await approveBind(db, 'claude', 'me@example.test')
  assert.equal(a.bind_vendor, 'claude'); assert.equal(a.bind_account, 'me@example.test')
  await db.exec(`update relay.device_codes set last_poll_at = now() - interval '1 minute'`)
  const p = await poll(db)
  assert.equal(p.status, 'approved'); assert.equal(p.bind_vendor, 'claude'); assert.equal(p.bind_account, 'me@example.test')
  await startHost(db, 'dev2', 'usr2')
  assert.deepEqual(await approveBind(db, 'claude', 'me@example.test', 'usr2'), { error: 'bad_request' })
  await assert.rejects(db.exec(`update relay.device_codes set bind_vendor = 'claude', bind_account = null`))
  await assert.rejects(db.exec(`update relay.device_codes set bind_vendor = null, bind_account = 'me@example.test'`))
})
