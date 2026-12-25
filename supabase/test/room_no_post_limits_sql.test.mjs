import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const DIR = new URL('../migrations/', import.meta.url)
const MIG = '20261213010000_room_no_post_limits.sql'
const PREV = '20261102180000_wake_limit_notice.sql'
const DOWN = new URL(`../rollback/${MIG.replace('.sql', '_down.sql')}`, import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r\n/g, '\n').replace(/create extension if not exists \w+[^;]*;/g, '')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const fnOf = sql => { const i = sql.indexOf('CREATE OR REPLACE FUNCTION public.asn_relay_room_post('); return sql.slice(i, sql.indexOf('$function$;', i) + 11) }
const noComments = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')

test('靜態：交易內、不刪東西、簽章與回傳欄位不變；沒有每小時則數與叫醒輪數的檢查，別的帳號叫醒額度照舊', () => {
  const sql = read(MIG)
  assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
  assert.doesNotMatch(sql, /drop table|drop column|delete from|truncate|drop function|grant /i)
  const now = fnOf(sql), prev = fnOf(read(PREV))
  assert.equal(now.split('\n')[0], prev.split('\n')[0])
  assert.doesNotMatch(now, /rate_limited|v_recent|interval '1 hour'|room_ai_chain_blocked|group_system_msg/)
  assert.match(now, /v_sup := relay\.room_wake_filter\(p_room, v_st, v_rt, v_mentions\);/)
  for (const k of ["'seq'", "'from'", "'bell_topics'", "'suppressed'", "'wake_limited', false"]) assert.ok(now.includes(k), k)
  assert.ok(MIG > files.filter(f => f !== MIG && f < '20261214').at(-1), '比既有的都新')
})

test('靜態：回復檔換回上一版的定義', () => {
  const down = fs.readFileSync(DOWN, 'utf8').replace(/\r\n/g, '\n')
  assert.match(down, /^begin;$/m); assert.match(down, /^commit;$/m)
  assert.equal(noComments(fnOf(down)), noComments(fnOf(read(PREV))))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const P1 = 'phn7a1', W1 = 'wrk9b2'
const A = `${W1}~財務`, B = `${W1}~w1`

const BASE = [
  'create role service_role; create role anon; create role authenticated; create schema auth;',
  'create table auth.users(id uuid primary key, email text, created_at timestamptz default now());',
  'create schema storage;',
  'create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);',
  'create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;',
  'alter default privileges in schema public grant execute on functions to anon, authenticated;',
  'create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);',
  "create function cron.schedule(n text, s text, c text) returns bigint language sql as 'insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint';",
  "create function cron.unschedule(n text) returns boolean language sql as 'delete from cron.job where jobname=n returning true';",
].join('\n')

async function boot({ upTo = null, extra = null } = {}) {
  const db = track(new PGlite())
  await db.exec(BASE)
  for (const f of files.filter(f => !upTo || f < upTo)) await db.exec(read(f))
  if (extra) await db.exec(extra)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '擁有者的手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機');
    insert into relay.roster(node, name, engine) values ('${W1}', '財務', 'claude'), ('${W1}', 'w1', 'claude');`)
  return db
}
async function rpc(db, fn, args = {}) {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}
const post = (db, { node, agent = null, room, body, mentions = [], signed = null }) =>
  rpc(db, 'asn_relay_room_post', { p_node: node, p_agent: agent, p_room: room, p_body: body, p_mentions: mentions, p_owner: false, p_signed_user: signed })
const aiPost = (db, room, from, body, mentions) => post(db, { node: W1, agent: from.split('~')[1], room, body, mentions })
const human = (db, room, body, mentions = []) => post(db, { node: P1, room, signed: U1, body, mentions })
async function room(db) {
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '接力', p_ai: [A, B] })
  assert.ok(g.id, JSON.stringify(g))
  return g.id
}

async function thirtyPosts(db) {
  const r = await room(db)
  const out = []
  for (let i = 0; i < 30; i++) out.push(await human(db, r, '人' + i))
  for (let i = 0; i < 30; i++) out.push(await aiPost(db, r, A, 'AI' + i))
  return out
}
async function relay(db) {
  await rpc(db, 'asn_account_settings', { p_user: U1, p_ai_wake_limit: 1 })
  const r = await room(db)
  await human(db, r, '大家接力', [A])
  const res = []
  for (let i = 1; i <= 8; i++) res.push(await aiPost(db, r, i % 2 ? A : B, '第' + i + '輪', [i % 2 ? B : A]))
  const notices = (await db.query(`select count(*)::int n from relay.room_messages where room_id = $1 and from_kind = 'system'`, [r])).rows[0].n
  return { res, notices, room: r }
}

test('實跑：同一人一小時內講 30 則都貼得出去，真人與 AI 都一樣', { skip }, async () => {
  const out = await thirtyPosts(await boot())
  assert.equal(out.filter(x => x.error).length, 0, JSON.stringify(out.find(x => x.error)))
  assert.ok(out.every(x => Number.isInteger(x.seq)))
})

test('實跑：AI 互相點名到第 8 輪都叫醒，舊的上限設定（設成 1）不再有作用，也不寫達上限的系統訊息', { skip }, async () => {
  const db = await boot()
  const { res, notices, room: r } = await relay(db)
  for (const [i, x] of res.entries()) { assert.deepEqual(x.suppressed, [], `第 ${i + 1} 輪`); assert.equal(x.wake_limited, false) }
  assert.equal(notices, 0)
  const rd = await rpc(db, 'asn_relay_group_read', { p_node: W1, p_agent: '財務', p_room: r, p_since: null, p_limit: 200, p_owner: false, p_tail: true, p_mark: false, p_signed_user: null })
  const rounds = rd.messages.filter(m => /^第\d輪$/.test(m.body))
  assert.equal(rounds.length, 8)
  assert.ok(rounds.every(m => m.wake_ok !== false), JSON.stringify(rounds.map(m => m.wake_ok)))
})

test('還原驗證：少了這份 migration（或套回復檔）就回到每小時 20 則、叫醒輪數上限', { skip }, async () => {
  const cardDown = fs.readFileSync(new URL('../rollback/20261222600000_card_wake_limit_down.sql', import.meta.url), 'utf8')
  for (const opts of [{ upTo: MIG }, { extra: cardDown + '\n' + fs.readFileSync(DOWN, 'utf8') }]) {
    const out = await thirtyPosts(await boot(opts))
    assert.equal(out[20].error, 'rate_limited', JSON.stringify(opts))
    const { res, notices } = await relay(await boot(opts))
    assert.equal(res[1].wake_limited, true)
    assert.equal(notices, 1)
  }
})

closeAtEnd()
