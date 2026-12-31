import { closeAtEnd, fastPGlite, keepUntilEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261227171500_room_members_view_once.sql'
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

async function boot() {
  const db = keepUntilEnd(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
  await db.exec(`create schema before; ${down.replace('relay.room_members_view(', 'before.room_members_view(')}; set session_replication_role = replica;`)
  await db.exec(`
    insert into relay.tenants(id, owner_user, owner_name) values ('${uuid(11)}', '${uuid(1)}', '小文'), ('${uuid(12)}', '${uuid(2)}', '阿寶');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, status, machine, kind, caps, caps_at, last_seen_at)
      select 'n' || i, (array['家用機', '筆電', '  ', 'a1'])[1 + i % 4], 'k' || i, 'b' || i, 'member', case when i % 3 = 0 then '${uuid(12)}'::uuid else '${uuid(11)}'::uuid end,
        case when i % 7 = 0 then 'revoked' else 'active' end, '電腦', (array['claude', 'other', 'gemini'])[1 + i % 3],
        case when i % 2 = 0 then '{"room_perm":"5"}'::jsonb end, now() - (i % 5 * 10) * interval '1 minute', now() - (i % 4 * 3) * interval '1 minute' from generate_series(1, 24) i;
    insert into relay.asn_presence(node, window_name, version, status, updated_at) select 'n' || i, 'w', '0.4.15', 'online', now() - (i % 3 * 4) * interval '1 minute' from generate_series(1, 24, 2) i;
    insert into relay.roster(node, name, status, seen_at, engine, model) select 'n' || i, a, 'online', now() - (i % 4 * 3) * interval '1 minute', e, m
      from generate_series(1, 24) i, (values ('a1', 'claude', null), ('b 二', 'pi', 'OpenRouter/x'), ('筆電', 'pi', '/x'), ('家用機', null, 'gpt')) v(a, e, m);
    insert into relay.partners(partner_id, tenant_id, node, current_name, engine, status_text, status_at) select 'p_' || lpad(to_hex(i), 20, '0'), tenant_id, id, 'a1', 'claude', case when i % 3 > 0 then '在忙 ' || i end, case when i % 3 > 0 then now() - (i % 4 * 10) * interval '1 hour' end from relay.nodes n, lateral (select substr(n.id, 2)::int i) x;
    insert into relay.rooms(id, name, created_by, tenant_id, last_seq) values ('g1', '群', 'n1', '${uuid(11)}', 0), ('g2', '群', 'n3', '${uuid(12)}', 0);
    insert into relay.room_members(room_id, member, role, joined_at, left_at, display_name, allow_others, partner_id, joined_via)
      select g, m, case when o = 1 then 'owner' else 'member' end, now() - (o % 6) * interval '1 minute', case when o % 11 = 0 then now() end,
        (array[null, '  ', '顯示 名', '筆電'])[1 + o % 4], o % 5 <> 0, case when o % 6 = 0 then 'p_00000000000000000001' end, (array['manual', 'auto'])[1 + o % 2]
      from (values ('g1'), ('g2')) r(g), lateral (select m, row_number() over (order by m) o from (
        select 'n' || i || '~' || a as m from generate_series(1, 24) i, unnest(array['a1', 'b 二', '筆電', '沒開']) a
        union all select 'n' || i from generate_series(1, 24) i
        union all select unnest(array['~owner', '~u:${uuid(1)}', '~u:${uuid(2)}', '~u:${uuid(9)}', '~zz', 'gone', 'gone~a1'])) q) z;`)
  return db
}
const db = PGlite && await boot()
const val = async sql => (await db.query(sql)).rows

test('回的成員清單跟原本一字不差：自己的、別人的、真人、設備、改名、離線、已經不在的', { skip }, async () => {
  const rows = await val(`select g, t, before.room_members_view(g, t) as was, relay.room_members_view(g, t) as now
    from unnest(array['g1', 'g2', '沒有這個群組']) g, unnest(array['${uuid(11)}', '${uuid(12)}', '${uuid(13)}', null]::uuid[]) t`)
  assert.equal(rows.length, 12)
  const strip = v => v?.map(({ room_perm, ...m }) => m)
  for (const r of rows) {
    assert.deepEqual(r.now, strip(r.was))
    assert.ok(r.now.every(m => !('room_perm' in m)), '最新版不再帶 room_perm')
  }
  assert.ok(rows[0].was.some(m => 'room_perm' in m), '舊版有帶 room_perm，只去掉這一鍵比對')
  const g1 = rows[0].now
  assert.ok(g1.length > 100)
  for (const f of ['partner_id', 'provider', 'engine', 'node_role', 'status_text', 'status_at']) assert.ok(g1.some(m => m[f]), `資料裡要有 ${f}`)
  assert.deepEqual([...new Set(g1.map(m => m.kind))].sort(), ['ai', 'gemini', 'human', 'other', 'owner', 'window'])
  assert.ok(new Set(rows[0].was.map(m => `${m.online} ${m.room_perm}`)).size > 3)
})

test('三種顯示用的名字跟別處共用的算法一樣', { skip }, async () => {
  const rows = await val(`select v ->> 'name' as name, v ->> 'owner_name' as owner, v ->> 'display_label' as label, relay.room_display_name(m.room_id, m.member) as name0, relay.room_owner_name(m.member, r.tenant_id) as owner0,
      relay.room_display_label(m.room_id, m.member, t, r.tenant_id, not (m.member = '~owner' or m.member like '~u:%')) as label0
    from relay.rooms r join relay.room_members m on m.room_id = r.id and m.left_at is null, unnest(array['${uuid(11)}', '${uuid(12)}']::uuid[]) t,
      jsonb_array_elements(relay.room_members_view(r.id, t)) v where v ->> 'key' in (m.member, 'x:' || m.member_ref::text)`)
  assert.ok(rows.length > 400)
  for (const r of rows) assert.deepEqual([r.name, r.owner, r.label], [r.name0, r.owner0, r.label0])
})

test('一位成員不再重複查：輔助函式的呼叫次數不跟著人數乘上去', { skip }, async () => {
  const calls = async fn => {
    await db.exec("select pg_stat_force_next_flush(); set track_functions = 'all'")
    const total = async () => Number((await val("select coalesce(sum(calls), 0) as n from pg_stat_xact_user_functions"))[0].n)
    await db.exec('begin')
    await val(`select ${fn}('g1', '${uuid(11)}')`)
    const n = await total()
    await db.exec('commit')
    return n
  }
  const people = Number((await val("select count(*) as n from relay.room_members where room_id = 'g1' and left_at is null"))[0].n)
  assert.ok(await calls('before.room_members_view') > people * 12, '原本每位成員要查很多次')
  assert.ok(await calls('relay.room_members_view') < people * 8, '現在每位只查固定幾次')
})
