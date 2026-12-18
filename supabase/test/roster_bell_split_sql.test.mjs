import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { destructiveParts } from '../../release/migration_risk.mjs'

closeAtEnd()
const F = '20261219140000_roster_bell_split.sql'
const PREV = '20261219120000_roster_bell_merge.sql'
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

test('靜態：版本號晚於上一支、只授權 service_role、不被判成要人工的 migration、沒有註釋', () => {
  assert.equal(files.filter(f => f.startsWith('20261219140000_')).length, 1)
  assert.ok(F > PREV)
  assert.doesNotMatch(mig, /grant execute[^;]*to (anon|authenticated|public)/)
  assert.match(mig, /grant execute on function public\.asn_relay_set_presence_ready\(text, boolean\) to service_role/)
  assert.deepEqual(destructiveParts(mig), [])
  assert.doesNotMatch(mig, /--|\/\*/)
  assert.doesNotMatch(down, /--|\/\*/)
})

test('靜態：開關預設關、失效預設 180 秒（3 分鐘）、新欄位都有預設值（舊資料列和舊程式照常）', () => {
  assert.match(mig, /status_skip_ready boolean not null default false/)
  assert.match(mig, /pending_structural boolean not null default false/)
  assert.match(mig, /presence_ready_at timestamptz;/)
  assert.match(mig, /ready_seconds int not null default 180 check \(ready_seconds between 30 and 3600\)/)
  assert.match(mig, /presence_ready_at <= now\(\) - v_ready/)
})

test('靜態：回復檔把兩支函式逐字換回上一版，並拿掉新欄位與新函式', () => {
  assert.equal(fnOf(down, 'relay.roster_bell'), fnOf(prev, 'relay.roster_bell'))
  assert.equal(fnOf(down, 'public.asn_relay_roster'), fnOf(prev, 'public.asn_relay_roster'))
  assert.match(down, /drop function if exists relay\.roster_bell\(text, boolean, boolean\)/)
  assert.match(down, /drop function if exists public\.asn_relay_set_presence_ready\(text, boolean\)/)
  for (const col of ['relay.nodes drop column if exists presence_ready_at', 'relay.roster_bells drop column if exists pending_structural', 'relay.roster_bell_conf drop column if exists status_skip_ready', 'relay.roster_bell_conf drop column if exists ready_seconds']) {
    assert.ok(down.includes(`alter table ${col}`), col)
  }
})

