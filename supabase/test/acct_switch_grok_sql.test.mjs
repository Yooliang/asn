import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const dir = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, dir), 'utf8').replace(/\r+\n/g, '\n')
const base = read('20261021040000_asn_account_switch.sql').replace(/irori_relay_/g, 'asn_relay_').split('-- 90 天清理')[0] + 'commit;'
const later = ['20261023160000_acct_report_vendors.sql', '20261024130000_acct_switch_signed.sql', '20261026100000_acct_switch_signed_flag.sql', '20261026200000_acct_vendor_grok.sql']
const widened = '20261229917000_acct_switch_codex.sql'

closeAtEnd()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const TENANT = 'aaaaaaaa-0000-0000-0000-000000000001'
const OWNER = '11111111-1111-1111-1111-111111111111'

async function setup(files) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.tenants(id uuid primary key, owner_user uuid);
    create table relay.nodes(id text primary key, tenant_id uuid, status text default 'active', role text default 'member', owner_user uuid, bell_topic text, unique (tenant_id, id));
    create table relay.asn_presence(node text, updated_at timestamptz default now());
    create function relay.online_window() returns interval language sql immutable as $$ select interval '3 minutes' $$;
    create function public.asn_user_owns_node(p_user uuid, p_node text) returns boolean language sql stable security definer set search_path = '' as $$
      select p_user is not null and exists (select 1 from relay.nodes n join relay.tenants t on t.id = n.tenant_id
        where n.id = p_node and n.status = 'active' and n.owner_user = p_user and t.owner_user = p_user) $$;
    insert into relay.tenants values ('${TENANT}', '${OWNER}');
    insert into relay.nodes(id, tenant_id, role, owner_user, bell_topic) values ('H', '${TENANT}', 'owner', '${OWNER}', 'bell-H'), ('W', '${TENANT}', 'member', '${OWNER}', 'bell-W');`)
  await db.exec(base)
  for (const f of files) await db.exec(read(f))
  await db.exec(`insert into relay.asn_presence(node) values ('W');
    insert into relay.asn_accounts(node, accounts) values ('W', '[{"vendor":"grok","email":"g@x.test","plan":"","current":false},{"vendor":"claude","email":"c@x.test","plan":"max","current":true}]'::jsonb);`)
  return db
}
const one = async (db, sql, args) => (await db.query(sql, args)).rows[0]?.r
const ask = (db, vendor, email) => one(db, 'select public.asn_relay_acct_switch($1, $2, $3, $4, $5::uuid) r', ['H', 'W', vendor, email, OWNER])

test('從別台切換 Grok 帳號：後台收下，那台領得到，帶著是哪一家', { skip }, async () => {
  const db = await setup([...later, widened])
  const sent = await ask(db, 'grok', 'g@x.test')
  assert.match(sent.id, /^[0-9a-f-]{36}$/)
  const taken = await one(db, 'select public.asn_relay_acct_switch_pending($1) r', ['W'])
  assert.deepEqual(taken.requests.map(r => [r.vendor, r.email]), [['grok', 'g@x.test']])
})

test('別家的信箱、沒開放切換的家照樣退回，不會寫進去', { skip }, async () => {
  const db = await setup([...later, widened])
  assert.deepEqual(await ask(db, 'grok', 'c@x.test'), { error: 'unknown_account' })
  assert.deepEqual(await ask(db, 'gemini', 'g@x.test'), { error: 'bad_vendor' })
  assert.equal(await one(db, 'select count(*)::int r from relay.account_switches', []), 0)
})
