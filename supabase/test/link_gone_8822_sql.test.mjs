import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AccountLink } from '../../cloudflare/relay-proxy/worker.js'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { accept, fakeState, inner, SECRET } from './_link_object.mjs'
import { withEnv } from './_relay_entry.mjs'
import { PC, world } from './_retry_world.mjs'

closeAtEnd()
const F = '20261230062000_link_gone.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const down = fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, DIR), 'utf8')
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const [U1, U2] = ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222']
const [T1, T2] = ['aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002']

async function boot() {
  const db = track(await PGlite.after([`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`, ...files.map(f => read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))]))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '甲'), ('${T2}', '${U2}', '乙');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster, last_seen_at) values
      ('pc1', '家用', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true, now()),
      ('pc2', '公司', 'k2', 'bell-pc2', 'member', '${T1}', '${U1}', 'active', '電腦', 'linux', true, now()),
      ('other', '別人', 'k3', 'bell-o', 'member', '${T2}', '${U2}', 'active', '電腦', 'linux', true, now());`)
  return db
}
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const report = async (db, node) => {
  await one(db, `public.asn_relay_asn_presence_set($1, 'ASN', '0.4.26', 'online', null, true, null, null)`, [node])
  await one(db, `public.asn_relay_presence_live($1, 'ASN', 600)`, [node])
}
const ago = (db, node, minutes) => db.exec(`update relay.asn_presence set updated_at = updated_at - interval '${minutes} minutes', live_until = live_until - interval '${minutes} minutes' where node = '${node}'`)
const online = (db, node) => one(db, 'relay.node_online($1)', [node])
const gone = (db, tenant, nodes) => one(db, 'public.asn_relay_link_gone($1, $2::jsonb)', [tenant, JSON.stringify(nodes)])
const at = (minutes = 0) => Date.now() + 5000 - minutes * 60_000

test('#8822 靜態：只授權 service_role、不被判成要人工的 migration、沒有註釋', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 15))).length, 1)
  assert.doesNotMatch(read(F), /grant execute[^;]*to (anon|authenticated|public)/)
  assert.match(read(F), /revoke all on function public\.asn_relay_link_gone\(text, jsonb\) from public, anon, authenticated;/)
  assert.deepEqual(destructiveParts(read(F)), [])
  assert.doesNotMatch(read(F) + down, /--|\/\*/)
})

test('#8822 實跑（pglite）：說好十分鐘才回報一次的電腦，斷線後第六分鐘就離線；沒斷的那台照舊在線', { skip }, async () => {
  const db = await boot()
  for (const node of ['pc1', 'pc2']) await report(db, node)
  assert.equal(await gone(db, T1, [{ node: 'pc1', at_ms: at() }]), 1)
  assert.deepEqual([await online(db, 'pc1'), await online(db, 'pc2')], [true, true])
  for (const node of ['pc1', 'pc2']) await ago(db, node, 4)
  assert.deepEqual([await online(db, 'pc1'), await online(db, 'pc2')], [true, true])
  for (const node of ['pc1', 'pc2']) await ago(db, node, 2)
  assert.deepEqual([await online(db, 'pc1'), await online(db, 'pc2')], [false, true])
})

test('#8822 實跑（pglite）：最後一次回報已經超過五分鐘的，收到斷線馬上離線，名單也一起', { skip }, async () => {
  const db = await boot()
  await report(db, 'pc1')
  await ago(db, 'pc1', 8)
  const roster = () => one(db, `relay.roster_live('pc1', now() - interval '8 minutes')`)
  assert.deepEqual([await online(db, 'pc1'), await roster()], [true, true])
  await gone(db, T1, [{ node: 'pc1', at_ms: at() }])
  assert.deepEqual([await online(db, 'pc1'), await roster()], [false, false])
})

test('#8822 實跑（pglite）：斷線之後它又回報過的不動；別的帳號、不認得的編號也不動', { skip }, async () => {
  const db = await boot()
  for (const node of ['pc1', 'other']) await report(db, node)
  const lost = [{ node: 'pc1', at_ms: at(1) }, { node: 'other', at_ms: at() }, { node: 'nobody', at_ms: at() }]
  assert.equal(await gone(db, T1, lost), 0)
  for (const node of ['pc1', 'other']) {
    await ago(db, node, 9)
    assert.equal(await online(db, node), true, node)
  }
})

test('#8822 實跑（pglite）：一般登入的人叫不動；回復檔套回去函式就沒了，在線回報照常', { skip }, async () => {
  const db = await boot()
  await db.exec('grant execute on function public.asn_relay_link_gone(text, jsonb) to public, anon, authenticated')
  await db.exec(read(F))
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal(await one(db, `has_function_privilege('${role}', 'public.asn_relay_link_gone(text, jsonb)', 'execute')`), role === 'service_role', role)
  }
  await db.exec(down)
  await assert.rejects(gone(db, T1, []), /asn_relay_link_gone/)
  await report(db, 'pc1')
  assert.equal(await online(db, 'pc1'), true)
})

test('#8822 實跑（pglite）：時間邊界：斷線那一刻剛好回報過的也收回，晚一毫秒以上回報的不動；沒有有效期的舊版那筆不算', { skip }, async () => {
  const db = await boot()
  for (const [late, want] of [[0, 1], [1, 0], [1000, 0], [-1, 1]]) {
    await report(db, 'pc1')
    await db.exec(`update relay.asn_presence set updated_at = date_trunc('milliseconds', updated_at) where node = 'pc1'`)
    const reported = Number(await one(db, `(select extract(epoch from updated_at) * 1000 from relay.asn_presence where node = 'pc1')`))
    assert.equal(await gone(db, T1, [{ node: 'pc1', at_ms: Math.round(reported) - late }]), want, `回報比斷線晚 ${late} 毫秒`)
  }
  await one(db, `public.asn_relay_asn_presence_set('pc2', 'ASN', '0.4.20', 'online', null, true, null, null)`)
  await db.exec(`update relay.asn_presence set live_until = null where node = 'pc2'`)
  assert.equal(await gone(db, T1, [{ node: 'pc2', at_ms: at() }]), 0)
})

test('#8822 實跑（pglite）：收回後照最後一次回報算五分鐘：差五秒還在線，過一秒就離線', { skip }, async () => {
  for (const [seconds, want] of [[295, true], [301, false]]) {
    const db = await boot()
    await report(db, 'pc1')
    assert.equal(await gone(db, T1, [{ node: 'pc1', at_ms: at() }]), 1)
    await ago(db, 'pc1', seconds / 60)
    assert.equal(await online(db, 'pc1'), want, `${seconds} 秒`)
  }
})

test('#8822 整條走一遍：真的常駐層斷線、真的後台入口、真的資料庫，八分鐘前回報過的電腦從在線變離線；機密不一樣就不動', { skip }, async t => {
  const secret = 'link-internal-test-'.padEnd(40, 'i')
  withEnv(t, { ASN_LINK_INTERNAL_SECRET: secret })
  const w = await world()
  const real = globalThis.fetch
  t.after(() => { globalThis.fetch = real })
  const drop = async key => {
    const state = fakeState()
    const link = new AccountLink(state, { ASN_LINK_ENABLED: '1', ASN_LINK_TOKEN_SECRET: SECRET, ASN_LINK_INTERNAL_SECRET: key })
    const { server } = await accept(link, inner({ 'x-asn-link-node': PC }))
    state.sockets.length = 0
    await link.webSocketClose(server, 1006)
    const lost = state.saved.get('gone')
    lost.set(PC, { ...lost.get(PC), due: Date.now() })
    const statuses = []
    globalThis.fetch = async (url, init) => {
      const res = await w.handle(new Request(url, init))
      statuses.push(res.status)
      return res
    }
    try { await link.alarm() } finally { globalThis.fetch = real }
    return statuses
  }
  const seen = async () => {
    await report(w.db, PC)
    await ago(w.db, PC, 8)
    await w.db.exec(`update relay.roster set seen_at = now() - interval '8 minutes' where node = '${PC}'`)
    return online(w.db, PC)
  }
  assert.equal(await seen(), true)
  assert.deepEqual(await drop('z'.repeat(40)), [401])
  assert.equal(await online(w.db, PC), true)
  assert.deepEqual(await drop(secret), [200])
  assert.equal(await online(w.db, PC), false)
})
