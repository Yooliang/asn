import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261224481000_account_security.sql'
const PREV = '20261207210000_other_account_auto.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const body = (sql, name) => {
  const s = sql.indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 10) + 11)
}
const noComments = sql => sql.split('\n').filter(l => !/^\s*--/.test(l)).join('\n')
const SETTINGS = 'public.asn_account_settings'
const FLAGS = 'public.asn_relay_account_flags'

test('#5998 靜態：交易內、只給 service_role、不動表；沒有註解；回復檔的兩支函式本體＝上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261224481000_')).length, 1, '版本號沒撞')
  for (const name of [SETTINGS, FLAGS]) assert.equal(files.filter(f => f < F && read(f).includes(`create or replace function ${name}(`)).at(-1), PREV, name)
  for (const f of [mig, down]) {
    assert.match(f, /^begin;$/m)
    assert.match(f, /^commit;$/m)
    assert.doesNotMatch(f, /--/, '程式與 SQL 不寫註解')
    assert.doesNotMatch(f, /grant [^;]*to (anon|authenticated|public)/)
    assert.doesNotMatch(f, /create table|drop table|alter table|create policy|truncate|delete from/i)
  }
  for (const sig of [`${SETTINGS}(uuid, integer, boolean, jsonb)`, `${FLAGS}(text)`]) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(mig.includes(`grant execute on function ${sig} to service_role;`), sig)
  }
  for (const name of [SETTINGS, FLAGS]) assert.equal(body(down, name), noComments(body(read(PREV), name)), `${name} 回復成上一版`)
  assert.match(body(mig, SETTINGS), /select \* into v_t from relay\.tenants where owner_user = p_user for update;/, '兩台同時改不同項目時，讀帳號那一句先鎖住，後到的讀到先改的，不互蓋')
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const PC = 'wrk9b2', PH = 'phn1a1', OTHER = 'qqq3c4', FOREIGN = 'frn3c4', LOOSE = 'lse6f6', GONE = 'gon5e5'

async function boot(include = f => f <= F) {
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
  for (const f of files.filter(include)) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name, features) values ('${T1}', '${U1}', '擁有者', '{"device_prefs":{"order":["x"]}}'), ('${T2}', '${U2}', '財務員', '{}');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('${PC}', '30家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('${PH}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機', 'android'),
      ('${OTHER}', '別人的電腦', 'k4', 'bell-q', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows'),
      ('${FOREIGN}', '外部成員', 'k5', 'bell-f', 'member', '${T1}', '${U2}', 'active', '電腦', 'windows'),
      ('${LOOSE}', '沒主人', 'k6', 'bell-l', 'member', '${T1}', null, 'active', '電腦', 'windows'),
      ('${GONE}', '停用的', 'k7', 'bell-g', 'member', '${T1}', '${U1}', 'disabled', '電腦', 'windows');`)
  return db
}

const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const settings = (db, user, sec = null, limit = null, auto = null) => one(db, `${SETTINGS}($1, $2, $3, $4)`, [user, limit, auto, sec === null ? null : JSON.stringify(sec)])
const flags = (db, node) => one(db, `${FLAGS}($1)`, [node])
const features = async db => (await db.query(`select features f from relay.tenants where id = '${T1}'`)).rows[0].f

test('#5998 帳號層：沒設過是空的（由後台補起始值）；改了存在帳號、不蓋到其他設定；同一個帳號的電腦與手機讀到同一個值', { skip }, async () => {
  const db = await boot()
  assert.deepEqual((await settings(db, U1)).security, {})
  assert.deepEqual((await flags(db, PC)).security, {})
  await settings(db, U1, null, 30, false)
  const r = await settings(db, U1, { keep_photo_location: true })
  assert.deepEqual(r, { ai_wake_limit: 30, other_account_auto: false, security: { keep_photo_location: true } })
  assert.deepEqual(await features(db), { device_prefs: { order: ['x'] }, ai_wake_limit: 30, other_account_auto: false, security: { keep_photo_location: true } })
  for (const node of [PC, PH]) assert.deepEqual(await flags(db, node), { other_account_auto: false, security: { keep_photo_location: true } }, node)
  assert.deepEqual((await settings(db, U1, { other_key: false })).security, { keep_photo_location: true, other_key: false }, '各鍵各改各的')
  assert.deepEqual((await settings(db, U1, { keep_photo_location: false })).security, { keep_photo_location: false, other_key: false })
  assert.deepEqual((await settings(db, U2)).security, {}, '別的帳號不受影響')
  assert.deepEqual((await flags(db, OTHER)).security, {})
  for (const node of [FOREIGN, LOOSE]) assert.deepEqual(await flags(db, node), { other_account_auto: false }, `${node} 不是帳號主人的節點：不帶安全性設定，電腦照原值、不當成讀到`)
  assert.deepEqual(await flags(db, GONE), { error: 'forbidden' })
  assert.equal((await one(db, `${SETTINGS}($1, $2)`, [U1, 40])).ai_wake_limit, 40, '舊的兩個參數呼叫照常')
})

test('#5998 資料庫這一層也守門：不是物件、空的、鍵名不對、值不是布林、鍵太多都回 bad_request，不寫入', { skip }, async () => {
  const db = await boot()
  for (const bad of [[true], 'x', {}, { 'Bad-Key': true }, { keep_photo_location: 'true' }, { keep_photo_location: 1 }]) {
    assert.deepEqual(await settings(db, U1, bad), { error: 'bad_request' }, JSON.stringify(bad))
  }
  assert.deepEqual(await settings(db, U1, Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${i < 26 ? '' : 'x'}`, true]))), { error: 'bad_request' })
  assert.equal((await features(db)).security, undefined)
})

test('#5998 還原驗證：套用前資料庫不認得 p_security；回復檔實跑回到舊行為，再套回正常', { skip }, async () => {
  const before = await boot(f => f < F)
  await assert.rejects(() => settings(before, U1, { keep_photo_location: true }))
  const db = await boot()
  await settings(db, U1, { keep_photo_location: true })
  await db.exec(down)
  assert.deepEqual(await one(db, `${SETTINGS}($1)`, [U1]), { ai_wake_limit: 20, other_account_auto: true })
  assert.deepEqual(await flags(db, PC), { other_account_auto: true })
  await db.exec(mig)
  assert.deepEqual((await flags(db, PH)).security, { keep_photo_location: true }, '存過的值留著')
  const grants = (await db.query(`select grantee from information_schema.routine_privileges where routine_name in ('asn_account_settings', 'asn_relay_account_flags') and grantee in ('anon', 'authenticated', 'PUBLIC')`)).rows
  assert.deepEqual(grants, [])
})

closeAtEnd()
