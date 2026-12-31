import { closeAtEnd, fastPGlite, keepUntilEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224488600_no_sitewide_scan.sql'
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const NAMES = "array['a1', 'b 二', '100%_\\x']"

async function boot() {
  const db = keepUntilEnd(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
  const old = down.slice(0, down.indexOf('drop function')).replace(/^begin;/, '').replace('public.asn_relay_group_list(', 'before.asn_relay_group_list(')
  await db.exec(`create schema before; ${old}; set session_replication_role = replica;`)
  await db.exec(`
    insert into relay.tenants(features, id, owner_user, owner_name) select '{"dm_rooms": false}'::jsonb, ('00000000-0000-4000-9000-' || lpad(i::text, 12, '0'))::uuid, ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, '人' || i from generate_series(1, 40) i;
    insert into relay.nodes(id, name, key_hash, prev_key_hash, prev_key_until, bell_topic, role, tenant_id, owner_user, status, kind)
      select 'n' || i || s, '電腦', 'k' || i || s, case when i % 3 = 0 then 'old' || i || s end, now() + interval '1 hour', 'b' || i || s, case when s = '' then 'owner' else 'member' end, t.id, t.owner_user, 'active', 'claude'
      from generate_series(1, 40) i, unnest(array['', 'x', '-1']) s, relay.tenants t where t.owner_name = '人' || i;
    insert into relay.rooms(id, name, created_by, tenant_id, created_by_user, last_seq, archived_at)
      select 'g' || i || '-' || k, '群', 'n' || i, t.id, t.owner_user, 3, case when k = 4 then now() end from generate_series(1, 40) i, generate_series(1, 4) k, relay.tenants t where t.owner_name = '人' || i;
    insert into relay.room_members(room_id, member, role, left_at)
      select r.id, m, 'member', case when m like '%x~a1' and r.id like '%-2' then now() end from relay.rooms r, lateral (
        select '~u:' || r.created_by_user::text as m union all select '~owner'
        union all select r.created_by || s || '~' || a from unnest(array['', 'x', '-1']) s, unnest(${NAMES}) a where r.id not like '%-3'
        union all select r.created_by || 'x' where r.id like '%-3'
        union all select 'n' || (1 + (substr(r.created_by, 2)::int) % 40) || '~a1' where r.id like '%-1') q;
    insert into relay.rooms(id, name, created_by, tenant_id, created_by_user, last_seq)
      select 'left' || i || '-' || k, '離開過', 'n' || i, t.id, t.owner_user, 3 from unnest(array[1, 2, 11, 40]) i, generate_series(1, 4) k, relay.tenants t where t.owner_name = '人' || i;
    insert into relay.room_members(room_id, member, role, left_at)
      select r.id, (array[r.created_by, r.created_by || '~a1', '~u:' || r.created_by_user::text, '~owner'])[right(r.id, 1)::int], 'member', now() from relay.rooms r where r.id like 'left%'
      union all select r.id, 'n20~a1', 'member', null from relay.rooms r where r.id like 'left%';
    insert into relay.room_messages(room_id, seq, from_member, trust, body, from_kind) select id, s, created_by || '~a1', 'member', '嗨', 'ai' from relay.rooms, generate_series(1, 3) s;
    analyze;`)
  return db
}
const db = PGlite && await boot()
const val = async sql => (await db.query(sql)).rows

test('群組清單回的內容跟原本一字不差：自己的設備、名字相近的設備、本人、離開的、封存的', { skip }, async () => {
  const rows = await val(`select n.id, o.v as owner, u.v as signed, before.asn_relay_group_list(n.id, o.v, u.v) as was, public.asn_relay_group_list(n.id, o.v, u.v) as now
    from relay.nodes n, (values (true), (false)) o(v), lateral (values (n.owner_user), (null), ('${uuid(2)}'::uuid)) u(v) where n.id ~ '^n(1|2|11|40)(x|-1)?$'`)
  assert.equal(rows.length, 72)
  for (const r of rows) assert.deepEqual(r.now, r.was, `${r.id} ${r.owner} ${r.signed}`)
  const sizes = new Set(rows.map(r => r.now.rooms?.length ?? r.now.error))
  assert.ok(sizes.size >= 4, `${[...sizes]}`)
})

test('找自己在哪些群組，跟逐一比對每位成員的結果一樣，已經離開的不算', { skip }, async () => {
  const [r] = await val(`with c as (select n.id, o.v as owner, n.owner_user as u, n.tenant_id as t from relay.nodes n, (values (true), (false)) o(v) where n.id ~ '^n(1|2|11|40)(x|-1)?$'),
    was as (select c.id, c.owner, m.room_id from c join relay.room_members m on m.left_at is null join relay.rooms r on r.id = m.room_id where relay.room_member_is_mine(m.member, c.id, c.owner, c.u, r.tenant_id, c.t) group by 1, 2, 3),
    now as (select c.id, c.owner, x.room_id from c, lateral relay.member_room_ids(c.id, c.owner, c.u, c.t) x(room_id))
    select (select count(*)::int from was) as n, (select jsonb_agg(q) from (table was except table now) q) as less, (select jsonb_agg(q) from (table now except table was) q) as more,
      (select count(*)::int from now where room_id like 'left%') as gone`)
  assert.ok(r.n > 50)
  assert.deepEqual([r.less, r.more, r.gone], [null, null, 0])
})

test('群組清單只看自己在的群組：別人的群組再多也不多查', { skip }, async () => {
  const total = async () => Number((await val("select coalesce(sum(calls), 0) as n from pg_stat_xact_user_functions where funcname = 'room_member_is_mine'"))[0].n)
  await db.exec("set track_functions = 'all'")
  const calls = async schema => {
    await db.exec('begin')
    const was = await total()
    await val(`select ${schema}.asn_relay_group_list('n7', false, '${uuid(7)}')`)
    const n = await total() - was
    await db.exec('commit')
    return n
  }
  const mine = Number((await val("select count(*) as n from relay.room_members m where exists (select 1 from relay.room_members x where x.room_id = m.room_id and split_part(x.member, '~', 1) = 'n7')"))[0].n)
  assert.ok(mine > 10)
  assert.ok(await calls('before') > mine * 8, '原本每個群組的每位成員都要看一次')
  assert.ok(await calls('public') <= mine * 4)
})

const planOf = async (fn, args, part = /[^;]+/) => {
  let sql = (await val(`select prosrc from pg_proc where oid = '${fn}'::regprocedure`))[0].prosrc.trim().match(part)[0]
  for (const [k, v] of Object.entries(args)) sql = sql.replaceAll(new RegExp(`\\b${k}\\b`, 'g'), v)
  await db.exec('set enable_seqscan = off')
  const plan = (await val(`explain (format json) ${sql}`))[0]['QUERY PLAN'][0].Plan
  await db.exec('reset enable_seqscan')
  return JSON.stringify(plan)
}
for (const [name, index, fn, args, part] of [
  ['每次呼叫的身分檢查', 'nodes_prev_key_idx', 'public.asn_relay_auth(text)', { p_key_hash: "'k5'" }],
  ['查一個人屬於哪個帳號', 'tenants_owner_text_idx', 'relay.member_tenant(text,uuid)', { p_key: `'~u:${uuid(5)}'`, p_room_tenant: `'${uuid(1)}'::uuid` }],
  ['發言後找要通知誰', 'nodes_owner_text_idx', 'relay.room_bells(text)', { p_room: "'g5-1'" }],
  ['建群組前查上限', 'room_members_member_idx', 'relay.group_limit_hit(uuid,boolean)', { p_creating: 'true', p_user: `'${uuid(5)}'::uuid` }],
  ['建群組前數自己建了幾個', 'rooms_created_by_user_idx', 'relay.group_limit_hit(uuid,boolean)', { p_creating: 'true', p_user: `'${uuid(5)}'::uuid` }],
  ['回報名單時查自動加入的規則', 'rooms_auto_idx', 'public.asn_relay_room_auto_rules(text)', { p_node: "'n5'" }],
  ['回報名單時整理自動加入的成員', 'room_members_auto_idx', 'public.asn_relay_room_auto_apply(text,jsonb,boolean)', { p_node: "'n5'", v_keys: "'{}'::text[]" }, /update relay\.room_members m set left_at = now\(\)[^;]+/],
]) {
  test(`${name}不會把全站翻一遍`, { skip }, async () => {
    const plan = await planOf(fn, args, part)
    assert.ok(plan.includes(`"${index}"`), plan)
  })
}

test('身分檢查照舊：現在的金鑰、還沒到期的舊金鑰都認得，別的不認', { skip }, async () => {
  const id = async k => (await val(`select id from public.asn_relay_auth('${k}')`)).map(r => r.id)
  assert.deepEqual([await id('old6'), await id('k6'), await id('old6'), await id('沒有')], [['n6'], ['n6'], [], []])
})
