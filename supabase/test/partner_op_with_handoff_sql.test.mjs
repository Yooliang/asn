import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const mig = read('../migrations/20261228807000_partner_op_with_handoff.sql')
const down = read('../rollback/20261228807000_partner_op_with_handoff_down.sql')
const now = read('../migrations/20261227560000_launch_and_op_again.sql')

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const PID = 'p_00000000000000001917'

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
    insert into relay.nodes(id, tenant_id, owner_user, name, launcher, bell_topic) values ('P','${T1}','${U1}','手機', null, 'bell-P'), ('H','${T1}','${U1}','家用機', '{"profiles":[]}', 'bell-H');
    insert into relay.partners(partner_id, tenant_id, node, current_name, engine) values ('${PID}','${T1}','H','Gemini','gemini');
    insert into relay.roster(node, name, engine) values ('H','Gemini','gemini');`)
  await db.exec(read('../migrations/20261022120000_partner_ops.sql'))
  for (const f of ['20261028100000_partner_ops_remove.sql', '20261130600000_partner_ops_partner_id.sql']) await db.exec(read(`../migrations/${f}`))
  await db.exec(now.match(/alter table relay\.partner_ops add column.*\n.*partner_ops_client_uidx.*\n/)[0])
  const at = now.indexOf('drop function if exists public.asn_relay_partner_op(')
  await db.exec(now.slice(at, now.indexOf('commit;', at)))
  for (const f of ['20261228803000_partner_op_interrupt.sql', '20261228804000_partner_op_new_chat.sql']) await db.exec(read(`../migrations/${f}`))
  const bodies = async () => (await db.query("select proname, pg_get_functiondef(oid) d, proacl::text acl from pg_proc where proname in ('asn_relay_partner_op', 'asn_relay_partner_op_pending') order by 1")).rows
  const send = async (op, model = null) => (await db.query(`select public.asn_relay_partner_op(p_actor => 'P', p_signed_user => $1, p_node => 'H', p_name => null, p_op => $2, p_new_name => null, p_model => $4, p_note => null, p_partner_id => $3) r`, [U1, op, PID, model])).rows[0].r
  const taken = async () => {
    const got = (await db.query("select public.asn_relay_partner_op_pending('H') r")).rows[0].r
    await db.exec("update relay.partner_ops set status = 'ok', done_at = now()")
    return got
  }
  return { db, bodies, send, taken }
}

test('#1917 實跑：新畫面說要先寫交接，電腦端取待辦時看得到；舊畫面沒說就是沒有；別的動作帶了也不算', { skip }, async () => {
  const { db, send, taken } = await boot()
  await db.exec(mig)
  const run = async (op, model) => {
    assert.ok((await send(op, model)).id)
    const [one] = await taken()
    return [one.op, one.with_handoff]
  }
  assert.deepEqual(await run('handover', 'with_handoff'), ['handover', true])
  assert.deepEqual(await run('handover'), ['handover', false])
  assert.deepEqual(await run('new_chat', 'with_handoff'), ['new_chat', false])
})

test('#1917 實跑：只有後台能呼叫、別張異動檔先改過的留著；重跑不變，回復檔換得回原樣', { skip }, async () => {
  const { db, bodies, send } = await boot()
  const before = await bodies()
  await db.exec(mig)
  const after = await bodies()
  assert.deepEqual(after.map(x => x.proname), ['asn_relay_partner_op', 'asn_relay_partner_op_pending'])
  assert.match(after[0].d, /'interrupt', 'new_chat'/)
  assert.match(after[0].d, /partner_id, client_id, with_handoff\)[^;]*v_pid, p_client_id, p_op = 'handover'/)
  for (const f of after) {
    assert.match(f.acl, /service_role=X/)
    assert.doesNotMatch(f.acl, /anon=|authenticated=|[{,]=X/)
  }
  await db.exec(mig)
  assert.deepEqual(await bodies(), after)
  await db.exec(down)
  assert.deepEqual((await bodies()).map(x => x.d), before.map(x => x.d))
  assert.ok((await send('handover')).id)
})

closeAtEnd()
