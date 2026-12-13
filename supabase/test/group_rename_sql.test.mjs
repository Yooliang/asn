import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import crypto from 'node:crypto'

closeAtEnd()
const F = '20261214800000_group_rename.sql'
const NAME = 'public.asn_relay_group_rename'
const SIGNATURE = `${NAME}(uuid, text, text, text)`
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()

test('#2988 版本號沒撞；回復檔拿掉函式；只開給 service_role', () => {
  assert.equal(files.filter(f => f.startsWith(F.split('_')[0] + '_')).length, 1)
  assert.ok(read(`../rollback/${F.replace('.sql', '_down.sql')}`).includes(`drop function if exists ${SIGNATURE};`))
  assert.ok(read(F).includes(`revoke all on function ${SIGNATURE} from public, anon, authenticated;`))
  assert.ok(read(F).includes(`grant execute on function ${SIGNATURE} to service_role;`))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const N1 = 'phn7a1', N2 = 'qqq3c4'
const sha = s => crypto.createHash('sha256').update(s).digest('hex')

async function boot(upTo = F) {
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
  for (const f of files.filter(f => f <= upTo)) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '財務員');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${N1}', '擁有者的手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${N2}', '財務室電腦', 'k2', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '電腦');`)
  return db
}
const rpc = async (db, fn, args) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}
const mine = { p_user: U1, p_node: N1 }, theirs = { p_user: U2, p_node: N2 }
const rows = async (db, sql, args) => (await db.query(sql, args)).rows
const nameOf = async (db, room) => (await rows(db, 'select name from relay.rooms where id = $1', [room]))[0].name
const said = async (db, room) => (await rows(db, 'select from_kind, body from relay.room_messages where room_id = $1 order by seq', [room])).map(r => `${r.from_kind}｜${r.body}`)
const membersOf = async (db, room) => rows(db, 'select member, left_at from relay.room_members where room_id = $1 order by member', [room])

async function twoPeople(db) {
  const g = await rpc(db, 'asn_relay_group_create', { ...mine, p_name: '舊名字', p_ai: [] })
  assert.ok(g.id, JSON.stringify(g))
  const code = 'code-2988-abcdefgh'
  const made = await rpc(db, 'asn_relay_group_invite_create', { ...mine, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: sha(code) })
  assert.ok(!made.error, JSON.stringify(made))
  const joined = await rpc(db, 'asn_relay_group_invite_accept', { ...theirs, p_code_hash: sha(code) })
  assert.ok(!joined.error, JSON.stringify(joined))
  return g.id
}
const rename = (db, room, name, who = mine) => rpc(db, 'asn_relay_group_rename', { ...who, p_room: room, p_title: name })

test('#2988 實跑：建立者改名，名字換了、對話多一句系統訊息、兩邊的電腦都按鈴，成員不動', { skip }, async () => {
  const db = await boot()
  const room = await twoPeople(db)
  const members = await membersOf(db, room), before = await said(db, room)
  const res = await rename(db, room, '  財務小組  ')
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.name, '財務小組')
  assert.equal(await nameOf(db, room), '財務小組')
  assert.deepEqual(await said(db, room), [...before, 'system｜擁有者 把群組名稱改為「財務小組」。'])
  assert.deepEqual([...res.bell_topics].sort(), ['bell-p1', 'bell-q2'])
  assert.deepEqual(await membersOf(db, room), members)
})

test('#2988 實跑：不是建立者、不在群組、借別人的電腦，都改不動也不寫訊息', { skip }, async () => {
  const db = await boot()
  const room = await twoPeople(db)
  const before = await said(db, room)
  assert.equal((await rename(db, room, '別人想改', theirs)).error, 'not_host')
  assert.equal((await rename(db, room, '冒用電腦', { p_user: U2, p_node: N1 })).error, 'forbidden')
  assert.equal((await rename(db, 'nosuchroom', '沒這個群組')).error, 'not_member')
  assert.equal(await nameOf(db, room), '舊名字')
  assert.deepEqual(await said(db, room), before)
})

test('#2988 實跑：不合格的名字不收；同名重按不寫訊息', { skip }, async () => {
  const db = await boot()
  const room = await twoPeople(db)
  const before = await said(db, room)
  for (const bad of ['   ', '長'.repeat(61), '第一行\n第二行']) assert.equal((await rename(db, room, bad)).error, 'bad_request', JSON.stringify(bad))
  const same = await rename(db, room, '舊名字')
  assert.equal(same.ok, true)
  assert.equal(same.bell_topics, undefined)
  assert.deepEqual(await said(db, room), before)
  assert.equal((await rename(db, room, '長'.repeat(60))).ok, true)
})

const CHECK = '20261214900000_group_name_check.sql'
const makers = db => {
  const agent = { p_src_node: N1, p_src_agent: '財務', p_seed: 0, p_extra: [`${N1}~財務`] }
  return room => [
    ['建立', name => rpc(db, 'asn_relay_group_create', { ...mine, p_name: name, p_ai: [] })],
    ['升級', name => rpc(db, 'asn_relay_group_upgrade', { ...mine, ...agent, p_name: name })],
    ['改名', name => rename(db, room, name)],
  ]
}
async function checked(upTo) {
  const db = await boot(upTo)
  const room = await twoPeople(db)
  await db.exec(`insert into relay.roster(node, name, engine) values ('${N1}', '財務', 'claude')`)
  return { db, ways: makers(db)(room) }
}
const BREAKS = [0x0a, 0x85, 0x9f, 0x2028, 0x2029].map(c => `上${String.fromCodePoint(c)}下`)

test('#2988 實跑：換行與控制字元的名稱，建立、升級、改名都退；表情照字數算', { skip }, async () => {
  const { db, ways } = await checked(CHECK)
  const count = async () => (await rows(db, 'select count(*)::int n from relay.rooms'))[0].n
  const before = await count()
  for (const [label, make] of ways) {
    for (const bad of [...BREAKS, '🎉'.repeat(61)]) assert.equal((await make(bad)).error, 'bad_request', `${label} ${JSON.stringify(bad)}`)
  }
  assert.equal(await count(), before)
  for (const [label, make] of ways) {
    const res = await make('🎉'.repeat(60))
    assert.equal(res.error, undefined, `${label} ${JSON.stringify(res)}`)
  }
  const unnamed = await ways[1][1](null)
  assert.equal(unnamed.error, undefined, JSON.stringify(unnamed))
})

test('#2988 實跑：回復檔退回原本的檢查並拿掉輔助函式', { skip }, async () => {
  const { db, ways } = await checked(CHECK)
  await db.exec(read(`../rollback/${CHECK.replace('.sql', '_down.sql')}`))
  for (const [label, make] of ways) assert.equal((await make('上\u2028下')).error, undefined, label)
  const [{ n }] = await rows(db, "select count(*)::int n from pg_proc where proname = 'group_name_has_break'")
  assert.equal(n, 0)
})

test('#2988 實跑：匿名與登入角色不能直接叫這支函式', { skip }, async () => {
  const db = await boot()
  for (const role of ['anon', 'authenticated']) {
    const [r] = await rows(db, 'select has_function_privilege($1, $2, \'execute\') ok', [role, SIGNATURE])
    assert.equal(r.ok, false, role)
  }
})
