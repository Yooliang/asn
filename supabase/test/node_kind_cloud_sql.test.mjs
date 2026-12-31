import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()

const mig = fs.readFileSync(new URL('../migrations/20261212120000_node_kind_cloud.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const down = fs.readFileSync(new URL('../rollback/20261212120000_node_kind_cloud_down.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('靜態：回填只動邀請建立的節點；建節點寫種類 cloud、machine 照寫；回復先把種類改回 other', () => {
  assert.match(mig, /update relay\.nodes set kind = 'cloud'\s+where created_via = 'cloud-invite' and \(kind is null or kind = 'other'\);/)
  assert.match(mig, /values \(v_id, v_name, p_key_hash, p_bell_topic, 'cloud', 'member', false, '雲端代理', 'active', null, v_t\.id, p_user, 'cloud-invite'\);/)
  assert.match(mig, /function public\.asn_cloud_node_create\(p_user uuid, p_name text, p_key_hash text, p_bell_topic text\)[\s\S]*?security definer\s+set search_path to ''/)
  assert.match(mig, /revoke all on function public\.asn_cloud_node_create\(uuid, text, text, text\) from public, anon, authenticated;/)
  assert.match(mig, /grant execute on function public\.asn_cloud_node_create\(uuid, text, text, text\) to service_role;/)
  assert.doesNotMatch(mig, /grant execute[^;]*to (anon|authenticated|public)/)
  assert.ok(down.indexOf("set kind = 'other'") < down.indexOf('create or replace function public.asn_cloud_node_create'), '回復先改回種類、再還原建節點函式')
  assert.match(down, /values \(v_id, v_name, p_key_hash, p_bell_topic, 'other', 'member', false, '雲端代理', 'active', null, v_t\.id, p_user, 'cloud-invite'\);/)
})

let PGlite = null
PGlite = await fastPGlite()

const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = '22222222-2222-2222-2222-222222222222'

async function setup() {
  const steps = [`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.tenants(id uuid primary key, status text not null default 'active', id_prefix text);
    create table relay.nodes(id text primary key, name text not null, key_hash text not null, bell_topic text not null,
      kind text, role text not null default 'member', can_invite boolean not null default false, machine text,
      status text not null default 'active', last_seen_at timestamptz, tenant_id uuid, owner_user uuid, created_via text,
      constraint nodes_web_check check ((coalesce(kind, '') = 'web') = (key_hash like 'web:%')));
    create table relay.account_events(id bigint generated always as identity primary key, at timestamptz default now(),
      user_id uuid, event text not null, node text, detail jsonb);
    insert into relay.tenants values ('${T1}', 'active', 'n');
    create function relay.asn_ensure_tenant(p_user uuid, p_name text) returns relay.tenants
      language sql set search_path to '' as $$ select * from relay.tenants limit 1 $$;
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, machine, tenant_id, owner_user, created_via) values
      ('nc47a65bc', 'Muse', 'h1', 'b1', 'other', '雲端代理', '${T1}', '${U1}', 'cloud-invite'),
      ('n6ab79727', 'claude 雲端', 'h2', 'b2', null, '雲端代理', '${T1}', '${U1}', 'cloud-invite'),
      ('grok', 'Grok 雲端', 'h3', 'b3', 'grok', 'grok-cloud', '${T1}', '${U1}', null),
      ('w02', '工作機', 'h4', 'b4', 'claude', '工作機', '${T1}', '${U1}', 'login-device'),
      ('aegis', '牧陽 Aegis', 'h5', 'b5', 'other', '雲端', '${T1}', '${U1}', null),
      ('nmanual', '手動雲端', 'h6', 'b6', 'cloud', '某主機', '${T1}', '${U1}', null);`]
  const db = track(await PGlite.after(steps))
  return db
}

const kinds = async db => Object.fromEntries((await db.query('select id, kind from relay.nodes order by id')).rows.map(r => [r.id, r.kind]))

test('實跑：回填把邀請建立的舊節點改成 cloud，其他節點不動', { skip: !PGlite }, async () => {
  const db = await setup()
  await db.exec(mig)
  assert.deepEqual(await kinds(db), { aegis: 'other', grok: 'grok', n6ab79727: 'cloud', nc47a65bc: 'cloud', nmanual: 'cloud', w02: 'claude' })
})

test('實跑：新建雲端代理節點種類是 cloud，machine 照寫「雲端代理」', { skip: !PGlite }, async () => {
  const db = await setup()
  await db.exec(mig)
  const r = (await db.query('select public.asn_cloud_node_create($1, $2, $3, $4) as r', [U1, '新雲端', 'h9', 'b9'])).rows[0].r
  assert.equal(r.name, '新雲端')
  const n = (await db.query('select kind, machine, created_via, role, can_invite from relay.nodes where id = $1', [r.id])).rows[0]
  assert.deepEqual([n.kind, n.machine, n.created_via, n.role, n.can_invite], ['cloud', '雲端代理', 'cloud-invite', 'member', false])
})

test('實跑：回復把種類改回 other、建節點函式還原，別的節點不動', { skip: !PGlite }, async () => {
  const db = await setup()
  await db.exec(mig)
  const created = (await db.query('select public.asn_cloud_node_create($1, $2, $3, $4) as r', [U1, '新雲端', 'h9', 'b9'])).rows[0].r
  await db.exec(down)
  const after = await kinds(db)
  assert.equal(after.nc47a65bc, 'other')
  assert.equal(after.n6ab79727, 'other')
  assert.equal(after[created.id], 'other')
  assert.equal(after.grok, 'grok')
  assert.equal(after.w02, 'claude')
  assert.equal(after.aegis, 'other')
  assert.equal(after.nmanual, 'cloud', '非邀請建立的 cloud 節點回復後不被改動')
  const r = (await db.query('select public.asn_cloud_node_create($1, $2, $3, $4) as r', [U1, '回復後', 'h10', 'b10'])).rows[0].r
  assert.equal((await db.query('select kind from relay.nodes where id = $1', [r.id])).rows[0].kind, 'other')
})
