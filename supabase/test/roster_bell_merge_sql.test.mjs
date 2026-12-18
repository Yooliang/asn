import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261219120000_roster_bell_merge.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const prev = read('20261215020000_roster_context_counts.sql')
const fnOf = (sql, name) => {
  const a = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`)
  return sql.slice(a, sql.indexOf('$function$;', a))
}

test('靜態：版本號沒撞、只授權 service_role、回復檔把名單函式換回上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261219120000_')).length, 1)
  assert.doesNotMatch(mig, /grant execute[^;]*to (anon|authenticated|public)/)
  assert.match(mig, /grant execute on function public\.asn_relay_roster_bell_flush\(text\) to service_role/)
  assert.equal(fnOf(down, 'asn_relay_roster'), fnOf(prev, 'asn_relay_roster'))
  assert.match(down, /drop table if exists relay\.roster_bells/)
  assert.match(down, /drop function if exists public\.asn_relay_roster_bell_flush\(text\)/)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const T2 = 'aaaaaaaa-0000-0000-0000-000000000002'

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
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '甲'), ('${T2}', '${U2}', '乙');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster, last_seen_at) values
      ('pc1', '家用', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true, now()),
      ('pc2', '公司', 'k2', 'bell-pc2', 'member', '${T1}', '${U1}', 'active', '電腦', 'linux', true, now()),
      ('ph1', '手機', 'k3', 'bell-ph1', 'member', '${T1}', '${U1}', 'active', '手機', 'android', false, now()),
      ('xx1', '別人', 'k4', 'bell-xx1', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows', true, now());`)
  return db
}
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const roster = (db, node, agents) => one(db, `public.asn_relay_roster($1, $2::jsonb)`, [node, JSON.stringify(agents)])
const flush = (db, node) => one(db, `public.asn_relay_roster_bell_flush($1)`, [node])
const elapse = db => db.exec(`update relay.roster_bells set rung_at = rung_at - interval '31 seconds'`)
const sorted = l => [...l].sort()
const w = (status, detail) => [{ name: '小幫手', status, engine: 'claude', ...(detail ? { detail } : {}) }]

test('實跑（pglite）：30 秒內連改三次忙閒，別台只聽到兩次鈴，最後一次不丟、名單是最後的狀態', { skip }, async () => {
  const db = await boot()
  const rings = []
  const r1 = await roster(db, 'pc1', w('busy'))
  rings.push(r1.bell_topics)
  assert.deepEqual(sorted(r1.bell_topics), ['bell-pc2', 'bell-ph1'])
  assert.equal(r1.bell_due_ms, undefined)
  for (const s of ['idle', 'busy']) {
    const r = await roster(db, 'pc1', w(s))
    assert.deepEqual(r.bell_topics, [])
    assert.ok(r.bell_due_ms > 0 && r.bell_due_ms <= 30000, `要告訴呼叫端多久後補敲：${r.bell_due_ms}`)
  }
  const early = await flush(db, 'pc1')
  assert.deepEqual(early.bell_topics, [], '還沒到點不補敲')
  assert.ok(early.bell_due_ms > 0)
  await elapse(db)
  const late = await flush(db, 'pc1')
  rings.push(late.bell_topics)
  assert.deepEqual(sorted(late.bell_topics), ['bell-pc2', 'bell-ph1'], '到點補敲一次')
  assert.deepEqual((await flush(db, 'pc1')).bell_topics, [], '補過就不再敲')
  assert.equal(rings.filter(t => t.length > 0).length, 2)
  assert.equal((await db.query(`select status from relay.roster where node = 'pc1'`)).rows[0].status, 'busy')
})

