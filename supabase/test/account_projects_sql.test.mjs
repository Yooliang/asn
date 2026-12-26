import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { EMPTY_PROJECTS, MAX_PROJECTS, MAX_PROJECT_CHATS, MAX_PROJECT_LEFT, MAX_PROJECT_REMOVED, addProject, moveToProject, removeProject } from '../../app/ui/lib/roster/projects.mjs'
import { canonProjects } from '../../app/ui/lib/roster/projects-sync.mjs'

const DIR = new URL('../migrations/', import.meta.url), DOWN = new URL('../rollback/20261224486000_account_projects_down.sql', import.meta.url)
const MIG = '20261224486000_account_projects.sql'
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r\n/g, '\n').replace(/create extension if not exists \w+[^;]*;/g, '')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'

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
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '財務員');`)
  return db
}
const q = async (db, sql, params) => (await db.query(sql, params)).rows[0].r
const get = (db, have = null, user = U1) => q(db, 'select public.asn_account_projects($1::uuid, null, $2::bigint) r', [user, have])
const put = (db, v, user = U1) => q(db, 'select public.asn_account_projects($1::uuid, $2::jsonb) r', [user, JSON.stringify(v)])
const cool = db => db.exec('update relay.account_projects set at = at - 5000')
const CHAT = 'K/p_0123456789abcdef0123'
const made = addProject(EMPTY_PROJECTS, '官網', { at: 10, id: 'aaaaaaaaaa' })
const A = { ...moveToProject(made.state, CHAT, 'aaaaaaaaaa', 20).state, rev: 1 }

test('專案存得進、讀得回；沒存過是空的；沒變就只回沒變；別人的帳號看不到', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await get(db), { projects: null, owner: T1 })
  assert.deepEqual(await get(db, null, U3), { error: 'not_found' })
  const r = await put(db, { ...A, junk: 1, projects: [{ ...A.projects[0], junk: 2 }] })
  assert.equal(r.projects.rev, 1); assert.equal(canonProjects(r.projects), canonProjects(A))
  assert.deepEqual(Object.keys(r.projects).sort(), ['at', 'members', 'projects', 'removed', 'rev']); assert.ok(!JSON.stringify(r).includes('junk'))
  const back = await get(db)
  assert.deepEqual(back, { ...r, owner: T1 })
  assert.deepEqual(await get(db, back.projects.at), { projects: null, owner: T1, same: true })
  assert.deepEqual(await get(db, back.projects.at - 1), back)
  assert.deepEqual(await get(db, null, U2), { projects: null, owner: T2 })
})

test('版本不是現有加一就不寫、回現有那份；內容一樣不動；兩秒內再寫要等', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await put(db, { ...A, rev: 0 }), { error: 'bad_request' })
  await put(db, A)
  const B = { ...addProject(A, '後台', { at: 30, id: 'bbbbbbbbbb' }).state }
  assert.deepEqual(await put(db, { ...B, rev: 2 }), { error: 'rate_limited' })
  await cool(db)
  for (const rev of [1, 3, 9]) { const s = await put(db, { ...B, rev }); assert.equal(s.stale, true); assert.equal(s.projects.projects.length, 1) }
  assert.equal((await put(db, { ...A, rev: 7 })).projects.rev, 1)
  assert.equal((await put(db, { ...B, rev: 2 })).projects.projects.length, 2)
  await cool(db)
  const C = { ...removeProject(B, 'aaaaaaaaaa', 40).state, rev: 3 }
  assert.equal(canonProjects((await put(db, C)).projects), canonProjects(C))
})

test('格式不對、數量超過、整份太大都不寫；滿載的一份存得下', { skip }, async () => {
  const db = await boot()
  const p = A.projects[0], m = A.members[0]
  const bads = [
    [], 'x', { ...A, projects: null }, { ...A, members: {} }, { ...A, rev: '1' }, { ...A, rev: 1.5 }, { ...A, rev: -1 },
    ...[{ id: 'A' }, { id: 5 }, { name: '' }, { name: '字'.repeat(21) }, { name: 'a\nb' }, { at: 0 }, { at: 1.5 }, { born: '1' }].map(x => ({ ...A, projects: [{ ...p, ...x }] })),
    ...[{ chat: '' }, { chat: 'x'.repeat(201) }, { chat: 'a\nb' }, { project: 'NO' }, { project: null }, { at: -1 }].map(x => ({ ...A, members: [{ ...m, ...x }] })),
    { ...A, removed: [{ id: 'cccccc', at: 1, into: 'X' }] }, { ...A, projects: ['a'] }, { ...A, members: [null] },
    { ...A, projects: Array.from({ length: MAX_PROJECTS + 1 }, (_, i) => ({ ...p, id: `project${i}` })) },
    { ...A, members: Array.from({ length: MAX_PROJECT_CHATS + MAX_PROJECT_LEFT + 1 }, (_, i) => ({ ...m, chat: `room:${i}` })) },
    { ...A, removed: Array.from({ length: MAX_PROJECT_REMOVED + 1 }, (_, i) => ({ id: `project${i}`, at: 1 })) },
  ]
  for (const b of bads) assert.deepEqual(await put(db, b), { error: 'bad_request' }, JSON.stringify(b).slice(0, 80))
  const at = 1_798_000_000_000
  const full = {
    projects: Array.from({ length: MAX_PROJECTS }, (_, i) => ({ id: `projectid${i}`.slice(0, 16), name: '字'.repeat(20), born: at, at })),
    removed: Array.from({ length: MAX_PROJECT_REMOVED }, (_, i) => ({ id: `removedid${i}`, at, into: 'projectid1' })),
    members: Array.from({ length: MAX_PROJECT_CHATS + MAX_PROJECT_LEFT }, (_, i) => ({ chat: `n0123456789abcdef/p_${String(i).padStart(20, '0')}`, project: 'projectid1', at })),
    rev: 1,
  }
  assert.deepEqual(await put(db, { ...full, members: full.members.map((x, i) => ({ ...x, chat: `${i}${'字'.repeat(190)}` })) }), { error: 'too_large' })
  assert.deepEqual(await get(db), { projects: null, owner: T1 })
  assert.equal((await put(db, full)).projects.members.length, 400)
})

test('只有後台角色能呼叫，表沒有開給別人；帳號刪掉就跟著清；重跑與回退都可以', { skip }, async () => {
  const db = await boot()
  await put(db, A)
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`)
    await assert.rejects(get(db), /permission denied/); await assert.rejects(db.query('select * from relay.account_projects'), /permission denied/)
    await db.exec('reset role')
  }
  await db.exec('set role service_role'); assert.equal((await get(db)).projects.rev, 1); await db.exec('reset role')
  assert.equal((await db.query(`select relrowsecurity r from pg_class where oid = 'relay.account_projects'::regclass`)).rows[0].r, true)
  await db.exec(read(MIG)); assert.equal((await get(db)).projects.rev, 1)
  await db.exec(`delete from relay.tenants where id = '${T1}'`)
  assert.equal((await db.query('select count(*)::int n from relay.account_projects')).rows[0].n, 0)
  await db.exec(fs.readFileSync(DOWN, 'utf8'))
  assert.equal((await db.query(`select to_regclass('relay.account_projects') r`)).rows[0].r, null)
})

closeAtEnd()
