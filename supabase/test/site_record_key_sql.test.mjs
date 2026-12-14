import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { mergePlatforms } from '../../release/site_record_platforms.mjs'

closeAtEnd()

const MIG = '20261216070000_site_record_key.sql'
const ROLLBACK = new URL('../rollback/20261216070000_site_record_key_down.sql', import.meta.url)
const read = () => readMigration(MIG).replace(/\r\n/g, '\n')
const rollbackSql = () => fs.readFileSync(ROLLBACK, 'utf8').replace(/\r\n/g, '\n')
const files = migrationFiles()

const definition = (sql, name) => {
  const start = sql.indexOf(`create or replace function ${name}(`)
  assert.ok(start >= 0, name)
  const body = sql.indexOf('$function$', start) + '$function$'.length
  return sql.slice(start, sql.indexOf('$function$;', body) + '$function$;'.length)
}

test('靜態：單一交易、不放任何一把金鑰、只開給伺服端、回復檔的函式與套用前逐字相同', () => {
  const sql = read()
  assert.match(sql, /^begin;$/m)
  assert.match(sql, /^commit;$/m)
  assert.doesNotMatch(sql, /insert into relay\.site_record_keys/i)
  assert.doesNotMatch(sql, /grant [^;]*to (anon|authenticated|public)/i)
  assert.match(sql, /alter table relay\.site_record_keys enable row level security/)
  assert.match(sql, /revoke all on relay\.site_record_keys from public, anon, authenticated/)
  const down = rollbackSql()
  for (const [file, name] of [
    ['20261027200000_site_write.sql', 'public.asn_relay_site_release_upsert'],
    ['20261027210000_site_writer_owner.sql', 'relay.site_writer_tenant'],
  ]) {
    const before = definition(readMigration(file).replace(/\r\n/g, '\n'), name)
    assert.ok(down.includes(before), name)
    const redefined = files.filter(f => f < MIG && readMigration(f).includes(`create or replace function ${name}(`))
    assert.equal(redefined.at(-1), file, `${name} 套用前的定義要取最後一支`)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const USER = '11111111-1111-1111-1111-111111111111'
const TENANT = 'aaaaaaaa-0000-0000-0000-000000000001'
const NODE = 'wrk9b2'
const hash = s => createHash('sha256').update(s).digest('hex')
const KEY = hash('site-record-test-key')
const REL = { version: '9.0.1', released_on: '2026-10-28', items: ['新增：官網版本紀錄'], platforms: ['官網'], commit_sha: 'abc1234' }

async function chain(db, keep) {
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(keep)) await db.exec(runnable(readMigration(f)))
}

async function boot() {
  const db = track(new PGlite())
  await chain(db, f => f <= MIG)
  await db.exec(`insert into auth.users(id, email) values ('${USER}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${TENANT}', '${USER}', '負責人');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${NODE}', '工作機', 'k2', 'bell-w1', 'member', '${TENANT}', '${USER}', 'active', '工作機');
    insert into relay.site_writers(tenant_id) values ('${TENANT}');
    insert into relay.site_record_keys(key_hash, tenant_id) values ('${KEY}', '${TENANT}');`)
  return db
}

const write = async (db, data, key = KEY) => (await db.query('select public.asn_relay_site_record_write($1, $2) r', [key, JSON.stringify(data)])).rows[0].r
const nodeWrite = async (db, data) => (await db.query('select public.asn_relay_site_release_upsert($1, $2) r', [NODE, JSON.stringify(data)])).rows[0].r
const stored = async (db, version = REL.version) => (await db.query('select * from public.asn_site_releases where version = $1', [version])).rows[0]
const logs = async db => (await db.query('select node, action, target from relay.site_write_log order by id')).rows

test('實跑：名單內的金鑰寫得進版本紀錄，寫入記錄記成 site-record', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await write(db, REL), { ok: true, version: '9.0.1', created: true })
  assert.deepEqual((await stored(db)).platforms, ['官網'])
  assert.deepEqual(await logs(db), [{ node: 'site-record', action: 'release', target: '9.0.1' }])
})

test('實跑：名單外、空的、已撤銷、租戶停用、租戶移出寫入名單的金鑰一律 unauthorized，不寫入', { skip }, async () => {
  const db = await boot()
  const denied = { error: 'unauthorized' }
  assert.deepEqual(await write(db, REL, hash('別把金鑰')), denied)
  assert.deepEqual(await write(db, REL, 'k2'), denied)
  assert.deepEqual(await write(db, REL, null), denied)
  await db.exec(`update relay.tenants set status = 'suspended' where id = '${TENANT}'`)
  assert.deepEqual(await write(db, REL), denied)
  await db.exec(`update relay.tenants set status = 'active' where id = '${TENANT}'; update relay.site_record_keys set revoked_at = now()`)
  assert.deepEqual(await write(db, REL), denied)
  await db.exec(`update relay.site_record_keys set revoked_at = null; delete from relay.site_writers`)
  assert.deepEqual(await write(db, REL), denied)
  assert.equal(await stored(db), undefined)
  assert.deepEqual(await logs(db), [])
})

