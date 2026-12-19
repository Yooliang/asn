import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const DIR = new URL('../migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const F = '20261220100000_room_members_quota.sql'
const mig = rd(fs.readFileSync(new URL(F, DIR), 'utf8'))
const pq = rd(fs.readFileSync(new URL('20261219150000_partner_quota.sql', DIR), 'utf8'))
const rooms = rd(fs.readFileSync(new URL('20261023170100_groups_p1a_rooms.sql', DIR), 'utf8'))
const down = rd(fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const fnOf = (src, name) => {
  const at = src.indexOf(`create or replace function ${name}`)
  return at < 0 ? '' : src.slice(at, src.indexOf('$function$;', src.indexOf('$function$', at) + 10) + '$function$;'.length)
}
const helper = fnOf(mig, 'relay.room_members_with_quota')

test('靜態：成員清單函式只多包一層額度欄位；其餘與原定義逐字相同；回復檔套回原定義並拿掉輔助函式', () => {
  const was = fnOf(rooms, 'public.asn_relay_group_members')
  const now = fnOf(mig, 'public.asn_relay_group_members')
  assert.ok(was && now)
  assert.notEqual(now, was)
  assert.match(now, /relay\.room_members_with_quota\(p_node, relay\.room_members_view\(/)
  assert.equal(now.replace('relay.room_members_with_quota(p_node, relay.room_members_view(p_room, relay.member_tenant(v_key, (select r.tenant_id from relay.rooms r where r.id = p_room))))', 'relay.room_members_view(p_room, relay.member_tenant(v_key, (select r.tenant_id from relay.rooms r where r.id = p_room)))'), was)
  assert.equal(fnOf(down, 'public.asn_relay_group_members'), was)
  assert.match(down, /drop function if exists relay\.room_members_with_quota\(text, jsonb\);/)
  assert.match(mig, /revoke all on function relay\.room_members_with_quota\(text, jsonb\) from public, anon, authenticated;/)
  assert.match(mig, /grant execute on function public\.asn_relay_group_members\(text, text, text, boolean, uuid\) to service_role;/)
  assert.doesNotMatch(mig, /grant execute[^;]*to (anon|authenticated|public)/)
  assert.doesNotMatch(mig, /alter table|create table|insert into|update relay|delete from/i)
  assert.match(helper, /public\.asn_relay_partner_quota_for\(p_node, e\.m ->> 'partner_id'\)/)
})

let PGlite = null
PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const U2 = '22222222-2222-2222-2222-222222222222'
const iso = ms => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
const HOUR = 3600_000

async function setup() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, status text default 'active', owner_user uuid);
    create table relay.partners(partner_id text primary key, node text, engine text, current_session text);
    create table relay.partner_sessions(partner_id text, session_id text, usage_custom_config boolean);
    create table relay.asn_accounts(node text primary key, accounts jsonb not null default '[]', updated_at timestamptz not null default now());
    create table relay.asn_user_accounts(user_id uuid, vendor text, account text, windows jsonb not null default '[]', nodes jsonb not null default '[]');
    create function public.asn_user_owns_node(p_user uuid, p_node text) returns boolean language sql stable security definer set search_path = '' as $$
      select p_user is not null and exists (select 1 from relay.nodes n where n.id = p_node and n.status = 'active' and n.owner_user = p_user) $$;
    insert into relay.nodes values ('A', 'active', '${U1}'), ('B', 'active', '${U1}'), ('C', 'active', '${U1}'), ('D', 'active', '${U1}'), ('E', 'active', '${U1}'), ('X', 'active', '${U2}');`)
  await db.exec(pq)
  await db.exec(helper)
  return db
}
const win = (pct, now, ahead) => [{ name: 'weekly', left_pct: pct, read_at: iso(now - 60_000), read_node: 'B', resets_at: iso(now + ahead) }]
const partner = async (db, id, email, windows, node = 'B') => {
  await db.query(`insert into relay.partners values ($1, $3, 'claude', $2)`, [id, 's' + id + '0000', node])
  await db.query(`insert into relay.asn_accounts values ($2, $1::jsonb, now())`, [JSON.stringify([{ vendor: 'claude', email, current: true }]), node])
  await db.query(`insert into relay.asn_user_accounts(user_id, vendor, account, windows) values ($1, 'claude', $2, $3::jsonb)`, [U1, email, JSON.stringify(windows)])
}
const run = async (db, node, members) => (await db.query('select relay.room_members_with_quota($1, $2::jsonb) r', [node, JSON.stringify(members)])).rows[0].r

test('自己名下的夥伴額度用完：該成員多一個 quota_out，順序與其他欄位不變；正常、太舊、查不到都不帶', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  await partner(db, 'p_out', 'out@x.tw', win(0, now, 5 * HOUR))
  await partner(db, 'p_ok', 'ok@x.tw', win(70, now, 5 * HOUR), 'C')
  await partner(db, 'p_stale', 'stale@x.tw', [{ name: 'weekly', left_pct: 0, read_at: iso(now - 10 * 24 * HOUR), read_node: 'E', resets_at: iso(now + 5 * HOUR) }], 'E')
  await db.query(`insert into relay.partners values ('p_lost', 'D', 'claude', 'slost0000')`)
  const members = [
    { key: 'B~甲', mine: true, partner_id: 'p_ok', online: true },
    { key: 'B~乙', mine: true, partner_id: 'p_out', online: false, display_label: '乙（我）' },
    { key: 'B~丙', mine: true, partner_id: 'p_lost' },
    { key: 'E~丁', mine: true, partner_id: 'p_stale' },
  ]
  const r = await run(db, 'A', members)
  assert.deepEqual(r, [members[0], { ...members[1], quota_out: true }, members[2], members[3]])
})

test('不是看的人自己名下的夥伴、別人的成員（沒有 mine）、真人、沒有夥伴編號的舊成員：一律不帶，即使額度已用完', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  await partner(db, 'p_out', 'out@x.tw', win(0, now, 5 * HOUR))
  const members = [
    { key: 'B~甲', mine: true, partner_id: 'p_out' },
    { key: 'x:7', mine: false, partner_id: 'p_out' },
    { key: '~u:abc', mine: true },
    { key: 'B~舊', mine: true },
    { key: 'B~乙', mine: 'true', partner_id: 'p_out' },
  ]
  const other = await run(db, 'X', members)
  assert.deepEqual(other, members)
  const own = await run(db, 'A', members)
  assert.deepEqual(own.map(m => m.quota_out === true), [true, false, false, false, false])
})

test('空清單與空值：回空陣列，不報錯', { skip }, async () => {
  const db = await setup()
  assert.deepEqual(await run(db, 'A', []), [])
  assert.deepEqual((await db.query('select relay.room_members_with_quota($1, null) r', ['A'])).rows[0].r, [])
})

closeAtEnd()