test('靜態：Edge 會打的函式簽名沒變（舊 Edge 配新資料庫、新 Edge 配舊資料庫都不壞）', () => {
  assert.match(fnOf(mig, 'public.asn_relay_roster'), /^create or replace function public\.asn_relay_roster\(p_node text, p_agents jsonb\)/i)
  assert.doesNotMatch(mig, /asn_relay_asn_presence_set/)
  assert.doesNotMatch(mig, /asn_relay_roster_bell_flush/)
  const edge = fs.readFileSync(new URL('../functions/relay/index.ts', import.meta.url), 'utf8')
  const set = edge.slice(edge.indexOf('"asn_relay_asn_presence_set"'), edge.indexOf('"asn_relay_asn_presence_set"') + 200)
  assert.doesNotMatch(set, /ready/)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const T2 = 'aaaaaaaa-0000-0000-0000-000000000002'

async function boot({ withNew = true, on = false } = {}) {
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
  for (const f of files.filter(f => f <= (withNew ? F : PREV))) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '甲'), ('${T2}', '${U2}', '乙');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster, last_seen_at) values
      ('pc1', '家用', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true, now()),
      ('pc2', '公司', 'k2', 'bell-pc2', 'member', '${T1}', '${U1}', 'active', '電腦', 'linux', true, now()),
      ('ph1', '手機', 'k3', 'bell-ph1', 'member', '${T1}', '${U1}', 'active', '手機', 'android', false, now()),
      ('xx1', '別人', 'k4', 'bell-xx1', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows', true, now());`)
  if (on) await db.exec(`update relay.roster_bell_conf set status_skip_ready = true`)
  return db
}
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const roster = (db, node, agents) => one(db, `public.asn_relay_roster($1, $2::jsonb)`, [node, JSON.stringify(agents)])
const flush = (db, node) => one(db, `public.asn_relay_roster_bell_flush($1)`, [node])
const ready = (db, node, v) => one(db, `public.asn_relay_set_presence_ready($1, $2)`, [node, v])
const elapse = db => db.exec(`update relay.roster_bells set rung_at = rung_at - interval '31 seconds'`)
const markReady = (db, ...nodes) => db.exec(`update relay.nodes set presence_ready_at = now() where id in (${nodes.map(n => `'${n}'`).join(',')})`)
const seed = async db => {
  await roster(db, 'pc1', w('idle'))
  await db.exec(`update relay.roster_bells set rung_at = null, pending_nodes = '{}', pending_structural = false`)
}
const sorted = l => [...l].sort()
const w = (status, detail) => [{ name: '小幫手', status, engine: 'claude', ...(detail ? { detail } : {}) }]
const ALL = ['bell-pc2', 'bell-ph1']

for (const [label, opts] of [['開關關著', { on: false }], ['開關關著且別台都剛回報支援', { on: false, ready: true }]]) {
  test(`實跑（pglite）：${label}，行為與名單鈴合併那一版相同：連改三次忙閒只敲兩次、最後一次補敲`, { skip }, async () => {
    const db = await boot(opts)
    if (opts.ready) await markReady(db, 'pc2', 'ph1')
    const r1 = await roster(db, 'pc1', w('busy'))
    assert.deepEqual(sorted(r1.bell_topics), ALL)
    assert.equal(r1.bell_due_ms, undefined)
    for (const s of ['idle', 'busy']) {
      const r = await roster(db, 'pc1', w(s))
      assert.deepEqual(r.bell_topics, [])
      assert.ok(r.bell_due_ms > 0 && r.bell_due_ms <= 30000)
    }
    assert.deepEqual((await flush(db, 'pc1')).bell_topics, [])
    await elapse(db)
    assert.deepEqual(sorted((await flush(db, 'pc1')).bell_topics), ALL)
    assert.deepEqual((await flush(db, 'pc1')).bell_topics, [])
  })

  test(`實跑（pglite）：${label}，只改說明不敲鈴；改名稱、上下線照敲`, { skip }, async () => {
    const db = await boot(opts)
    if (opts.ready) await markReady(db, 'pc2', 'ph1')
    await roster(db, 'pc1', w('idle', '寫報告'))
    await elapse(db)
    const d = await roster(db, 'pc1', w('idle', '改測試'))
    assert.deepEqual(d.bell_topics, [])
    assert.equal(d.changed, true)
    const renamed = await roster(db, 'pc1', [{ name: '新名字', status: 'idle', engine: 'claude', detail: '改測試' }])
    assert.deepEqual(sorted(renamed.bell_topics), ALL)
    await elapse(db)
    assert.deepEqual(sorted((await roster(db, 'pc1', [])).bell_topics), ALL)
  })

  test(`實跑（pglite）：${label}，兩台都有變動時補敲連變動的兩台都敲；別帳號不互相節流`, { skip }, async () => {
    const db = await boot(opts)
    if (opts.ready) await markReady(db, 'pc2', 'ph1')
    await roster(db, 'pc1', w('busy'))
    await roster(db, 'pc1', w('idle'))
    await roster(db, 'pc2', w('busy'))
    await elapse(db)
    assert.deepEqual(sorted((await flush(db, 'pc2')).bell_topics), ['bell-pc1', 'bell-pc2', 'bell-ph1'])
    const b = await roster(db, 'xx1', w('busy'))
    assert.equal(b.bell_due_ms, undefined)
    assert.deepEqual(b.bell_topics, [])
  })
}

test('實跑（pglite）：開關開、別台都剛回報支援、只改忙閒，一個鈴都不敲，也不佔用 30 秒的名額', { skip }, async () => {
  const db = await boot({ on: true })
  await seed(db)
  await markReady(db, 'pc2', 'ph1')
  const r = await roster(db, 'pc1', w('busy'))
  assert.deepEqual(r.bell_topics, [])
  assert.equal(r.bell_due_ms, undefined)
  assert.equal(r.changed, true)
  assert.equal((await db.query(`select rung_at from relay.roster_bells`)).rows[0].rung_at, null)
  assert.deepEqual((await db.query(`select pending_nodes, pending_structural from relay.roster_bells`)).rows[0], { pending_nodes: [], pending_structural: false })
  assert.equal((await db.query(`select status from relay.roster where node = 'pc1'`)).rows[0].status, 'busy')
  const renamed = await roster(db, 'pc1', [{ name: '新名字', status: 'busy', engine: 'claude' }])
  assert.deepEqual(sorted(renamed.bell_topics), ALL, '緊接著的名單變動立刻敲，不被剛才的忙閒佔掉名額')
})

test('實跑（pglite）：開關開、只有一部分台支援，只敲還沒回報支援的台', { skip }, async () => {
  const db = await boot({ on: true })
  await seed(db)
  await markReady(db, 'ph1')
  assert.deepEqual((await roster(db, 'pc1', w('busy'))).bell_topics, ['bell-pc2'])
  await elapse(db)
  assert.deepEqual((await roster(db, 'pc1', w('idle'))).bell_topics, ['bell-pc2'])
})

test('實跑（pglite）：開關開，改名、上下線這類名單變動一律敲所有台，支援的也敲', { skip }, async () => {
  const db = await boot({ on: true })
  await seed(db)
  await markReady(db, 'pc2', 'ph1')
  assert.deepEqual(sorted((await roster(db, 'pc1', w('busy', 'a'))).bell_topics), [])
  const renamed = await roster(db, 'pc1', [{ name: '新名字', status: 'busy', engine: 'claude' }])
  assert.deepEqual(sorted(renamed.bell_topics), ALL)
  await elapse(db)
  const added = await roster(db, 'pc1', [...w('busy'), { name: '第二個', status: 'idle', engine: 'claude' }])
  assert.deepEqual(sorted(added.bell_topics), ALL)
  await elapse(db)
  assert.deepEqual(sorted((await roster(db, 'pc1', [])).bell_topics), ALL)
})

test('實跑（pglite）：支援旗標超過 3 分鐘就當沒支援，照敲；沒到 3 分鐘仍算支援', { skip }, async () => {
  const db = await boot({ on: true })
  await seed(db)
  await db.exec(`update relay.nodes set presence_ready_at = now() - interval '2 minutes 50 seconds' where id = 'pc2'`)
  await db.exec(`update relay.nodes set presence_ready_at = now() - interval '3 minutes 10 seconds' where id = 'ph1'`)
  assert.deepEqual((await roster(db, 'pc1', w('busy'))).bell_topics, ['bell-ph1'])
})

test('實跑（pglite）：失效秒數放在設定表，預設 180 秒，改成 60 秒就更早失效', { skip }, async () => {
  const db = await boot({ on: true })
  await seed(db)
  assert.equal((await db.query(`select ready_seconds from relay.roster_bell_conf`)).rows[0].ready_seconds, 180)
  await db.exec(`update relay.nodes set presence_ready_at = now() - interval '90 seconds' where id in ('pc2', 'ph1')`)
  assert.deepEqual((await roster(db, 'pc1', w('busy'))).bell_topics, [])
  await elapse(db)
  await db.exec(`update relay.roster_bell_conf set ready_seconds = 60`)
  assert.deepEqual(sorted((await roster(db, 'pc1', w('idle'))).bell_topics), ALL)
})

test('實跑（pglite）：舊版不回報支援旗標（欄位空）一律照敲，開關開也一樣', { skip }, async () => {
  const db = await boot({ on: true })
  assert.deepEqual(sorted((await roster(db, 'pc1', w('busy'))).bell_topics), ALL)
})

test('實跑（pglite）：待送合併後補敲：只有忙閒就照支援分流；中間混進名單變動就全敲', { skip }, async () => {
  const db = await boot({ on: true })
  await roster(db, 'pc1', [{ name: '甲', status: 'idle', engine: 'claude' }])
  await elapse(db)
  await markReady(db, 'ph1')
  await db.exec(`update relay.roster_bells set rung_at = now()`)
  const s = await roster(db, 'pc1', [{ name: '甲', status: 'busy', engine: 'claude' }])
  assert.deepEqual(s.bell_topics, [])
  assert.ok(s.bell_due_ms > 0)
  assert.equal((await db.query(`select pending_structural from relay.roster_bells`)).rows[0].pending_structural, false)
  await elapse(db)
  assert.deepEqual((await flush(db, 'pc1')).bell_topics, ['bell-pc2'], '只有忙閒的待送：支援的手機不敲')

  await db.exec(`update relay.roster_bells set rung_at = now()`)
  await roster(db, 'pc1', [{ name: '甲', status: 'idle', engine: 'claude' }])
  const n = await roster(db, 'pc1', [{ name: '乙', status: 'idle', engine: 'claude' }])
  assert.deepEqual(n.bell_topics, [])
  assert.equal((await db.query(`select pending_structural from relay.roster_bells`)).rows[0].pending_structural, true)
  await elapse(db)
  assert.deepEqual(sorted((await flush(db, 'pc1')).bell_topics), ALL, '待送裡有名單變動：全敲')
  assert.equal((await db.query(`select pending_structural from relay.roster_bells`)).rows[0].pending_structural, false)
})

test('實跑（pglite）：同一個待送節點先忙閒、後改名，旗標也會升成名單變動', { skip }, async () => {
  const db = await boot({ on: true })
  await markReady(db, 'pc2', 'ph1')
  await roster(db, 'pc1', [{ name: '甲', status: 'idle', engine: 'claude' }])
  await elapse(db)
  await db.exec(`update relay.roster_bells set rung_at = now()`)
  await roster(db, 'pc1', [{ name: '甲', status: 'busy', engine: 'claude' }])
  await roster(db, 'pc1', [{ name: '乙', status: 'busy', engine: 'claude' }])
  assert.deepEqual((await db.query(`select pending_nodes, pending_structural from relay.roster_bells`)).rows[0], { pending_nodes: ['pc1'], pending_structural: true })
})

test('實跑（pglite）：有鈴敲出去時 30 秒節流照舊：緊接著的忙閒變動不敲、記待送', { skip }, async () => {
  const db = await boot({ on: true })
  await seed(db)
  await markReady(db, 'ph1')
  assert.deepEqual((await roster(db, 'pc1', w('busy'))).bell_topics, ['bell-pc2'])
  const r = await roster(db, 'pc1', w('idle'))
  assert.deepEqual(r.bell_topics, [])
  assert.ok(r.bell_due_ms > 0 && r.bell_due_ms <= 30000)
})

test('實跑（pglite）：回報支援的函式：寫入時間、45 秒內不重寫、回報不支援就清掉、查無節點與空值被擋', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await ready(db, 'pc1', true), { ok: true })
  const at = async () => (await db.query(`select presence_ready_at at from relay.nodes where id = 'pc1'`)).rows[0].at
  const first = await at()
  assert.ok(first)
  await ready(db, 'pc1', true)
  assert.equal((await at()).getTime(), first.getTime())
  await db.exec(`update relay.nodes set presence_ready_at = now() - interval '50 seconds' where id = 'pc1'`)
  const old = await at()
  await ready(db, 'pc1', true)
  assert.ok((await at()).getTime() > old.getTime())
  await ready(db, 'pc1', false)
  assert.equal(await at(), null)
  assert.deepEqual(await ready(db, 'nope', true), { error: 'not_found' })
  assert.deepEqual(await ready(db, 'pc1', null), { error: 'bad_request' })
  await db.exec(`update relay.nodes set status = 'left' where id = 'pc2'`)
  assert.deepEqual(await ready(db, 'pc2', true), { error: 'not_found' })
})

