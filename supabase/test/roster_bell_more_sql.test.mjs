import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { destructiveParts } from '../../release/migration_risk.mjs'

closeAtEnd()
const F = '20261229821000_roster_bell_more.sql'
const PREV = '20261227500700_pair_hooks.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const prev = read(PREV)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const fnOf = (sql, head) => {
  const a = sql.toLowerCase().indexOf(`create or replace function ${head}(`)
  return sql.slice(a, sql.indexOf('$function$;', a))
}

test('靜態：版本號是最新一支、只授權 service_role、不被判成要人工的 migration、沒有註釋', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 15))).length, 1)
  assert.doesNotMatch(mig, /grant execute[^;]*to (anon|authenticated|public)/)
  assert.match(mig, /grant execute on function public\.asn_relay_roster_ring\(text, boolean\) to service_role/)
  assert.deepEqual(destructiveParts(mig), [])
  assert.doesNotMatch(mig, /--|\/\*/)
  assert.doesNotMatch(down, /--|\/\*/)
})

test('靜態：回復檔把在線回報函式逐字換回上一版，並拿掉新函式', () => {
  assert.equal(files.filter(f => f < F && /create or replace function public\.asn_relay_asn_presence_set\(/i.test(read(f))).at(-1), PREV)
  assert.equal(fnOf(down, 'public.asn_relay_asn_presence_set'), fnOf(prev, 'public.asn_relay_asn_presence_set'))
  assert.match(down, /drop function if exists public\.asn_relay_roster_ring\(text, boolean\)/)
})

test('靜態：Edge 會打的在線回報函式簽名沒變（舊 Edge 配新資料庫照常）', () => {
  const sig = s => fnOf(s, 'public.asn_relay_asn_presence_set').split('\n')[0]
  assert.equal(sig(mig), sig(prev))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const T2 = 'aaaaaaaa-0000-0000-0000-000000000002'

async function boot({ upTo = F, on = false } = {}) {
  const db = track(await PGlite.after([`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`, ...files.filter(f => f <= upTo).map(f => read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))]))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '甲'), ('${T2}', '${U2}', '乙');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster, last_seen_at) values
      ('pc1', '家用', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true, now()),
      ('pc2', '公司', 'k2', 'bell-pc2', 'member', '${T1}', '${U1}', 'active', '電腦', 'linux', true, now()),
      ('ph1', '手機', 'k3', 'bell-ph1', 'member', '${T1}', '${U1}', 'active', '手機', 'android', false, now()),
      ('xx1', '別人', 'k4', 'bell-xx1', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows', true, now()),
      ('gone', '走了', 'k5', 'bell-gone', 'member', '${T1}', '${U1}', 'left', '電腦', 'windows', true, now());`)
  if (on) await db.exec(`update relay.roster_bell_conf set status_skip_ready = true`)
  return db
}
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const presence = (db, node, { status = 'online', psm = null, version = '0.4.26', fg = true, win = 'ASN', kind = null, update = null } = {}) =>
  one(db, `public.asn_relay_asn_presence_set($1, $2, $3, $4, $5, $6, $7, $8)`, [node, win, version, status, psm, fg, kind, update])
const ring = (db, node, structural) => one(db, `public.asn_relay_roster_ring($1${structural === undefined ? '' : ', $2'})`, structural === undefined ? [node] : [node, structural])
const flush = (db, node) => one(db, `public.asn_relay_roster_bell_flush($1)`, [node])
const elapse = db => db.exec(`update relay.roster_bells set rung_at = rung_at - interval '31 seconds'`)
const markReady = (db, ...nodes) => db.exec(`update relay.nodes set presence_ready_at = now() where id in (${nodes.map(n => `'${n}'`).join(',')})`)
const sorted = l => [...l].sort()
const ALL = ['bell-pc2', 'bell-ph1']

test('實跑（pglite）：ASN 剛上線敲一次同帳號別台；同樣內容再回報不敲、也不排補敲；別帳號收不到', { skip }, async () => {
  const db = await boot()
  const r1 = await presence(db, 'pc1')
  assert.equal(r1.ok, true)
  assert.deepEqual(sorted(r1.bell_topics), ALL)
  await elapse(db)
  for (let i = 0; i < 3; i++) {
    const r = await presence(db, 'pc1')
    assert.deepEqual(r.bell_topics, [])
    assert.equal(r.bell_due_ms, undefined)
  }
  assert.deepEqual((await flush(db, 'pc1')).bell_topics, [])
  const other = await presence(db, 'xx1')
  assert.deepEqual(other.bell_topics, [], '別帳號只有自己一台，敲不到這個帳號')
})

test('實跑（pglite）：只換前景不算變動；說明、狀態、版本變了才敲', { skip }, async () => {
  const db = await boot()
  await presence(db, 'pc1')
  await elapse(db)
  assert.deepEqual((await presence(db, 'pc1', { fg: false })).bell_topics, [])
  assert.deepEqual(sorted((await presence(db, 'pc1', { fg: false, psm: '開會中' })).bell_topics), ALL)
  await elapse(db)
  assert.deepEqual(sorted((await presence(db, 'pc1', { fg: false, psm: '開會中', status: 'busy' })).bell_topics), ALL)
  await elapse(db)
  assert.deepEqual(sorted((await presence(db, 'pc1', { fg: false, psm: '開會中', status: 'busy', version: '0.4.27' })).bell_topics), ALL)
  await elapse(db)
  assert.deepEqual(sorted((await presence(db, 'pc1', { fg: false, psm: '開會中', status: 'busy', version: '0.4.27', update: 'available' })).bell_topics), ALL, '有新版可裝')
  await elapse(db)
  assert.deepEqual(sorted((await presence(db, 'pc1', { fg: false, psm: '開會中', status: 'busy', version: '0.4.27', update: 'available', kind: 'headless' })).bell_topics), ALL, '種類變了')
  await elapse(db)
  assert.deepEqual((await presence(db, 'pc1', { fg: false, psm: '開會中', status: 'busy', version: '0.4.27', update: 'available', kind: 'headless' })).bell_topics, [])
})

test('實跑（pglite）：等補敲的 30 秒內，沒變動的回報不再帶待送秒數（不多排背景補敲）；有變動的才帶', { skip }, async () => {
  const db = await boot()
  await presence(db, 'pc1')
  const changed = await presence(db, 'pc1', { psm: '甲' })
  assert.ok(changed.bell_due_ms > 0)
  const same = await presence(db, 'pc1', { psm: '甲' })
  assert.deepEqual(same.bell_topics, [])
  assert.equal(same.bell_due_ms, undefined)
  await elapse(db)
  assert.deepEqual(sorted((await flush(db, 'pc1')).bell_topics), ALL)
})

test('實跑（pglite）：同一分鐘改三次說明，別台最多被敲兩次（第一次馬上、其餘合成一次補敲）', { skip }, async () => {
  const db = await boot()
  await presence(db, 'pc1')
  await elapse(db)
  let rung = 0
  for (const psm of ['甲', '乙', '丙']) {
    const r = await presence(db, 'pc1', { psm })
    if (r.bell_topics.length) rung++
    else assert.ok(r.bell_due_ms > 0 && r.bell_due_ms <= 30000)
  }
  await elapse(db)
  if ((await flush(db, 'pc1')).bell_topics.length) rung++
  assert.deepEqual((await flush(db, 'pc1')).bell_topics, [])
  assert.equal(rung, 2)
})

test('實跑（pglite）：正常關閉敲一次；已經離線再報離線不敲；離線太久重新上線算上線', { skip }, async () => {
  const db = await boot()
  await presence(db, 'pc1')
  await elapse(db)
  assert.deepEqual(sorted((await presence(db, 'pc1', { status: 'offline' })).bell_topics), ALL)
  await elapse(db)
  assert.deepEqual((await presence(db, 'pc1', { status: 'offline' })).bell_topics, [])
  assert.deepEqual(sorted((await presence(db, 'pc1')).bell_topics), ALL)
  await elapse(db)
  await db.exec(`update relay.asn_presence set updated_at = now() - relay.online_window() - interval '1 second' where node = 'pc1'`)
  assert.deepEqual(sorted((await presence(db, 'pc1')).bell_topics), ALL)
})

test('實跑（pglite）：回報被擋下（格式不對、台已離開）不敲、不留待敲', { skip }, async () => {
  const db = await boot()
  assert.equal((await presence(db, 'pc1', { version: '不是版本' })).error, 'bad_request')
  assert.equal((await presence(db, 'gone')).error, 'not_found')
  assert.equal((await db.query(`select count(*)::int n from relay.roster_bells where cardinality(pending_nodes) > 0`)).rows[0].n, 0)
})

test('實跑（pglite）：名單鈴分流開著、別台都支援時，說明與狀態變了照敲所有台（分流頻道只帶夥伴忙閒，不帶 ASN 自己的狀態）；上下線也敲', { skip }, async () => {
  const db = await boot({ on: true })
  await presence(db, 'pc1')
  await elapse(db)
  await markReady(db, 'pc2', 'ph1')
  assert.deepEqual(sorted((await presence(db, 'pc1', { psm: '午休' })).bell_topics), ALL)
  await elapse(db)
  assert.deepEqual(sorted((await presence(db, 'pc1', { psm: '午休', status: 'away' })).bell_topics), ALL)
  await elapse(db)
  await presence(db, 'pc1', { status: 'offline' })
  await elapse(db)
  assert.deepEqual(sorted((await presence(db, 'pc1')).bell_topics), ALL)
})

test('實跑（pglite）：名單鈴出錯（這裡用找不到函式代替）在線回報照樣寫進去、鏡像也在、回 ok', { skip }, async () => {
  const db = await boot()
  await db.exec(`alter function relay.roster_bell(text, boolean, boolean) rename to roster_bell_off`)
  const r = await presence(db, 'pc1', { psm: '還是寫進去' })
  assert.equal(r.ok, true)
  assert.deepEqual(r.bell_topics, [])
  assert.equal((await db.query(`select psm from relay.asn_presence where node = 'pc1'`)).rows[0].psm, '還是寫進去')
  assert.equal((await db.query(`select payload->>'psm' p from relay.reports where node = 'pc1' and kind = 'presence'`)).rows[0].p, '還是寫進去')
})

test('實跑（pglite）：換頭像、改名用的名單鈴：敲同帳號別台、不敲自己、不敲別帳號；離開的台回 not_found', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(sorted((await ring(db, 'pc1')).bell_topics), ALL)
  const again = await ring(db, 'pc1')
  assert.deepEqual(again.bell_topics, [])
  assert.ok(again.bell_due_ms > 0 && again.bell_due_ms <= 30000, '30 秒內再換只排補敲')
  assert.deepEqual((await ring(db, 'xx1', true)).bell_topics, [])
  assert.equal((await ring(db, 'gone')).error, 'not_found')
  assert.equal((await ring(db, null)).error, 'not_found')
})

test('實跑（pglite）：上一版資料庫沒有名單鈴函式（新 Edge 配舊資料庫時 Edge 只記 log）', { skip }, async () => {
  const db = await boot({ upTo: PREV })
  await assert.rejects(ring(db, 'pc1'), /asn_relay_roster_ring/)
  const r = await presence(db, 'pc1')
  assert.equal(r.ok, true)
  assert.equal(r.bell_topics, undefined)
})
