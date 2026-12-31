import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261223010000_room_member_room_perm.sql'
const PREV = '20261204110000_room_partner_id.sql'
const DIR = new URL('../migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const ADD = " || jsonb_strip_nulls(jsonb_build_object('room_perm', case when x.member = '~owner' or x.member like '~u:%' then null else coalesce((select case when exists (select 1 from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window()) then relay.node_cap_fresh(n.id, 'room_perm') else (n.caps ->> 'room_perm') ~ '^([1-9]|[1-9][0-9])$' end from relay.nodes n where n.id = split_part(x.member, '~', 1) and n.status = 'active'), false) end))"

test('#5720 靜態：成員清單只多 room_perm 兩處，其餘與上一版逐字相同；回復檔換回上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261223010000_')).length, 1, '版本號沒撞')
  const defines = files.filter(f => f < F && read(f).toLowerCase().includes('create or replace function relay.room_members_view('))
  assert.equal(defines.at(-1), PREV, '本張之前最後一次定義')
  const prev = body(read(PREV), 'relay.room_members_view')
  assert.equal(body(mig, 'relay.room_members_view').split(ADD).length, 3, '同租戶與外部兩邊都帶')
  assert.equal(body(mig, 'relay.room_members_view').replaceAll(ADD, ''), prev)
  assert.equal(body(down, 'relay.room_members_view'), prev)
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
  assert.doesNotMatch(mig, /alter table|create table|insert into|update relay|delete from|grant [^;]*to (anon|authenticated|public)/i)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const T2 = 'bbbbbbbb-0000-0000-0000-000000000002'

async function setup() {
  const steps = [`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.rooms(id text primary key, tenant_id uuid);
    create table relay.room_members(room_id text, member text, member_ref int, role text default 'member', joined_at timestamptz default now(), joined_via text, left_at timestamptz, allow_others boolean, partner_id text);
    create table relay.nodes(id text primary key, kind text, role text, caps jsonb, caps_at timestamptz, status text default 'active');
    create table relay.asn_presence(node text primary key, updated_at timestamptz);
    create function relay.online_window() returns interval language sql immutable set search_path to '' as $$ select interval '5 minutes' $$;
    create function relay.room_display_name(text, text) returns text language sql stable set search_path to '' as $$ select $2 $$;
    create function relay.room_owner_name(text, uuid) returns text language sql stable set search_path to '' as $$ select '主人' $$;
    create function relay.room_display_label(text, text, uuid, uuid, boolean) returns text language sql stable set search_path to '' as $$ select $2 $$;
    create function relay.room_member_presence(text) returns jsonb language sql stable set search_path to '' as $$ select '{"online":true}'::jsonb $$;
    create function relay.member_tenant(text, uuid) returns uuid language sql stable set search_path to '' as $$ select case when $1 like 'ext%' then '${T2}'::uuid else $2 end $$;
    create function relay.room_member_partner(text) returns text language sql stable set search_path to '' as $$ select null $$;
    create function relay.node_cap_fresh(p_node text, p_cap text) returns boolean language sql stable set search_path to '' as $function$
  select coalesce((
    select n.caps_at > now() - relay.online_window() * 4
       and exists (select 1 from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window())
       and (n.caps ->> p_cap) ~ '^([1-9]|[1-9][0-9])$'
    from relay.nodes n
    where n.id = p_node and n.status = 'active'
  ), false);
$function$;`,
    `insert into relay.rooms values ('r1', '${T1}');
    insert into relay.room_members(room_id, member, member_ref) values
      ('r1', '~u:案主', 1), ('r1', 'new1~佩佩', 2), ('r1', 'old1~阿舊', 3), ('r1', 'ext1~外人', 4), ('r1', 'offnew~離線新版', 5), ('r1', 'offold~離線舊版', 6), ('r1', 'stale1~能力過期', 7);`,
    mig]
  const db = track(await PGlite.after(steps))
  await db.exec(`
    insert into relay.nodes(id, kind, role, caps, caps_at) values ('new1', 'window', 'member', '{"room_perm":1}', now()), ('old1', 'window', 'member', '{}', now()), ('ext1', 'window', 'member', '{"room_perm":1}', now()), ('offnew', 'window', 'member', '{"room_perm":1}', now() - interval '1 day'), ('offold', 'window', 'member', '{}', now() - interval '1 day'), ('stale1', 'window', 'member', '{"room_perm":1}', now() - interval '1 day');
    insert into relay.asn_presence values ('new1', now()), ('old1', now()), ('ext1', now()), ('offnew', now() - interval '1 day'), ('offold', now() - interval '1 day'), ('stale1', now());`)
  return db
}

test('#5720 實跑：AI 成員帶自己節點的 room_perm，真人不帶，外部成員只露布林不露節點', { skip }, async () => {
  const db = await setup()
  const rows = (await db.query('select relay.room_members_view($1, $2::uuid) r', ['r1', T1])).rows[0].r
  const byKey = Object.fromEntries(rows.map(m => [m.key, m]))
  assert.equal('room_perm' in byKey['~u:案主'], false)
  assert.equal(byKey['new1~佩佩'].room_perm, true)
  assert.equal(byKey['old1~阿舊'].room_perm, false)
  assert.equal(byKey['x:4'].room_perm, true)
  assert.equal(byKey['x:4'].mine, false)
  assert.equal(byKey['offnew~離線新版'].room_perm, true, '有能力、presence 過期的離線新版不標成不能叫醒')
  assert.equal(byKey['offold~離線舊版'].room_perm, false, '離線舊版沒回報能力仍濾掉')
  assert.equal(byKey['stale1~能力過期'].room_perm, false, '在線但能力回報過期照 node_cap_fresh 濾掉')
})
