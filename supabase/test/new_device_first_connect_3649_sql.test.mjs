import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const rd = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const MIG = rd('migrations/20261214600000_new_device_first_connect.sql')
const DOWN = rd('rollback/20261214600000_new_device_first_connect_down.sql')
const WRITER = rd('migrations/20261214300000_node_platform_one_writer.sql')
const REPLACE = rd('migrations/20261124210000_device_replace.sql')
const WINDOW = rd('migrations/20261123120000_online_window.sql')
const LABEL = rd('migrations/20261124100000_unnamed_device_label.sql')
const RENAME = rd('migrations/20261113500000_device_rename.sql')
const OWNS = rd('migrations/20261021060000_owner_signed.sql')
const grab = (src, start) => { const i = src.indexOf(start); assert.ok(i >= 0, start); return src.slice(i, src.indexOf('$function$;', i) + '$function$;'.length) }
const noComment = t => t.replace(/\n\s*--.*$/gm, '')

closeAtEnd()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 pglite'

const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-1111-1111-1111-111111111111'

test('靜態：名單回報那條路徑也會查新設備；回復檔換回原本兩個函式', () => {
  assert.match(grab(MIG, 'create or replace function public.asn_relay_set_platform('), /node_platform_write\(p_node, p_platform, p_closed_reason, true, false, true\)/)
  assert.match(grab(DOWN, 'create or replace function public.asn_relay_set_platform('), /node_platform_write\(p_node, p_platform, p_closed_reason, true, false, false\)/)
  assert.ok(DOWN.includes(noComment(grab(REPLACE, 'create or replace function relay.new_device_check('))))
  assert.ok(DOWN.includes(grab(WRITER, 'create or replace function public.asn_relay_set_platform(')))
  assert.match(MIG, /revoke all on function relay\.new_device_check\(text\) from public, anon, authenticated;/)
  assert.match(MIG, /grant execute on function public\.asn_relay_set_platform\(text, text, text\) to service_role;/)
  assert.doesNotMatch(MIG, /^\s*--/m)
})

