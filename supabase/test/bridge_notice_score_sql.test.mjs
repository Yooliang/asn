import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PUSH_THRESHOLD } from '../../app/ui/lib/notice/message-table.mjs'

closeAtEnd()

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r+\n/g, '\n')
const NAME = '20261216200000_bridge_notice_score'
const mig = read(`../migrations/${NAME}.sql`)
const down = read(`../rollback/${NAME}_down.sql`)
const priority = read('../migrations/20261216130000_notice_priority.sql')
const web = read('../migrations/20261119200000_web_sessions.sql')
const before = read('../migrations/20261124100000_unnamed_device_label.sql')

const fnText = (s, name) => {
  const start = s.indexOf(`create or replace function public.${name}(`)
  return s.slice(start, s.indexOf('$function$;', start) + '$function$;'.length)
}
const bare = s => s.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const prevBridge = bare(fnText(before, 'asn_relay_send_bridge_notice'))

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const OWNER = '00000000-0000-0000-0000-000000000001'
const MAIL = '11111111-1111-1111-1111-111111111111'
const BASE = `
create role service_role; create role anon; create role authenticated; create schema relay;
create table relay.tenants (id uuid primary key default gen_random_uuid(), owner_user uuid, features jsonb);
create table relay.nodes (id text primary key, name text, tenant_id uuid, owner_user uuid, status text not null default 'active', kind text not null default 'desktop', bell_topic text);
create table relay.messages (id uuid primary key default gen_random_uuid(), from_node text, from_agent text, to_node text, to_agent text, body text, kind text, fanout_id uuid, reply_to uuid, created_at timestamptz not null default now());
create function public.asn_user_owns_node(uuid, text) returns boolean language sql as $$ select exists (select 1 from relay.nodes where id = $2 and owner_user = $1) $$;
create function public.asn_person_alias(uuid) returns text language sql as $$ select 'u:x' $$;
create function relay.web_denied_notice(text) returns boolean language sql as $$ select false $$;
create function relay.device_label(text) returns text language sql as $$ select '設備' $$;
create function public.asn_relay_send(p_node text, p_agent text, p_to text, p_to_agent text, p_body text, p_reply uuid, p_expects boolean, p_signed uuid, p_signed_ok boolean)
  returns jsonb language plpgsql as $$
  declare v uuid;
  begin
    insert into relay.messages (from_node, from_agent, to_node, to_agent, body, reply_to) values (p_node, p_agent, p_to, p_to_agent, p_body, p_reply) returning id into v;
    return jsonb_build_object('id', v, 'bell_topic', 't');
  end $$;
`

async function boot({ features = null } = {}) {
  const steps = [BASE,
    `insert into relay.tenants (id, owner_user, features) values ('00000000-0000-0000-0000-000000000002', '${OWNER}', ${features ? `'${JSON.stringify(features).replaceAll("'", "''")}'::jsonb` : 'null'});
     insert into relay.nodes (id, name, tenant_id, owner_user) values ('na', 'na', '00000000-0000-0000-0000-000000000002', '${OWNER}'), ('nb', 'nb', '00000000-0000-0000-0000-000000000002', '${OWNER}');`,
    fnText(web, 'asn_relay_send_notice'), priority, mig]
  const db = track(await PGlite.after(steps))
  await db.query('insert into relay.messages (id, from_node, from_agent, to_node, body) values ($1, $2, $3, $4, $5)', [MAIL, 'nb', 'x', 'na', '原信'])
  return db
}
const send = async db => (await db.query('select public.asn_relay_send_bridge_notice($1, $2, $3) as r', ['na', MAIL, '內文'])).rows[0].r.notify
const take = async db => (await db.query('select public.asn_relay_take_notice_push($1) as r', ['na'])).rows[0].r.push
const sentRows = async db => (await db.query("select count(*)::int as n from relay.messages where kind = 'notice:bridge'")).rows[0].n

test('#2101 靜態：橋通知函式只多了算分，回復檔與前一版逐字相同（整行註釋除外）', () => {
  const next = fnText(mig, 'asn_relay_send_bridge_notice')
  const stripped = next
    .replace('  v_push_at constant int := 70;\n  v_score int;\n', '')
    .replace(/  v_score := relay\.notice_score\(p_node, 'bridge'\);\n  if v_score < 0 then\n.*\n  end if;\n/, '')
    .replace(', push_due = case when v_score >= v_push_at then now() end', '')
  assert.notEqual(next, prevBridge)
  assert.equal(stripped, prevBridge)
  assert.equal(fnText(down, 'asn_relay_send_bridge_notice'), prevBridge)
})

test('#2101 靜態：橋通知用的推送門檻與訊息表同值，仍只授權 service_role', () => {
  assert.equal(Number(/v_push_at constant int := (\d+);/.exec(mig)?.[1]), PUSH_THRESHOLD)
  for (const s of [mig, down]) {
    assert.ok(s.includes('revoke all on function public.asn_relay_send_bridge_notice(text, uuid, text) from public, anon, authenticated;'))
    assert.ok(s.includes('grant execute on function public.asn_relay_send_bridge_notice(text, uuid, text) to service_role;'))
  }
})

test('#2101 橋通知沒調整：照寄、只進通知頁（預設行為不變）', { skip }, async () => {
  const db = await boot()
  assert.equal(await send(db), 'sent')
  assert.equal(await sentRows(db), 1)
  assert.equal(await take(db), false)
})

test('#2101 本人把橋通知關掉：不寄', { skip }, async () => {
  const db = await boot({ features: { notice_adjust: { bridge: -100 } } })
  assert.equal(await send(db), 'skipped')
  assert.equal(await sentRows(db), 0)
})

test('#2101 本人把橋通知調到門檻：要推；差一分不推', { skip }, async () => {
  const up = await boot({ features: { notice_adjust: { bridge: PUSH_THRESHOLD - 50 } } })
  assert.equal(await send(up), 'sent')
  assert.equal(await take(up), true)
  assert.equal(await take(up), false)
  const under = await boot({ features: { notice_adjust: { bridge: PUSH_THRESHOLD - 51 } } })
  assert.equal(await send(under), 'sent')
  assert.equal(await take(under), false)
})

test('#2101 回復檔套完：橋通知不再吃調整值', { skip }, async () => {
  const db = await boot({ features: { notice_adjust: { bridge: -100 } } })
  await db.exec(down)
  assert.equal(await send(db), 'sent')
  assert.equal(await sentRows(db), 1)
})
