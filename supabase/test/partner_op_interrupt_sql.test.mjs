import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const mig = read('../migrations/20261228100000_partner_op_interrupt.sql')
const down = read('../rollback/20261228100000_partner_op_interrupt_down.sql')
const now = read('../migrations/20261208190000_node_online_rule.sql')
const OLD = "'info', 'rename', 'model', 'close', 'handover', 'resume', 'restart', 'remove'"

test('#7962 #1917 靜態：只改動作清單和等交接時放行的動作，不動權限；回復檔不刪資料', () => {
  assert.equal((mig.replaceAll("''", "'").match(/'remove', 'interrupt', 'new_chat'\)/g) ?? []).length, 2)
  for (const f of [mig, down]) { assert.match(f, /^begin;$/m); assert.match(f, /^commit;$/m); assert.doesNotMatch(f, /delete |truncate |drop table|grant |revoke /i) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const PID = 'p_00000000000000007962'

async function boot() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, tenant_id uuid, status text default 'active', owner_user uuid, name text, launcher jsonb, bell_topic text, last_seen_at timestamptz default now());
    create table relay.partners(partner_id text primary key, tenant_id uuid, node text, current_name text, current_session text, engine text, updated_at timestamptz default now());
    create table relay.partner_names(partner_id text, name text, renamed_at timestamptz default now());
    create table relay.roster(node text, name text, engine text, seen_at timestamptz default now());
    create function relay.online_window() returns interval language sql immutable as $$ select interval '3 minutes' $$;
    create function relay.node_online(p_node text) returns boolean language sql stable as $$ select true $$;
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
  await db.exec(now.slice(now.indexOf('create or replace function public.asn_relay_partner_op('), now.indexOf('$function$;', now.indexOf('create or replace function public.asn_relay_partner_op(')) + 11))
  const body = async () => (await db.query("select pg_get_functiondef(p.oid) d from pg_proc p where p.proname = 'asn_relay_partner_op'")).rows[0].d
  const before = await body()
  await db.exec(mig)
  const op = async (o, { node = 'H', name = null, pid = PID, user = U1 } = {}) =>
    (await db.query('select public.asn_relay_partner_op($1,$2,$3,$4,$5,$6,$7,$8,$9) r', ['P', user, node, name, o, null, null, null, pid])).rows[0].r
  return { db, op, body, before }
}

test('#7962 實跑：interrupt 收得下並寫進資料表；沒開放遠端管理、不是本人的照樣擋；舊動作照常', { skip }, async () => {
  const { db, op } = await boot()
  assert.equal((await op('interrupt', { user: U2 })).error, 'forbidden')
  assert.equal((await op('interrupt', { node: 'N', name: 'Grok', pid: null })).error, 'no_launcher')
  const r = await op('interrupt')
  assert.equal(r.bell_topic, 'bell-H')
  assert.deepEqual((await db.query('select op, status, partner_id from relay.partner_ops where id = $1', [r.id])).rows[0], { op: 'interrupt', status: 'pending', partner_id: PID })
  assert.equal((await op('interrupt')).error, 'busy', '同一位一次一件')
  await db.exec("update relay.partner_ops set status = 'ok', done_at = now()")
  assert.ok((await op('restart')).id)
  assert.equal((await op('bogus')).error, 'bad_request')
})

test('#1917 實跑：等它寫交接的時候收得下停下這一輪，開新對話要等；平常 new_chat 收得下', { skip }, async () => {
  const { db, op } = await boot()
  assert.ok((await op('handover')).id)
  await db.exec("update relay.partner_ops set status = 'taken'")
  assert.equal((await op('new_chat')).error, 'busy')
  assert.ok((await op('interrupt')).id)
  await db.exec("update relay.partner_ops set status = 'ok', done_at = now()")
  assert.ok((await op('new_chat')).id)
})

test('#7962 #1917 實跑：函式只差那兩處，別張異動檔先改過的留著；重跑不變，回復檔換得回原樣', { skip }, async () => {
  const { db, body, before } = await boot()
  const after = await body()
  assert.equal(after, before.replace(`${OLD})`, `${OLD}, 'interrupt', 'new_chat')`).replace("p_op = 'close' and op = 'handover'", "p_op in ('close', 'interrupt') and op = 'handover'"))
  await db.exec(mig)
  assert.equal(await body(), after)
  await db.exec(down)
  assert.equal(await body(), before)
  const other = before.replace("not in ('claude', 'pi')", "not in ('claude', 'pi', 'codex')")
  assert.notEqual(other, before)
  await db.exec(other)
  await db.exec(mig)
  assert.match(await body(), /not in \('claude', 'pi', 'codex'\)/)
})

test('#7962 實跑：回復檔在已經有 interrupt 紀錄時也套得上，紀錄留著、之後不再收', { skip }, async () => {
  const { db, op } = await boot()
  await op('interrupt')
  await db.exec(down)
  assert.equal((await db.query("select count(*)::int n from relay.partner_ops where op = 'interrupt'")).rows[0].n, 1)
  assert.equal((await op('interrupt')).error, 'bad_request')
})

closeAtEnd()