test('實跑（pglite）：只改說明不敲鈴也不留待送；改名稱、上下線照敲', { skip }, async () => {
  const db = await boot()
  await roster(db, 'pc1', w('idle', '寫報告'))
  await elapse(db)
  const d = await roster(db, 'pc1', w('idle', '改測試'))
  assert.deepEqual(d.bell_topics, [])
  assert.equal(d.bell_due_ms, undefined)
  assert.equal(d.changed, true, '回應的 changed 照舊算說明')
  assert.deepEqual((await db.query(`select pending_nodes from relay.roster_bells`)).rows[0].pending_nodes, [])
  const renamed = await roster(db, 'pc1', [{ name: '新名字', status: 'idle', engine: 'claude', detail: '改測試' }])
  assert.deepEqual(sorted(renamed.bell_topics), ['bell-pc2', 'bell-ph1'])
  await elapse(db)
  const gone = await roster(db, 'pc1', [])
  assert.deepEqual(sorted(gone.bell_topics), ['bell-pc2', 'bell-ph1'], '視窗關掉（下線）也要敲')
})

test('實跑（pglite）：同帳號兩台都有變動時，補敲那次連變動的兩台都敲；只有一台變動時不敲它自己', { skip }, async () => {
  const db = await boot()
  await roster(db, 'pc1', w('busy'))
  await roster(db, 'pc1', w('idle'))
  await roster(db, 'pc2', w('busy'))
  await elapse(db)
  assert.deepEqual(sorted((await flush(db, 'pc2')).bell_topics), ['bell-pc1', 'bell-pc2', 'bell-ph1'])
  await elapse(db)
  await roster(db, 'pc1', w('busy'))
  await roster(db, 'pc1', w('idle'))
  await elapse(db)
  assert.deepEqual(sorted((await flush(db, 'pc1')).bell_topics), ['bell-pc2', 'bell-ph1'])
})

test('實跑（pglite）：待送的鈴到點後，同帳號任何一台回報名單（沒變動）都會順手補敲', { skip }, async () => {
  const db = await boot()
  await roster(db, 'pc2', w('idle'))
  await roster(db, 'pc1', w('busy'))
  await roster(db, 'pc1', w('idle'))
  await elapse(db)
  const r = await roster(db, 'pc2', w('idle'))
  assert.equal(r.changed, false)
  assert.deepEqual(sorted(r.bell_topics), ['bell-pc2', 'bell-ph1'])
})

test('實跑（pglite）：別的帳號不互相節流、也不會被敲', { skip }, async () => {
  const db = await boot()
  const a = await roster(db, 'pc1', w('busy'))
  const b = await roster(db, 'xx1', w('busy'))
  assert.ok(!a.bell_topics.includes('bell-xx1'))
  assert.equal(b.bell_due_ms, undefined, '別人剛敲過不影響這個帳號')
  assert.deepEqual(b.bell_topics, [], '這個帳號沒有別台，沒人要敲')
})

test('實跑（pglite）：秒數放在設定表，改成 0 秒就每次都敲', { skip }, async () => {
  const db = await boot()
  assert.equal((await db.query(`select gap_seconds from relay.roster_bell_conf`)).rows[0].gap_seconds, 30)
  await db.exec(`update relay.roster_bell_conf set gap_seconds = 0`)
  for (const s of ['busy', 'idle', 'busy']) assert.equal((await roster(db, 'pc1', w(s))).bell_topics.length, 2)
})

test('實跑（pglite）：補敲只准還在用、能回報名單的設備呼叫', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await flush(db, 'ph1'), { error: 'forbidden' })
  assert.deepEqual(await flush(db, 'nope'), { error: 'forbidden' })
})

test('實跑（pglite）：套回復檔後名單照舊能存、照舊 2 秒限流', { skip }, async () => {
  const db = await boot()
  await db.exec(down)
  const r1 = await roster(db, 'pc1', w('busy'))
  assert.deepEqual(sorted(r1.bell_topics), ['bell-pc2', 'bell-ph1'])
  assert.equal(r1.bell_due_ms, undefined)
  assert.deepEqual((await roster(db, 'pc1', w('idle'))).bell_topics, [])
  assert.equal((await db.query(`select count(*)::int n from pg_tables where tablename = 'roster_bells'`)).rows[0].n, 0)
})
