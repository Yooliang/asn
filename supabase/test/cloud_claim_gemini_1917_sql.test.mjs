import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const mig = read('../migrations/20261228805000_cloud_claim_gemini.sql')
const down = read('../rollback/20261228805000_cloud_claim_gemini_down.sql')

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite（pglite）'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'

test('#1917 靜態：只放寬廠牌清單，不動權限、不刪資料，版本號沒撞', () => {
  for (const f of [mig, down]) { assert.match(f, /^begin;$/m); assert.match(f, /^commit;$/m); assert.doesNotMatch(f, /delete |truncate |drop table|grant |revoke /i) }
  assert.equal(fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.startsWith('20261228805000_')).length, 1)
})

const fnFrom = (file, name) => {
  const s = read(`../migrations/${file}`)
  const at = s.indexOf(`create or replace function public.${name}(`)
  assert.ok(at >= 0, `${file} 找不到 ${name}`)
  const tag = s.slice(at).match(/\bas (\$[a-z_]*\$)/i)[1]
  const open = s.indexOf(tag, at)
  return s.slice(at, s.indexOf(tag, open + tag.length) + tag.length) + ';'
}

async function boot() {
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
  for (const f of ['20261024120000_device_code.sql', '20261214020000_cloud_claim.sql', '20261215040000_cloud_claim_muse.sql', '20261215050000_cloud_claim_self_report.sql']) await db.exec(read(`../migrations/${f}`))
  return db
}
const one = async (db, sql, params) => (await db.query(sql, params)).rows[0].r
const start = (db, n, vendor, account) =>
  one(db, 'select public.asn_device_code_start(p_ip_hash => $1, p_device_hash => $2, p_user_hash => $3, p_interval => 5, p_kind => $4, p_label => $5, p_claim_vendor => $6, p_claim_account => $7) r',
    ['ip' + n, 'dev' + n, 'usr' + n, 'cloud', '小雙', vendor, account])
const approve = (db, n, vendor, account) =>
  one(db, 'select public.asn_device_code_approve(p_user => $1, p_user_hash => $2, p_node_id => null, p_name => null, p_bell_topic => $3, p_vendor => $4, p_account => $5) r',
    [U1, 'usr' + n, 'bell' + n, vendor, account])
const defs = async db => (await db.query("select proname, pg_get_functiondef(oid) d from pg_proc where proname in ('asn_device_code_start', 'asn_device_code_approve') order by proname")).rows

test('#1917 實跑：套用前 gemini 被擋；套用後自報、核准、綁定都收；重套不變；回復後退回四家且函式和原本一字不差', { skip }, async () => {
  const db = await boot()
  const before = await defs(db)
  assert.equal((await start(db, 1, 'gemini', 'me@example.test')).error, 'bad_request')
  await db.exec(mig)
  assert.equal((await start(db, 2, 'gemini', 'me@example.test')).error, undefined)
  const a = await approve(db, 2, 'gemini', 'me@example.test')
  assert.equal(a.bind_vendor, 'gemini')
  assert.equal(a.bind_account, 'me@example.test')
  assert.equal((await start(db, 3, 'minimax', 'me@example.test')).error, 'bad_request', '沒開放的廠牌照舊不收')
  const after = await defs(db)
  await db.exec(mig)
  assert.deepEqual(await defs(db), after)
  await db.exec(down)
  assert.deepEqual(await defs(db), before)
  assert.deepEqual((await db.query("select claim_vendor, claim_account, bind_vendor, bind_account from relay.device_codes where user_hash = 'usr2'")).rows[0], { claim_vendor: null, claim_account: null, bind_vendor: null, bind_account: null })
  await start(db, 4, 'muse', 'me@example.test')
  assert.equal((await approve(db, 4, 'muse', 'me@example.test')).bind_vendor, 'muse')
})

test('#1917 線上現行的兩支函式各只有一處廠牌清單，套得上', () => {
  for (const [file, name] of [['20261223600000_ip_limits_x10.sql', 'asn_device_code_start'], ['20261227540000_device_code_approve_again.sql', 'asn_device_code_approve']]) {
    assert.equal(fnFrom(file, name).split("('claude', 'codex', 'grok', 'muse')").length, 2, name)
    const later = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql') && f > file && read(`../migrations/${f}`).includes(`create or replace function public.${name}(`))
    assert.deepEqual(later, [], `${name} 有更新的版本，這裡要改對那一版`)
  }
})
