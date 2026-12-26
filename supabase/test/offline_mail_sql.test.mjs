import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r+\n/g, '\n')
const mig = read('migrations/20261225040000_offline_mail.sql')
const down = read('rollback/20261225040000_offline_mail_down.sql')
const perAgent = read('migrations/20261112100000_inbox_watch_per_agent.sql')
const block = s => { const i = s.search(/create or replace function public\.asn_relay_inbox_watch\(/i); return s.slice(i, s.indexOf('$function$;', i)) }

test('#7919 回復檔逐字換回上一版；只有後台自己叫得到', () => {
  assert.equal(block(down), block(read('migrations/20261219160000_inbox_watch_quota_line.sql')))
  for (const s of [mig, down]) {
    assert.match(s, /revoke all on function public\.asn_relay_inbox_watch\(boolean\) from public, anon, authenticated;/)
    assert.match(s, /grant execute on function public\.asn_relay_inbox_watch\(boolean\) to service_role;/)
    assert.match(s, /revoke all on function public\.asn_relay_sent_status\(text, uuid\[\]\) from public, anon, authenticated;/)
    assert.match(s, /grant execute on function public\.asn_relay_sent_status\(text, uuid\[\]\) to service_role;/)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

async function boot() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, name text, machine text, kind text, platform text, status text default 'active', owner_user uuid,
      last_seen_at timestamptz default now(), inbox_hold_until timestamptz);
    create table relay.roster(node text, name text, partner_id text);
    create table relay.messages(id uuid primary key default gen_random_uuid(), from_node text, from_agent text, to_node text, to_agent text, to_partner_id text,
      body text, kind text, reply_to uuid, created_at timestamptz default now(), delivered_at timestamptz, acked_at timestamptz);
    create table relay.inbox_watch(node text primary key, state text not null default 'ok', level text not null default '0', last_count integer not null default 0,
      last_oldest_at timestamptz, stuck_since timestamptz, notified_at timestamptz, recovered_at timestamptz, updated_at timestamptz not null default now());
    create table relay.inbox_watch_log(id bigint generated always as identity primary key, node text not null, at timestamptz not null default now(),
      from_state text not null, to_state text not null, note text not null, cnt integer not null, oldest_at timestamptz, stuck_since timestamptz,
      constraint inbox_watch_log_note_check check (note in ('marked', 'recovered', 'recovered_silent', 'reset_after_offline')));
    create function relay.online_window() returns interval language sql as $$ select interval '5 minutes' $$;
    create function relay.device_label(n text) returns text language sql as $$ select n $$;
    create function public.asn_user_owns_node(u uuid, n text) returns boolean language sql as $$ select true $$;
    create function public.asn_relay_inbox_quota_line(n text) returns text language sql as $$ select '額度：正常' $$;
    create function public.asn_relay_send_notice(n text, topic text, body text, most integer, win interval) returns jsonb language sql as $$ select '{"notify":"sent"}'::jsonb $$;
    insert into relay.nodes(id, name, owner_user) values ('PC', '工作機', gen_random_uuid());
    insert into relay.roster values ('PC', '審查', 'p_open');`)
  await db.exec(perAgent)
  await db.exec(mig)
  const mail = (agent, partner, ago) => db.query(`insert into relay.messages(to_node, to_agent, to_partner_id, body, created_at, acked_at)
    values ('PC', $1, $2, 'b', now() - interval '2 days', now() - interval '2 days'), ('PC', $1, $2, 'b', now() - $3::interval, null)`, [agent, partner, ago])
  const run = async () => (await db.query('select public.asn_relay_inbox_watch(false) r')).rows[0].r
  return { db, mail, run }
}

test('#7919 關著的夥伴，留著等它醒來的信不算收信卡住', { skip }, async () => {
  const { mail, run, db } = await boot()
  await mail('小關', 'p_closed', '3 hours')
  await mail('小睡', 'p_asleep', '3 hours')
  assert.deepEqual(await run(), { nodes: 1, stuck: 0, alert: 0, sent: 0, send_enabled: false })
  await db.query(`insert into relay.roster values ('PC', '小關', 'p_closed')`)
  assert.equal((await run()).stuck, 1, '醒來了還沒送到才算卡住')
})

test('#7919 開著的夥伴、沒帶代號的信照舊算', { skip }, async () => {
  const a = await boot()
  await a.mail('審查', 'p_open', '3 hours')
  assert.equal((await a.run()).alert, 1)
  const b = await boot()
  await b.mail('舊版', null, '3 hours')
  assert.equal((await b.run()).alert, 1)
})

test('#7919 「先留著」那則系統通知不算對方回覆；真的回信照舊算', { skip }, async () => {
  const { db } = await boot()
  const add = async (kind, replyTo, from) => (await db.query('insert into relay.messages(from_node, kind, reply_to) values ($1, $2, $3) returning id', [from, kind, replyTo])).rows[0].id
  const status = async id => (await db.query('select public.asn_relay_sent_status($1, array[$2::uuid]) r', ['ME', id])).rows[0].r[0]
  const mine = await add(null, null, 'ME')
  await add('notice:bridge', mine, 'PC')
  assert.equal((await status(mine)).replied_at, null)
  await add(null, mine, 'PC')
  assert.notEqual((await status(mine)).replied_at, null)
})

closeAtEnd()
