import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'

const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r\n/g, '\n').replace(/create extension if not exists \w+[^;]*;/g, '')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const W = 'wrk9b2', H = 'hom7a1', Q = 'qqq3c4'
const OLD = 'p_' + 'a'.repeat(20), NEW = 'p_' + 'b'.repeat(20)
const sha = s => createHash('sha256').update(s).digest('hex')

closeAtEnd()

async function boot() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`)
  for (const f of files) await db.exec(read(f))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '財務員');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${W}', '工作機', 'k1', 'bell-w', 'member', '${T1}', '${U1}', 'active', '電腦'),
      ('${H}', '家用機', 'k2', 'bell-h', 'member', '${T1}', '${U1}', 'active', '電腦'),
      ('${Q}', '財務室', 'k3', 'bell-q', 'member', '${T2}', '${U2}', 'active', '電腦');`)
  return db
}
async function rpc(db, fn, args = {}) {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}
let minute = 0
const talk = (db, name, ask, answer) => db.exec(`
  insert into relay.messages(from_node, from_agent, to_node, to_agent, body, tenant_id, created_at, owner_signed, person_user) values
    ('${H}', public.asn_person_alias('${U1}'), '${W}', '${name}', '${ask}', '${T1}', now() - interval '1 day' + interval '${++minute} minutes', true, '${U1}'),
    ('${W}', '${name}', '${H}', public.asn_person_alias('${U1}'), '${answer}', '${T1}', now() - interval '1 day' + interval '${++minute} minutes', false, '${U1}');`)
