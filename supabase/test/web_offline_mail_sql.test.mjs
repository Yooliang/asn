import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const DIR = new URL('../migrations/', import.meta.url)
const MIG = '20261224497000_web_offline_mail.sql'
const LAST = '20261123120000_online_window.sql'
const norm = s => s.replace(/\r\n/g, '\n').replace(/create extension if not exists \w+[^;]*;/g, '')
const read = f => norm(fs.readFileSync(new URL(f, DIR), 'utf8'))
const down = norm(fs.readFileSync(new URL(`../rollback/${MIG.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const laneOf = sql => sql.match(/create or replace function relay\.web_lane_targets\([\s\S]*?\n\$function\$;/i)[0]

test('回復檔是上一版的定義；這支不動授權', () => {
  assert.equal(laneOf(down), laneOf(read(LAST)))
  for (const s of [read(MIG), down]) assert.doesNotMatch(s, /\b(grant|revoke|drop)\b/i)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const SETUP = `create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'

async function world(extra = '') {
  const db = track(new PGlite())
  await db.exec(SETUP)
  for (const f of files) await db.exec(read(f))
  await db.exec(extra)
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');`)
  const q = async (t, a) => (await db.query(t, a)).rows
  const node = (id, o = {}) => db.query(
    `insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, platform, tenant_id, owner_user, status, machine, created_via)
     values ($1, $1, $2, $3, $4, 'member', $5, $6, $7, 'active', 'm', $8)`,
    [id, (o.kind === 'web' ? 'web:' : 'k-') + id, 'bell-' + id, o.kind ?? 'other', o.platform ?? null, T1, o.owner === null ? null : U1, o.kind === 'web' ? 'web-login' : null])
  const seen = async (id, ago, window = '網頁') => {
    await q(`select public.asn_relay_asn_presence_set($1, $2, '0.4.15', 'online', null)`, [id, window])
    await db.query(`update relay.asn_presence set updated_at = now() - $2::interval where node = $1`, [id, ago])
  }
  const alias = (await q(`select public.asn_person_alias($1) a`, [U1]))[0].a
  const send = async (body = '內文') => (await q(`select public.asn_relay_send_core('AI', '小幫手', $1, null, $2, null) r`, [alias, body]))[0].r
  const to = async () => (await q(`select to_node from relay.messages order by to_node`)).map(x => x.to_node)
  await node('AI', { owner: null })
  await node('PC', { platform: 'windows' })
  return { db, q, node, seen, send, to }
}

test('網頁關著：夥伴的回信也留一份，打開就收得到；不敲沒開著的網頁', { skip }, async () => {
  const w = await world()
  await w.seen('PC', '1 minute', '電腦')
  await w.node('WEB', { kind: 'web', platform: 'web' })
  await w.seen('WEB', '2 days')
  const r = await w.send('關著時寄的')
  assert.deepEqual(await w.to(), ['PC', 'WEB'])
  assert.deepEqual(r.bell_topics, ['bell-PC'])
  assert.equal(Number((await w.q('select count(distinct fanout_id) n from relay.messages'))[0].n), 1)
  const box = (await w.q(`select public.asn_relay_inbox('WEB') r`))[0].r
  assert.match(JSON.stringify(box), /關著時寄的/)
})

test('電腦也沒開：原本那一份照舊，網頁多一份', { skip }, async () => {
  const w = await world()
  await w.seen('PC', '1 day', '電腦')
  await w.node('WEB', { kind: 'web', platform: 'web' })
  await w.seen('WEB', '1 hour')
  const r = await w.send()
  assert.deepEqual(await w.to(), ['PC', 'WEB'])
  assert.deepEqual(r.bell_topics, ['bell-PC'])
})

test('網頁開著：照舊收得到也敲得到', { skip }, async () => {
  const w = await world()
  await w.seen('PC', '1 minute', '電腦')
  await w.node('WEB', { kind: 'web', platform: 'web' })
  await w.seen('WEB', '1 minute')
  assert.deepEqual((await w.send()).bell_topics, ['bell-PC', 'bell-WEB'])
})

test('超過 30 天沒開、已登出、從沒開過、積滿 100 封沒收的網頁不留', { skip }, async () => {
  const w = await world()
  await w.seen('PC', '1 minute', '電腦')
  for (const [id, o, ago] of [['OLD', {}, '31 days'], ['OUT', { status: 'revoked' }, '1 hour'], ['NEVER', {}, null], ['FULL', {}, '1 day']]) {
    await w.node(id, { kind: 'web', platform: 'web' })
    if (ago) await w.seen(id, ago)
    if (o.status) await w.db.query(`update relay.nodes set status = $2 where id = $1`, [id, o.status])
  }
  await w.db.exec(`insert into relay.messages(from_node, to_node, to_agent, body, tenant_id) select 'AI', 'FULL', 'web', '舊', '${T1}' from generate_series(1, 100)`)
  await w.db.exec(`update relay.messages set created_at = now() - interval '1 hour'`)
  await w.send('新的')
  assert.deepEqual((await w.q(`select to_node from relay.messages where body = '新的'`)).map(x => x.to_node), ['PC'])
})

test('最多 10 個瀏覽器，開著的先留、再來是最近開過的', { skip }, async () => {
  const w = await world()
  await w.seen('PC', '1 minute', '電腦')
  for (let i = 1; i <= 12; i++) { const id = `W${String(i).padStart(2, '0')}`; await w.node(id, { kind: 'web', platform: 'web' }); await w.seen(id, i === 12 ? '1 minute' : `${i} hours`) }
  await w.send()
  assert.deepEqual((await w.to()).filter(x => x !== 'PC'), ['W01', 'W02', 'W03', 'W04', 'W05', 'W06', 'W07', 'W08', 'W09', 'W12'])
})

test('退回：關著的網頁又收不到', { skip }, async () => {
  const w = await world(down)
  await w.seen('PC', '1 minute', '電腦')
  await w.node('WEB', { kind: 'web', platform: 'web' })
  await w.seen('WEB', '1 hour')
  await w.send()
  assert.deepEqual(await w.to(), ['PC'])
})

closeAtEnd()
