import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const stop = read('../migrations/20261228803000_partner_op_interrupt.sql')
const mig = read('../migrations/20261229830000_partner_op_new_chat.sql')
const down = read('../rollback/20261229830000_partner_op_new_chat_down.sql')
const now = read('../migrations/20261227560000_launch_and_op_again.sql')

test('#8770 靜態：只多一個動作，不動權限；回復檔不刪資料', () => {
  for (const f of [mig, down]) { assert.match(f, /^begin;$/m); assert.match(f, /^commit;$/m); assert.doesNotMatch(f, /delete |truncate |drop table|grant |revoke /i) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const PID = 'p_00000000000000008770'

async function boot() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, tenant_id uuid, status text default 'active', owner_user uuid, name text, launcher jsonb, bell_topic text, last_seen_at timestamptz default now());
    create table relay.partners(partner_id text primary key, tenant_id uuid, node text, current_name text, current_session text, engine text, updated_at timestamptz default now());
    create table relay.partner_names(partner_id text, name text, renamed_at timestamptz default now());
    create table relay.roster(node text, name text, engine text, seen_at timestamptz default now());
    create function relay.online_window() returns interval language sql immutable as $$ select interval '3 minutes' $$;
    create function relay.node_online(p_node text) returns boolean language sql stable as $$ select true $$;
    create function relay.valid_model_id(p text) returns boolean language sql immutable as $$ select p ~ '^[a-z]' $$;
    create function relay.partner_resolve(p_node text, p_name text, p_now boolean) returns text language sql stable as $$ select partner_id from relay.partners where node = p_node and current_name = p_name $$;
    create function public.asn_relay_is_reserved_name(p_name text) returns boolean language sql immutable as $$ select false $$;
    create function public.asn_user_owns_node(p_user uuid, p_node text) returns boolean language sql stable as
      $$ select exists (select 1 from relay.nodes n where n.id = p_node and n.status = 'active' and n.owner_user = p_user) $$;
    create function public.asn_relay_launch_name_ok(p_name text) returns boolean language sql immutable as $$ select true $$;
    insert into relay.nodes(id, tenant_id, owner_user, name, launcher, bell_topic) values
      ('P','${T1}','${U1}','手機', null, 'bell-P'), ('H','${T1}','${U1}','家用機', '{"profiles":[]}', 'bell-H'), ('N','${T1}','${U1}','沒開放', null, 'bell-N');
    insert into relay.partners(partner_id, tenant_id, node, current_name, engine) values ('${PID}','${T1}','H','Gemini','gemini');
    insert into relay.roster(node, name, engine) values ('H','Gemini','gemini'), ('N','Grok','grok');`)
  await db.exec(read('../migrations/20261022120000_partner_ops.sql'))
  for (const f of ['20261028100000_partner_ops_remove.sql', '20261130600000_partner_ops_partner_id.sql']) await db.exec(read(`../migrations/${f}`))
  await db.exec(now.match(/alter table relay\.partner_ops add column.*\n.*partner_ops_client_uidx.*\n/)[0])
  const at = now.indexOf('drop function if exists public.asn_relay_partner_op(')
  await db.exec(now.slice(at, now.indexOf('commit;', at)))
  await db.exec(stop)
  const body = async () => (await db.query("select pg_get_functiondef(p.oid) d from pg_proc p where p.proname = 'asn_relay_partner_op'")).rows[0].d
  const before = await body()
  await db.exec(mig)
  const op = async o =>
    (await db.query('select public.asn_relay_partner_op($1,$2,$3,$4,$5,$6,$7,$8,$9) r', ['P', U1, 'H', null, o, null, null, null, PID])).rows[0].r
  return { db, op, body, before }
}

test('#8770 實跑：開新對話收得下；還在寫交接時要等；別的動作照常', { skip }, async () => {
  const { db, op } = await boot()
  const r = await op('new_chat')
  assert.deepEqual((await db.query('select op, status, partner_id from relay.partner_ops where id = $1', [r.id])).rows[0], { op: 'new_chat', status: 'pending', partner_id: PID })
  await db.exec("update relay.partner_ops set status = 'ok', done_at = now()")
  assert.ok((await op('handover')).id)
  await db.exec("update relay.partner_ops set status = 'taken' where op = 'handover'")
  assert.equal((await op('new_chat')).error, 'busy')
  assert.ok((await op('interrupt')).id)
  assert.equal((await op('bogus')).error, 'bad_request')
})

test('#8770 實跑：函式只差那一處；重跑不變；回復檔換得回原樣，已有的紀錄留著、之後不再收', { skip }, async () => {
  const { db, op, body, before } = await boot()
  const after = await body()
  assert.equal(after, before.replace("'remove', 'interrupt')", "'remove', 'interrupt', 'new_chat')"))
  assert.notEqual(after, before)
  await db.exec(mig)
  assert.equal(await body(), after)
  await op('new_chat')
  await db.exec(down)
  assert.equal(await body(), before)
  assert.equal((await db.query("select count(*)::int n from relay.partner_ops where op = 'new_chat'")).rows[0].n, 1)
  assert.equal((await op('new_chat')).error, 'bad_request')
})

closeAtEnd()
