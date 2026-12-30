import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()

const mig = fs.readFileSync(new URL('../migrations/20261212160000_node_kind_only.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const down = fs.readFileSync(new URL('../rollback/20261212160000_node_kind_only_down.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('靜態：sender_engine 兩處只認種類、系統告警只認種類，machine 不參與判斷；回復還原種類加 machine 備援', () => {
  assert.equal(mig.match(/case when f\.kind = 'cloud' then 'cloud'/g)?.length, 2)
  assert.doesNotMatch(mig, /雲端代理/)
  assert.doesNotMatch(mig, /v_machine/)
  assert.match(mig, /coalesce\(v_kind, ''\) in \('phone', 'cloud'\)/)
  assert.equal(down.match(/case when f\.kind = 'cloud' or f\.machine = '雲端代理' then 'cloud'/g)?.length, 2)
  assert.match(down, /coalesce\(v_kind, ''\) in \('phone', 'cloud'\) or coalesce\(v_machine, ''\) = '雲端代理'/)
  assert.doesNotMatch(mig + down, /grant execute[^;]*to (anon|authenticated|public)/)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /^\s*--/m)
  }
})

let PGlite = null
PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = '22222222-2222-2222-2222-222222222222'

async function setup() {
  const steps = [`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.tenants(id uuid primary key, owner_user uuid, owner_name text);
    create table relay.nodes(id text primary key, name text not null, kind text, machine text, platform text,
      owner_user uuid, status text not null default 'active');
    create table relay.messages(id uuid primary key default gen_random_uuid(), from_node text, from_agent text,
      to_node text, to_agent text, body text, to_partner_id text, from_partner_id text, about_partner_id text,
      reply_to uuid, created_at timestamptz default now(), delivered_at timestamptz, acked_at timestamptz,
      tenant_id uuid, expects_reply boolean, fanout_id uuid, voice boolean, kind text,
      owner_signed boolean not null default false, person_user uuid);
    create table relay.roster(node text, name text, engine text, primary key (node, name));
    create table relay.partners(partner_id text primary key, node text);
    create table relay.rooms(id text primary key, archived_at timestamptz);
    create table relay.room_members(room_id text, member text, left_at timestamptz);
    create table relay.room_messages(room_id text, seq bigint, from_member text, sys_topic text, at timestamptz default now());
    create function relay.person_view_node(uuid, text, text, uuid) returns text language sql set search_path to '' as $$ select $2 $$;
    create function relay.mail_of_partner(text, text, text, text) returns boolean language sql set search_path to '' as $$ select $3 = $4 $$;
    create function public.asn_user_owns_node(p_user uuid, p_node text) returns boolean language sql set search_path to '' as $$
      select exists (select 1 from relay.nodes where id = p_node and owner_user = p_user) $$;
    create function relay.room_host(text) returns uuid language sql set search_path to '' as $$ select '${U1}'::uuid $$;
    create function relay.room_human_member(text, uuid) returns text language sql set search_path to '' as $$ select null::text $$;
    create function relay.alert_sentence(text) returns text language sql set search_path to '' as $$ select '測試句子'::text $$;
    create function relay.alert_clean(p text, p_max int) returns text language sql set search_path to '' as $$ select nullif(left(btrim(p), p_max), '') $$;
    create function relay.device_label(p text) returns text language sql set search_path to '' as $$ select name from relay.nodes where id = p $$;
    create function relay.group_system_msg(p_room text, p_node text, p_body text) returns bigint language plpgsql set search_path to '' as $$
      declare v_seq bigint; begin
        select coalesce(max(seq), 0) + 1 into v_seq from relay.room_messages where room_id = p_room;
        insert into relay.room_messages(room_id, seq, from_member) values (p_room, v_seq, p_node);
        return v_seq; end $$;
    create function relay.room_bells(text) returns text[] language sql set search_path to '' as $$ select array[]::text[] $$;
    insert into relay.tenants values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, kind, machine, platform, owner_user) values
      ('nc47a65bc', 'Muse', 'cloud', '雲端代理', 'linux', '${U1}'),
      ('nkindonly', '只標種類', 'cloud', '某主機', 'linux', '${U1}'),
      ('noldcloud', '舊雲端', 'other', '雲端代理', 'linux', '${U1}'),
      ('w02', '工作機', 'claude', '工作機', 'windows', '${U1}'),
      ('H', '家用機', 'claude', '家用機', 'windows', '${U1}');
    insert into relay.roster values
      ('nc47a65bc', '芋圓', 'muse'), ('nkindonly', '芋圓', 'muse'),
      ('noldcloud', '舊夥伴', 'claude'), ('w02', 'asn真', 'claude');
    insert into relay.messages(from_node, from_agent, to_node, to_agent, body, tenant_id) values
      ('nc47a65bc', '芋圓', 'H', '甲', '一', '${T1}'),
      ('nkindonly', '芋圓', 'H', '甲', '二', '${T1}'),
      ('noldcloud', '舊夥伴', 'H', '甲', '三', '${T1}'),
      ('w02', 'asn真', 'H', '甲', '四', '${T1}');
    insert into relay.rooms values ('groom0000001', null);
    insert into relay.room_members values
      ('groom0000001', 'nkindonly', null), ('groom0000001', 'noldcloud', null), ('groom0000001', 'w02', null);`]
  const db = track(await PGlite.after(steps))
  return db
}

const engines = async db => Object.fromEntries(
  (await db.query(`select public.asn_relay_inbox('H') as r`)).rows[0].r.map(m => [m.from_node, m.sender_engine]))
const alert = async (db, node) =>
  (await db.query(`select public.asn_relay_system_alert($1, 'groom0000001', 'daemon_dead') as r`, [node])).rows[0].r

test('實跑：sender_engine 只認種類 cloud，kind 不是 cloud 而 machine 是雲端代理的不當雲端', { skip }, async () => {
  const db = await setup()
  await db.exec(mig)
  assert.deepEqual(await engines(db), { nc47a65bc: 'cloud', nkindonly: 'cloud', noldcloud: 'claude', w02: 'claude' })
  const byAgent = (await db.query(`select public.asn_relay_inbox_agent('H', '甲') as r`)).rows[0].r
  assert.equal(byAgent.find(m => m.from_node === 'nkindonly').sender_engine, 'cloud')
  assert.equal(byAgent.find(m => m.from_node === 'noldcloud').sender_engine, 'claude')
})

test('實跑：系統告警拒絕種類 cloud，kind 不是 cloud 而 machine 是雲端代理的照電腦處理', { skip }, async () => {
  const db = await setup()
  await db.exec(mig)
  assert.deepEqual(await alert(db, 'nkindonly'), { error: 'forbidden' })
  assert.deepEqual(await alert(db, 'nc47a65bc'), { error: 'forbidden' })
  assert.equal((await alert(db, 'noldcloud')).ok, true)
  assert.equal((await alert(db, 'w02')).ok, true)
})

test('實跑：回復後回到種類優先、machine 備援的判斷', { skip }, async () => {
  const db = await setup()
  await db.exec(mig)
  await db.exec(down)
  assert.equal((await engines(db)).noldcloud, 'cloud')
  assert.deepEqual(await alert(db, 'noldcloud'), { error: 'forbidden' })
  assert.deepEqual(await alert(db, 'nkindonly'), { error: 'forbidden' })
})
