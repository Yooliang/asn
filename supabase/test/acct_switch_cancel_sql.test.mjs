import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261214100000_acct_switch_cancel.sql'
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'))
const mig = read(F)
const down = rd(fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const base = read('20261021040000_asn_account_switch.sql').replace(/irori_relay_/g, 'asn_relay_').split('-- 90 天清理')[0] + 'commit;'
const prior = ['20261023160000_acct_report_vendors.sql', '20261024130000_acct_switch_signed.sql', '20261026100000_acct_switch_signed_flag.sql', '20261026200000_acct_vendor_grok.sql'].map(read)
const SIG = 'asn_relay_acct_switch_cancel(text, uuid)'

closeAtEnd()

test('靜態：只新增一支函式，不動表與其他函式；只給 service_role；回復檔只拿掉這支', () => {
  assert.equal((mig.match(/^create or replace function/gim) ?? []).length, 1)
  assert.match(mig, /create or replace function public\.asn_relay_acct_switch_cancel\(p_actor text, p_id uuid\)\n returns jsonb\n language plpgsql\n security definer\n set search_path to ''/)
  assert.doesNotMatch(mig, /drop |create table|alter table|truncate|delete from|create policy/i)
  assert.ok(mig.includes(`revoke all on function public.${SIG} from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function public.${SIG} to service_role;`))
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)\b/)
  assert.match(mig, /^begin;$/m); assert.match(mig, /^commit;$/m)
  assert.match(down, /drop function if exists public\.asn_relay_acct_switch_cancel\(text, uuid\);/)
  assert.doesNotMatch(down, /create |alter |truncate|delete from/i)
})

let PGlite = null
PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const U1 = '11111111-1111-1111-1111-111111111111'
const U2 = '22222222-2222-2222-2222-222222222222'

