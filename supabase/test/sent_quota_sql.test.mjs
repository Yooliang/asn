import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const DIR = new URL('../migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const F = '20261219170000_sent_quota.sql'
const mig = rd(fs.readFileSync(new URL(F, DIR), 'utf8'))
const pq = rd(fs.readFileSync(new URL('20261219150000_partner_quota.sql', DIR), 'utf8'))
const down = rd(fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))

test('靜態：只授權 service_role；回復檔拿掉函式；不碰資料表；只回額度出口的結果', () => {
  assert.match(mig, /revoke all on function public\.asn_relay_sent_quota\(text, uuid\) from public, anon, authenticated;/)
  assert.match(mig, /grant execute on function public\.asn_relay_sent_quota\(text, uuid\) to service_role;/)
  assert.doesNotMatch(mig, /grant execute[^;]*to (anon|authenticated|public)/)
  assert.doesNotMatch(mig, /alter table|create table|insert into|update relay|delete from/i)
  assert.match(mig, /return public\.asn_relay_partner_quota_for\(p_from_node, v_partner\);/)
  assert.match(down, /drop function if exists public\.asn_relay_sent_quota\(text, uuid\);/)
})

let PGlite = null
PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const U2 = '22222222-2222-2222-2222-222222222222'
const iso = ms => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
const HOUR = 3600_000
const NONE = { state: 'unknown', window: null, resets_at: null, read_at: null }

async function setup() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, status text default 'active', owner_user uuid);
    create table relay.partners(partner_id text primary key, node text, engine text, current_session text);
    create table relay.partner_sessions(partner_id text, session_id text, usage_custom_config boolean);
    create table relay.asn_accounts(node text primary key, accounts jsonb not null default '[]', updated_at timestamptz not null default now());
    create table relay.asn_user_accounts(user_id uuid, vendor text, account text, windows jsonb not null default '[]', nodes jsonb not null default '[]');
    create table relay.messages(id uuid primary key default gen_random_uuid(), from_node text, to_node text, to_agent text, to_partner_id text, person_user uuid, fanout_id uuid);
    create function public.asn_user_owns_node(p_user uuid, p_node text) returns boolean language sql stable security definer set search_path = '' as $$
      select p_user is not null and exists (select 1 from relay.nodes n where n.id = p_node and n.status = 'active' and n.owner_user = p_user) $$;
    insert into relay.nodes values ('A', 'active', '${U1}'), ('B', 'active', '${U1}'), ('X', 'active', '${U2}');`)
  await db.exec(pq)
  await db.exec(mig)
  return db
}
const win = (pct, now, ahead) => [{ name: 'weekly', left_pct: pct, read_at: iso(now - 60_000), read_node: 'B', resets_at: iso(now + ahead) }]
const partner = async (db, id, email, windows) => {
  await db.query(`insert into relay.partners values ($1, 'B', 'claude', $2)`, [id, 's' + id + '0000'])
  await db.query(`insert into relay.asn_accounts values ('B', $1::jsonb, now()) on conflict (node) do update set accounts = relay.asn_accounts.accounts || excluded.accounts`, [JSON.stringify([{ vendor: 'claude', email, current: true }])])
  await db.query(`insert into relay.asn_user_accounts(user_id, vendor, account, windows) values ($1, 'claude', $2, $3::jsonb)`, [U1, email, JSON.stringify(windows)])
}
const msg = async (db, from, toPartner, toAgent = 'agent') => (await db.query(`insert into relay.messages(from_node, to_node, to_agent, to_partner_id) values ($1, 'B', $2, $3) returning id`, [from, toAgent, toPartner])).rows[0].id
const ask = async (db, from, id) => (await db.query('select public.asn_relay_sent_quota($1, $2::uuid) r', [from, id])).rows[0].r

test('寄出的信：收件夥伴額度用完就回用完與重置時間；有剩回正常', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  await partner(db, 'p_out', 'out@x.tw', win(0, now, 5 * HOUR))
  const out = await ask(db, 'A', await msg(db, 'A', 'p_out'))
  assert.equal(out.state, 'exhausted'); assert.equal(out.window, 'weekly'); assert.equal(out.resets_at, iso(now + 5 * HOUR))
  const db2 = await setup()
  await partner(db2, 'p_ok', 'ok@x.tw', win(70, now, 5 * HOUR))
  assert.equal((await ask(db2, 'A', await msg(db2, 'A', 'p_ok'))).state, 'ok')
})

test('沒有指名收件夥伴（寄給本人、系統通知、只寄給設備）、查無此信、不是自己寄的信：回空，不回額度', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  await partner(db, 'p_out', 'out@x.tw', win(0, now, 5 * HOUR))
  assert.equal(await ask(db, 'A', await msg(db, 'A', null, null)), null)
  assert.equal(await ask(db, 'A', '00000000-0000-0000-0000-000000000000'), null)
  assert.equal(await ask(db, 'A', null), null)
  const person = await db.query(`insert into relay.messages(from_node, to_node, to_agent, to_partner_id, person_user) values ('A', 'u:3cda66252c34', 'x', 'p_out', gen_random_uuid()) returning id`)
  const fan = await db.query(`insert into relay.messages(from_node, to_node, to_agent, to_partner_id, person_user, fanout_id) values ('A', 'W1', 'x', 'p_out', gen_random_uuid(), gen_random_uuid()) returning id`)
  assert.equal(await ask(db, 'A', person.rows[0].id), null)
  assert.equal(await ask(db, 'A', fan.rows[0].id), null)
  const id = await msg(db, 'A', 'p_out')
  assert.equal(await ask(db, 'B', id), null)
  assert.equal(await ask(db, null, id), null)
})

test('寄件節點與收件夥伴不是同一人、查無此夥伴（信上的夥伴編號是空的）：寄信回應逐位元相同，都是查不到、都帶欄位', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  await partner(db, 'p_out', 'out@x.tw', win(0, now, 5 * HOUR))
  const other = await ask(db, 'X', await msg(db, 'X', 'p_out'))
  const ghost = await ask(db, 'X', await msg(db, 'X', null, 'nobody'))
  const sameOwnerGhost = await ask(db, 'A', await msg(db, 'A', null, 'nobody'))
  assert.deepEqual(other, NONE)
  assert.equal(JSON.stringify(other), JSON.stringify(ghost))
  assert.equal(JSON.stringify(other), JSON.stringify(sameOwnerGhost))
})

closeAtEnd()
