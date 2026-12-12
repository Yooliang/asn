import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()

const MIG = '20261214200000_tighten_default_privileges.sql'
const ROLLBACK = new URL('../rollback/20261214200000_tighten_default_privileges_down.sql', import.meta.url)
const CLIENT = ['anon', 'authenticated']
const NONE = { table: false, sequence: false, view: false, fn: false }
const ALL = { table: true, sequence: true, view: true, fn: true }
const files = migrationFiles()
const statements = sql => sql.split(';').map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean)

test('靜態：版本號不撞；單一交易；只有收權限的句子、沒有註釋；附回復檔', () => {
  assert.equal(files.filter(f => f.startsWith('20261214200000_')).length, 1)
  const sql = readMigration(MIG)
  const all = statements(sql)
  assert.equal(all[0], 'begin')
  assert.equal(all.at(-1), 'commit')
  assert.ok(all.length > 2)
  for (const s of all.slice(1, -1)) assert.match(s, /^(alter default privileges for role postgres( in schema public)? revoke |revoke all on all sequences in schema public from anon, authenticated$)/)
  assert.doesNotMatch(sql, /--|\/\*/)
  assert.ok(fs.existsSync(ROLLBACK))
})

let PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

async function boot() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  await db.exec(`alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;`)
  for (const f of files.filter(f => f < MIG)) await db.exec(runnable(readMigration(f)))
  return db
}
const apply = db => db.exec(readMigration(MIG))
const rollback = db => db.exec(fs.readFileSync(ROLLBACK, 'utf8'))
const probe = (db, n) => db.exec(`create table public.probe_t${n}(id serial primary key);
  create view public.probe_v${n} as select 1 a;
  create function public.probe_f${n}() returns int language sql as 'select 1';
  create function relay.probe_r${n}() returns int language sql as 'select 1';`)
const rights = async (db, n, role) => (await db.query(`select
  has_table_privilege('${role}', 'public.probe_t${n}', 'select,insert,update,delete') as "table",
  has_sequence_privilege('${role}', 'public.probe_t${n}_id_seq', 'usage,select,update') as "sequence",
  has_table_privilege('${role}', 'public.probe_v${n}', 'select') as "view",
  has_function_privilege('${role}', 'public.probe_f${n}()', 'execute') as "fn"`)).rows[0]
const relayFn = async (db, n, role) => (await db.query(`select has_function_privilege('${role}', 'relay.probe_r${n}()', 'execute') as x`)).rows[0].x
const grants = async db => (await db.query(`select 'f ' || p.oid::regprocedure::text as k, coalesce(p.proacl::text, '') as a
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'relay')
  union all select 't ' || n.nspname || '.' || c.relname, coalesce(c.relacl::text, '')
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'relay') and c.relkind in ('r', 'p', 'v', 'm')
  order by 1`)).rows
const sequences = async db => (await db.query(`select c.relname,
    has_sequence_privilege('anon', c.oid, 'usage,select,update') as anon,
    has_sequence_privilege('authenticated', c.oid, 'usage,select,update') as authenticated,
    has_sequence_privilege('service_role', c.oid, 'usage') as service
  from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'S' and n.nspname = 'public' order by 1`)).rows

test('實跑：套之後新的表、檢視、序號、函式都不開給 anon／authenticated，伺服端照舊（套之前是開的）', { skip }, async () => {
  const db = await boot()
  await probe(db, 1)
  for (const role of CLIENT) {
    assert.deepEqual(await rights(db, 1, role), ALL)
    assert.equal(await relayFn(db, 1, role), true)
  }
  await apply(db)
  await probe(db, 2)
  for (const role of CLIENT) {
    assert.deepEqual(await rights(db, 2, role), NONE)
    assert.equal(await relayFn(db, 2, role), false)
  }
  assert.deepEqual(await rights(db, 2, 'service_role'), ALL)
  await db.exec('set role anon')
  await assert.rejects(db.query('select public.probe_f2()'), /permission denied/)
  await db.exec('reset role')
})

test('實跑：既有的序號收回、伺服端還用得到；既有的表與函式授權一個字都不變', { skip }, async () => {
  const db = await boot()
  const before = await grants(db)
  const open = await sequences(db)
  assert.ok(open.length > 0 && open.every(r => r.anon && r.authenticated))
  await apply(db)
  assert.deepEqual(await grants(db), before)
  const closed = await sequences(db)
  assert.equal(closed.length, open.length)
  assert.ok(closed.every(r => !r.anon && !r.authenticated && r.service))
})

test('實跑：回復檔把預設與序號授權放回去，再套一次一樣收得掉', { skip }, async () => {
  const db = await boot()
  const open = await sequences(db)
  await apply(db)
  await rollback(db)
  assert.deepEqual(await sequences(db), open)
  await probe(db, 3)
  for (const role of CLIENT) {
    assert.deepEqual(await rights(db, 3, role), ALL)
    assert.equal(await relayFn(db, 3, role), true)
  }
  await apply(db)
  await probe(db, 4)
  for (const role of CLIENT) assert.deepEqual(await rights(db, 4, role), NONE)
})