async function setup({ apply = true } = {}) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.tenants(id uuid primary key, owner_user uuid);
    create table relay.nodes(id text primary key, tenant_id uuid, status text default 'active', role text default 'member', owner_user uuid, bell_topic text, unique (tenant_id, id));
    create table relay.asn_presence(node text, updated_at timestamptz default now());
    create function public.asn_user_owns_node(p_user uuid, p_node text) returns boolean language sql stable security definer set search_path = '' as $$
      select p_user is not null and exists (select 1 from relay.nodes n join relay.tenants t on t.id = n.tenant_id
        where n.id = p_node and n.status = 'active' and n.owner_user = p_user and t.owner_user = p_user) $$;
    insert into relay.tenants values ('${T1}', '${U1}'), ('${T2}', '${U2}');
    insert into relay.nodes(id, tenant_id, role, owner_user, bell_topic) values ('P', '${T1}', 'member', '${U1}', 'bell-P'), ('H', '${T1}', 'owner', '${U1}', 'bell-H'), ('W', '${T1}', 'member', '${U1}', 'bell-W'),
      ('X', '${T2}', 'owner', '${U2}', 'bell-X');`)
  await db.exec(base)
  for (const p of prior) await db.exec(p)
  await db.exec(`insert into relay.asn_presence(node) values ('W');
    insert into relay.asn_accounts(node, accounts) values ('W', '[{"vendor":"claude","email":"b@x.test","plan":"max","current":false}]'::jsonb);`)
  if (apply) await db.exec(mig)
  return db
}
const q1 = async (db, sql, args = []) => (await db.query(sql, args)).rows[0]?.r
const ask = (db, actor, node = 'W', email = 'b@x.test') => q1(db, `select public.asn_relay_acct_switch($1, $2, 'claude', $3, $4::uuid) r`, [actor, node, email, U1])
const cancel = (db, actor, id) => q1(db, 'select public.asn_relay_acct_switch_cancel($1, $2::uuid) r', [actor, id])
const status = async (db, actor, id) => (await q1(db, 'select public.asn_relay_acct_switch_status($1, array[$2::uuid]) r', [actor, id])).switches[0]
const take = (db, node = 'W') => q1(db, 'select public.asn_relay_acct_switch_pending($1) r', [node])
const row = async (db, id) => (await db.query('select status, detail, done_at from relay.account_switches where id = $1', [id])).rows[0]

test('發起端取消還沒被取走的指令：變成 failed、寫原因與完成時間；那台再來取也取不到，可以馬上再送一次（不會卡在 busy）', { skip }, async () => {
  const db = await setup()
  const sent = await ask(db, 'P')
  assert.ok(sent.id, JSON.stringify(sent))
  assert.deepEqual(await ask(db, 'P'), { error: 'busy' })
  assert.deepEqual(await cancel(db, 'P', sent.id), { ok: true })
  const r = await row(db, sent.id)
  assert.equal(r.status, 'failed'); assert.equal(r.detail, '發起端取消了這次切換'); assert.ok(r.done_at)
  assert.deepEqual((await take(db)).requests, [])
  const st = await status(db, 'P', sent.id)
  assert.equal(st.status, 'failed'); assert.equal(st.detail, '發起端取消了這次切換')
  const again = await ask(db, 'P')
  assert.ok(again.id && again.id !== sent.id, JSON.stringify(again))
})

test('那台已經取走（taken）就不能取消，回 taken、指令原樣；完成的回 done 與狀態；取消兩次第二次回 done', { skip }, async () => {
  const db = await setup()
  const sent = await ask(db, 'P')
  assert.equal((await take(db)).requests.length, 1)
  assert.deepEqual(await cancel(db, 'P', sent.id), { error: 'taken' })
  assert.equal((await row(db, sent.id)).status, 'taken')
  await q1(db, "select public.asn_relay_acct_switch_result('W', $1::uuid, 'ok', null) r", [sent.id])
  assert.deepEqual(await cancel(db, 'P', sent.id), { error: 'done', status: 'ok' })
  const db2 = await setup()
  const s2 = await ask(db2, 'P')
  assert.deepEqual(await cancel(db2, 'P', s2.id), { ok: true })
  assert.deepEqual(await cancel(db2, 'P', s2.id), { error: 'done', status: 'failed' })
})

test('只有發起端能取消：同租戶別台、被切換的那台、別的租戶、不存在的編號一律 not_found，指令維持 pending', { skip }, async () => {
  const db = await setup()
  const sent = await ask(db, 'P')
  for (const actor of ['H', 'W', 'X']) assert.deepEqual(await cancel(db, actor, sent.id), { error: 'not_found' }, actor)
  assert.deepEqual(await cancel(db, 'P', 'bbbbbbbb-0000-0000-0000-000000000009'), { error: 'not_found' })
  assert.deepEqual(await q1(db, 'select public.asn_relay_acct_switch_cancel(null, $1::uuid) r', [sent.id]), { error: 'bad_request' })
  assert.deepEqual(await q1(db, "select public.asn_relay_acct_switch_cancel('P', null) r"), { error: 'bad_request' })
  assert.equal((await row(db, sent.id)).status, 'pending')
})

test('逾時的先作廢：超過 3 分鐘沒取走的指令取消時回 done（failed、原因是逾時那句）', { skip }, async () => {
  const db = await setup()
  const sent = await ask(db, 'P')
  await db.query("update relay.account_switches set created_at = now() - interval '4 minutes' where id = $1", [sent.id])
  assert.deepEqual(await cancel(db, 'P', sent.id), { error: 'done', status: 'failed' })
  assert.match((await row(db, sent.id)).detail, /3 分鐘內沒有取走/)
})

test('權限：只有 service_role 能執行，security definer、search_path 為空；套回復檔後函式消失，原本的四支不受影響', { skip }, async () => {
  const db = await setup()
  for (const role of ['anon', 'authenticated', 'service_role']) {
    const v = (await db.query(`select has_function_privilege($1, $2, 'execute') v`, [role, `public.${SIG}`])).rows[0].v
    assert.equal(v, role === 'service_role', role)
  }
  const p = (await db.query("select prosecdef, proconfig from pg_proc where proname = 'asn_relay_acct_switch_cancel'")).rows[0]
  assert.equal(p.prosecdef, true); assert.deepEqual(p.proconfig, ['search_path=""'])
  await db.exec(down)
  assert.equal((await db.query("select count(*)::int c from pg_proc where proname = 'asn_relay_acct_switch_cancel'")).rows[0].c, 0)
  const sent = await ask(db, 'P')
  assert.ok(sent.id)
  assert.equal((await status(db, 'P', sent.id)).status, 'pending')
})

test('沒套這支 migration 時取消函式不存在（確認上面的實跑測的是這支）', { skip }, async () => {
  const db = await setup({ apply: false })
  await assert.rejects(cancel(db, 'P', 'bbbbbbbb-0000-0000-0000-000000000009'), /asn_relay_acct_switch_cancel/)
})