const partner = (db, id, name) => db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name, engine) values ('${id}', '${T1}', '${W}', '${name}', 'claude')`)
const online = (db, agent) => db.exec(`insert into relay.roster(node, name, engine) values ('${W}', '${agent}', 'claude') on conflict do nothing`)
async function invite(db, agent, seed = 40) {
  await online(db, agent)
  const code = sha(`${agent}-${++minute}-${seed}`)
  const inv = await rpc(db, 'asn_relay_group_invite_create', { p_user: U1, p_node: H, p_kind: 'conversation', p_room: null, p_src_node: W, p_src_agent: agent, p_seed: seed, p_code_hash: code })
  assert.ok(inv.id, JSON.stringify(inv))
  return code
}
const accept = (db, code) => rpc(db, 'asn_relay_group_invite_accept', { p_user: U2, p_node: Q, p_code_hash: code })
async function seen(db, room) {
  const r = await rpc(db, 'asn_relay_group_read', { p_node: Q, p_agent: null, p_room: room, p_since: null, p_limit: 200, p_owner: false, p_tail: true, p_mark: false, p_signed_user: U2 })
  return r.messages.filter(m => m.is_seed).map(m => m.body)
}
const guestSees = async (db, agent, seed) => seen(db, (await accept(db, await invite(db, agent, seed))).room_id)
const aiOf = async (db, room) => (await db.query(`select member, partner_id from relay.room_members where room_id = $1 and member !~ '^~'`, [room])).rows
async function renamedThenReused() {
  const db = await boot()
  await partner(db, OLD, '小文')
  await talk(db, '小文', '給前一位的私事', '前一位的回答')
  await db.exec(`update relay.partners set current_name = '小武' where partner_id = '${OLD}'`)
  await partner(db, NEW, '小文')
  await talk(db, '小文', '給這一位的話', '這一位的回答')
  await talk(db, '小武', '改名後的話', '改名後的回答')
  return db
}

test('邀人進一對一：只帶這位夥伴的對話，不帶以前同名那位的', { skip }, async () => {
  const db = await renamedThenReused()
  assert.deepEqual(await guestSees(db, '小文'), ['給這一位的話', '這一位的回答'])
})

test('夥伴改過名：改名前的對話照樣算進最近幾則，順序不變', { skip }, async () => {
  const db = await renamedThenReused()
  assert.deepEqual(await guestSees(db, '小武'), ['給前一位的私事', '前一位的回答', '改名後的話', '改名後的回答'])
  assert.deepEqual(await guestSees(db, '小武', 3), ['前一位的回答', '改名後的話', '改名後的回答'])
})

test('沒記到夥伴代號的舊信、沒有代號的夥伴，照舊用名字找', { skip }, async () => {
  const db = await boot()
  await talk(db, '小文', '還沒有代號時的話', '還沒有代號時的回答')
  assert.equal((await db.query(`select count(*)::int n from relay.messages where to_partner_id is not null or from_partner_id is not null`)).rows[0].n, 0)
  assert.deepEqual(await guestSees(db, '小文'), ['還沒有代號時的話', '還沒有代號時的回答'])
  await partner(db, NEW, '小文')
  await talk(db, '小文', '有代號後的話', '有代號後的回答')
  assert.deepEqual(await guestSees(db, '小文'), ['還沒有代號時的話', '還沒有代號時的回答', '有代號後的話', '有代號後的回答'])
})

test('發出邀請後夥伴改名、名字又被別人用走：進來的仍是原本那位和他的對話', { skip }, async () => {
  const db = await boot()
  await partner(db, OLD, '小文')
  await talk(db, '小文', '原本那位的話', '原本那位的回答')
  const code = await invite(db, '小文')
  await db.exec(`update relay.partners set current_name = '小武' where partner_id = '${OLD}'`)
  await online(db, '小武')
  await partner(db, NEW, '小文')
  await talk(db, '小文', '另一位的私事', '另一位的回答')
  const room = (await accept(db, code)).room_id
  assert.deepEqual(await seen(db, room), ['原本那位的話', '原本那位的回答'])
  assert.deepEqual(await aiOf(db, room), [{ member: `${W}~小武`, partner_id: OLD }])
})

test('發出邀請後那位夥伴接了別人的班、代號併掉：照樣找得到接班後的他', { skip }, async () => {
  const db = await boot()
  await partner(db, OLD, '小武')
  await partner(db, NEW, '小文')
  await talk(db, '小文', '接班前的話', '接班前的回答')
  const code = await invite(db, '小文')
  const r = await rpc(db, 'asn_relay_partner_succeed', { p_user: U1, p_caller: H, p_predecessor: OLD, p_node: W, p_name: '小文' })
  assert.equal(r.partner_id, OLD, JSON.stringify(r))
  const room = (await accept(db, code)).room_id
  assert.deepEqual(await seen(db, room), ['接班前的話', '接班前的回答'])
  assert.deepEqual(await aiOf(db, room), [{ member: `${W}~小文`, partner_id: OLD }])
})

test('發出邀請後那位夥伴的名字被收掉：接受時說找不到，不拿同名的頂替，邀請也沒有用掉', { skip }, async () => {
  const db = await boot()
  await partner(db, OLD, '小文')
  await talk(db, '小文', '原本那位的話', '原本那位的回答')
  const code = await invite(db, '小文')
  await db.exec(`update relay.partners set current_name = null where partner_id = '${OLD}'`)
  await partner(db, NEW, '小文')
  assert.deepEqual(await accept(db, code), { error: 'not_found' })
  const { rows } = await db.query(`select (select count(*)::int from relay.rooms) rooms, (select count(*)::int from relay.person_invites where used_at is not null) used`)
  assert.deepEqual(rows, [{ rooms: 0, used: 0 }])
})

test('rollback 換回套用前的那三份，欄位也拿掉', { skip }, async () => {
  const db = await boot()
  await db.exec(fs.readFileSync(new URL('../rollback/20261227480000_group_upgrade_by_partner_down.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n'))
  for (const [fn, f] of [['relay.group_build_upgrade', '20261023170200_groups_p1a_actions.sql'], ['public.asn_relay_group_invite_create', '20261225090000_invite_limit_words.sql'], ['public.asn_relay_group_invite_accept', '20261225090000_invite_limit_words.sql']]) {
    const was = read(f).split(`function ${fn}(`)[1].split('$function$')[1].replace(/ *--[^\n]*/g, '')
    assert.equal((await db.query(`select prosrc from pg_proc where proname = $1`, [fn.split('.')[1]])).rows[0].prosrc, was, fn)
  }
  await partner(db, OLD, '小文')
  await talk(db, '小文', '問', '答')
  assert.deepEqual(await guestSees(db, '小文'), ['問', '答'])
})