test('實跑（pglite）：新函式只有服務金鑰能呼叫', { skip }, async () => {
  const db = await boot()
  const can = async role => (await db.query(`select has_function_privilege('${role}', 'public.asn_relay_set_presence_ready(text, boolean)', 'execute') ok`)).rows[0].ok
  assert.equal(await can('service_role'), true)
  assert.equal(await can('anon'), false)
  assert.equal(await can('authenticated'), false)
})

test('實跑（pglite）：新資料庫配舊 Edge（只打名單與補敲兩支、不報支援旗標）：開關開關都照舊', { skip }, async () => {
  for (const on of [false, true]) {
    const db = await boot({ on })
    assert.deepEqual(sorted((await roster(db, 'pc1', w('busy'))).bell_topics), ALL)
    assert.deepEqual((await flush(db, 'pc1')).bell_topics, [])
  }
})

test('實跑（pglite）：套回復檔後名單與補敲照舊運作（等同上一版）', { skip }, async () => {
  const db = await boot()
  await markReady(db, 'pc2', 'ph1')
  await db.exec(down)
  const r1 = await roster(db, 'pc1', w('busy'))
  assert.deepEqual(sorted(r1.bell_topics), ALL)
  const r2 = await roster(db, 'pc1', w('idle'))
  assert.deepEqual(r2.bell_topics, [])
  assert.ok(r2.bell_due_ms > 0)
  await elapse(db)
  assert.deepEqual(sorted((await flush(db, 'pc1')).bell_topics), ALL)
  assert.equal((await db.query(`select count(*)::int n from information_schema.columns where column_name in ('presence_ready_at', 'pending_structural', 'status_skip_ready')`)).rows[0].n, 0)
})

test('實跑（pglite）：新 Edge 配舊資料庫（還沒套這支 migration）：名單與補敲照舊，只有支援回報那支找不到', { skip }, async () => {
  const db = await boot({ withNew: false })
  assert.deepEqual(sorted((await roster(db, 'pc1', w('busy'))).bell_topics), ALL)
  await assert.rejects(() => ready(db, 'pc1', true), /asn_relay_set_presence_ready/)
})