test('實跑：這把金鑰不是節點金鑰，節點驗證與其他官網寫入都不認', { skip }, async () => {
  const db = await boot()
  assert.equal((await db.query('select * from public.asn_relay_auth($1)', [KEY])).rows.length, 0)
  for (const fn of ['meeting_add', 'release_upsert', 'item_upsert']) {
    const r = (await db.query(`select public.asn_relay_site_${fn}($1, '{}'::jsonb) r`, [KEY])).rows[0].r
    assert.deepEqual(r, { error: 'not_allowed' }, fn)
  }
})

test('實跑：anon／authenticated 不能執行、不能讀金鑰表；表裡只收雜湊', { skip }, async () => {
  const db = await boot()
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`)
    await assert.rejects(db.query(`select public.asn_relay_site_record_write('${KEY}', '{}'::jsonb)`), /permission denied/)
    await assert.rejects(db.query('select * from relay.site_record_keys'), /permission denied/)
    await db.exec('reset role')
  }
  await assert.rejects(db.exec(`insert into relay.site_record_keys(key_hash, tenant_id) values ('原文金鑰', '${TENANT}')`), /site_record_keys_hash_check/)
})

test('實跑：格式檢查沿用發版寫入的規則', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await write(db, { ...REL, version: 'v9' }), { error: 'bad_request', field: 'version' })
  assert.deepEqual(await write(db, { ...REL, items: ['<b>x</b>'] }), { error: 'unsafe_content', field: 'items' })
  assert.deepEqual(await write(db, { ...REL, platforms: '官網' }), { error: 'bad_request', field: 'platforms' })
  assert.deepEqual(await write(db, { version: '9.0.1' }), { error: 'missing_fields', field: 'released_on' })
  assert.equal(await stored(db), undefined)
})

test('實跑：平台在資料庫端取聯集，順序同 mergePlatforms；帶空清單或 null 不會清掉；同版號重跑是更新', { skip }, async () => {
  const db = await boot()
  await write(db, { ...REL, platforms: ['家用機', 'Play'] })
  assert.deepEqual(await write(db, { ...REL, platforms: ['Linux'] }), { ok: true, version: '9.0.1', created: false })
  await write(db, { ...REL, platforms: ['官網', 'Linux'] })
  const want = mergePlatforms(['Play', '家用機', 'Linux'], ['官網', 'Linux'])
  assert.deepEqual((await stored(db)).platforms, want)
  for (const platforms of [[], null]) {
    assert.equal((await write(db, { version: '9.0.1', platforms })).ok, true)
    assert.deepEqual((await stored(db)).platforms, want)
  }
  await write(db, { version: '9.0.1', items: ['改寫'] })
  assert.deepEqual((await stored(db)).platforms, want)
  const many = Array.from({ length: 7 }, (_, i) => `平台${i}`)
  assert.deepEqual(await write(db, { version: '9.0.1', platforms: many }), { error: 'bad_request', field: 'platforms' })
  assert.deepEqual((await stored(db)).platforms, want)
})

test('實跑：節點的發版寫入照舊是整份取代', { skip }, async () => {
  const db = await boot()
  await nodeWrite(db, { ...REL, platforms: ['官網', 'Linux'] })
  await nodeWrite(db, { version: '9.0.1', platforms: ['Play'] })
  assert.deepEqual((await stored(db)).platforms, ['Play'])
})

test('實跑：每個帳號每小時 120 次的上限，金鑰與節點共用', { skip }, async () => {
  const db = await boot()
  await db.exec(`insert into relay.site_write_log (node, tenant_id, action, target) select '${NODE}', '${TENANT}', 'item', 'x' from generate_series(1, 119)`)
  assert.equal((await write(db, REL)).ok, true)
  assert.deepEqual(await write(db, REL), { error: 'rate_limited' })
  assert.deepEqual(await nodeWrite(db, REL), { error: 'rate_limited' })
})

test('實跑：回復檔把函式定義放回套用前、拿掉金鑰表與新函式；再套一次照常', { skip }, async () => {
  const before = track(new PGlite())
  await chain(before, f => f < MIG)
  const snapshot = async db => (await db.query(`select p.oid::regprocedure::text as name, pg_get_functiondef(p.oid) as def, coalesce(p.proacl::text, '') as acl
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'relay') and p.proname like '%site%' order by 1`)).rows
  const want = await snapshot(before)
  const db = await boot()
  await db.exec(rollbackSql())
  assert.deepEqual(await snapshot(db), want)
  assert.equal((await db.query(`select to_regclass('relay.site_record_keys') r`)).rows[0].r, null)
  assert.equal((await nodeWrite(db, REL)).ok, true)
  await db.exec(read())
  assert.equal((await db.query(`select to_regclass('relay.site_record_keys') is not null r`)).rows[0].r, true)
})
