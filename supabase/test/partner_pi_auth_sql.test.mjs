import { track, keepUntilEnd, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { normalizeRosterAgents } from '../functions/_shared/roster.ts'

const F = '20261229918000_partner_pi_auth.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(`../migrations/${F}`)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)

test('#1917 靜態：版本號沒撞、在交易內、只多一欄', () => {
  assert.equal(files.filter(f => f.startsWith(F.split('_')[0] + '_')).length, 1)
  for (const s of [mig, down]) {
    assert.match(s, /^begin;$/m); assert.match(s, /^commit;$/m)
    assert.doesNotMatch(s, /grant |create table|drop |delete |truncate/i)
  }
  assert.equal(mig.match(/alter table/g).length, 1)
})

test('#1917 後台轉送：只收 oauth、api_key，其他當沒帶', () => {
  const kept = v => normalizeRosterAgents([{ name: 'a', pi_auth: v }])[0].pi_auth
  assert.deepEqual(['oauth', 'api_key', 'token', '', 1, null, undefined].map(kept), ['oauth', 'api_key', undefined, undefined, undefined, undefined, undefined])
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const SETUP = `create role service_role; create role anon; create role authenticated; create schema auth;
  create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
  create schema storage;
  create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
  create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
  create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`
const USER = '11111111-1111-1111-1111-111111111111'
const TENANT = 'aaaaaaaa-0000-0000-0000-000000000001'
const PARTNER = 'p_0123456789abcdef0123'

test('#1917 實跑：名單帶登入方式，列得出來；Grok 經 pi 用帳號登入才對到訂閱帳號；重套、退回都不壞', { skip }, async () => {
  const db = keepUntilEnd(track(new PGlite()))
  await db.exec(SETUP)
  for (const f of files) await db.exec(read(`../migrations/${f}`).replace(/create extension if not exists \w+[^;]*;/g, ''))
  const q = async (t, a) => (await db.query(t, a)).rows
  await db.exec(`insert into auth.users(id, email) values ('${USER}', 'a@x.y'); insert into relay.tenants(id, owner_user, owner_name) values ('${TENANT}', '${USER}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, tenant_id, owner_user, status, machine, last_seen_at, can_roster) values ('W', 'W', 'k', 'bell-W', 'other', 'owner', '${TENANT}', '${USER}', 'active', 'm', now(), true);
    insert into relay.partners(partner_id, tenant_id, node, engine, model, current_name) values ('${PARTNER}', '${TENANT}', 'W', 'pi', 'xai/grok-4.7', '小皮');
    insert into relay.asn_accounts(node, accounts) values ('W', '[{"vendor":"grok","email":"g@x.tw","plan":"","current":true}]');
    insert into relay.asn_user_accounts(user_id, vendor, account, plan, seen_node) values ('${USER}', 'grok', 'g@x.tw', '', 'W');`)
  const upload = pi_auth => q('select public.asn_relay_roster($1, $2::jsonb) r', ['W', JSON.stringify(normalizeRosterAgents([{ name: '小皮', status: 'idle', engine: 'pi', model: 'xai/grok-4.7', partner_id: PARTNER, pi_auth }]))])
  const listed = async () => (await q('select public.asn_relay_list($1) r', [TENANT]))[0].r[0].agents[0]
  const account = async () => (await q('select account from relay.partner_account($1)', [PARTNER]))[0]?.account ?? null
  const seen = []
  for (const how of ['oauth', 'api_key', undefined]) {
    const r = (await upload(how))[0].r
    assert.equal(r.count, 1, JSON.stringify(r))
    seen.push([(await listed()).pi_auth, await account()])
  }
  assert.deepEqual(seen, [['oauth', 'g@x.tw'], ['api_key', null], [null, null]])
  await db.exec(mig)
  await upload('oauth')
  assert.equal(await account(), 'g@x.tw')
  await db.exec(down)
  await upload('oauth')
  assert.deepEqual([(await listed()).pi_auth, (await listed()).model, await account()], [undefined, 'xai/grok-4.7', null])
  await db.exec(mig)
  await upload('oauth')
  assert.equal((await listed()).pi_auth, 'oauth')
})

closeAtEnd()