async function boot({ down = false } = {}) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.tenants(id uuid primary key, owner_user uuid, status text default 'active', features jsonb);
    create table relay.nodes(id text primary key, name text, owner_user uuid, tenant_id uuid, status text default 'active', kind text, platform text, created_via text,
      launch_closed_reason text, last_seen_at timestamptz, created_at timestamptz not null default now(), name_by_owner boolean not null default false);
    create table relay.asn_presence(node text, window_name text, updated_at timestamptz not null default now());
    create table relay.room_members(room_id text, member text, display_name text, primary key (room_id, member));
    create table relay.account_events(id bigint generated always as identity primary key, at timestamptz default now(), user_id uuid, event text not null, node text, detail jsonb);
    create table relay.notices_log(id bigint generated always as identity primary key, node text, topic text, body text);
    create function public.asn_relay_send_notice(p_node text, p_topic text, p_body text, p_limit integer default 3, p_window interval default interval '1 hour') returns jsonb language plpgsql as $$
      begin insert into relay.notices_log (node, topic, body) values (p_node, p_topic, p_body); return jsonb_build_object('ok', true, 'notify', 'sent'); end $$;
    insert into relay.tenants values ('${T1}', '${U1}', 'active', null);`)
  await db.exec(OWNS.slice(OWNS.indexOf('create or replace function public.asn_user_owns_node'), OWNS.indexOf('grant execute on function public.asn_user_owns_node')))
  await db.exec(grab(WINDOW, 'create or replace function relay.online_window()'))
  await db.exec(grab(RENAME, 'create or replace function relay.device_name_ok('))
  await db.exec(grab(LABEL, 'create or replace function relay.device_label('))
  await db.exec(REPLACE)
  await db.exec(WRITER)
  await db.exec(MIG)
  if (down) await db.exec(DOWN)
  const one = async (t, a) => (await db.query(t, a)).rows[0].r
  return {
    db,
    node: (id, o = {}) => db.query(`insert into relay.nodes (id, name, owner_user, tenant_id, status, kind, platform, created_via, last_seen_at, created_at)
      values ($1, $2, $3, $4, 'active', $5, $6, $7, now() - ($8 || ' hours')::interval, now() - ($9 || ' hours')::interval)`,
      [id, o.name ?? id, U1, T1, o.kind ?? null, o.platform ?? null, o.via ?? null, String(o.seen ?? 0), String(o.age ?? 1)]),
    roster: (id, p) => one('select public.asn_relay_set_platform($1, $2, null) r', [id, p]),
    online: (id, p) => one('select public.asn_relay_set_node_platform($1, $2) r', [id, p]),
    notices: async () => (await db.query('select node, topic, body from relay.notices_log order by id')).rows,
  }
}

test('實跑：名單回報（帶平台）比在線回報先到，新電腦第一次連上也提醒一次；在線回報晚到不再發第二則', { skip }, async () => {
  const b = await boot()
  await b.node('nw', { name: '新電腦' })
  await b.roster('nw', 'windows')
  assert.equal((await b.notices()).length, 1)
  await b.online('nw', 'windows')
  assert.equal((await b.notices()).length, 1, '同一台只發一次')
  const n = (await b.notices())[0]
  assert.equal(n.node, 'nw')
  assert.equal(n.topic, 'new_device')
  assert.match(n.body, /^有一台新的電腦連上了：/)
})

test('實跑：已經提醒過的同一台，平台被清空再回報（名單回報、在線回報、直接再查）也不再發第二則', { skip }, async () => {
  const b = await boot()
  await b.node('nw', { name: '新電腦' })
  await b.roster('nw', 'windows')
  assert.equal((await b.notices()).length, 1)
  await b.db.exec("update relay.nodes set platform = null where id = 'nw'")
  await b.roster('nw', 'windows')
  await b.db.exec("update relay.nodes set platform = null where id = 'nw'")
  await b.online('nw', 'windows')
  assert.equal((await b.db.query("select new_device_noticed_at is not null as done from relay.nodes where id = 'nw'")).rows[0].done, true)
  assert.equal((await b.db.query("select relay.new_device_check('nw') r")).rows[0].r.notify, 'skipped')
  assert.equal((await b.notices()).length, 1, '同一台只發一次')
})

test('實跑：在線回報先到也提醒一次；沒有同帳號離線的同平台舊電腦也照發，內文不叫人去取代舊設備', { skip }, async () => {
  const b = await boot()
  await b.node('nw', { name: '新電腦' })
  await b.online('nw', 'macos')
  await b.roster('nw', 'macos')
  const list = await b.notices()
  assert.equal(list.length, 1)
  assert.doesNotMatch(list[0].body, /取代舊設備/)
})

test('實跑：有離線的同平台舊電腦時，內文照舊帶取代舊設備的提示', { skip }, async () => {
  const b = await boot()
  await b.node('old', { name: '舊電腦', platform: 'windows', seen: 48, age: 500 })
  await b.node('nw', { name: '新電腦' })
  await b.roster('nw', 'windows')
  const list = await b.notices()
  assert.equal(list.length, 1)
  assert.match(list[0].body, /取代舊設備/)
})

test('實跑：雲端代理、網頁、手機沒有舊設備時不發；手機有離線的舊手機才照舊發；超過七天的不算新', { skip }, async () => {
  const b = await boot()
  await b.node('cloud1', { kind: 'cloud' })
  await b.node('cloud2', { via: 'cloud-invite' })
  await b.node('web1', { kind: 'web' })
  await b.node('ph1')
  await b.node('oldnode', { age: 24 * 8 })
  await b.roster('cloud1', 'linux')
  await b.roster('cloud2', 'linux')
  await b.roster('web1', 'windows')
  await b.online('ph1', 'android')
  await b.roster('oldnode', 'windows')
  assert.deepEqual(await b.notices(), [])
  await b.node('oldphone', { platform: 'android', seen: 48, age: 500 })
  await b.node('ph2')
  await b.online('ph2', 'android')
  const list = await b.notices()
  assert.equal(list.length, 1)
  assert.equal(list[0].node, 'ph2')
  assert.match(list[0].body, /^有一台新的手機連上了：/)
})

test('實跑：回復後回到原本的行為（沒有舊電腦就不發、名單回報不查）', { skip }, async () => {
  const b = await boot({ down: true })
  await b.node('nw', { name: '新電腦' })
  await b.roster('nw', 'windows')
  await b.online('nw', 'windows')
  assert.deepEqual(await b.notices(), [])
})
