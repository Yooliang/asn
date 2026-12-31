import { track, closeAtEnd, fastPGlite, useThenClose } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const DIR = new URL('../migrations/', import.meta.url)
const MIG = '20261221800000_headless_presence_kind.sql'
const PREV_SEND = '20261221600000_owner_mail_no_cloud.sql'
const PREV_SET = '20261221500000_presence_kind_update_state.sql'
const DOWN = new URL('../rollback/20261221800000_headless_presence_kind_down.sql', import.meta.url)
const EDGE = new URL('../functions/_shared/asn_presence.ts', import.meta.url)
const norm = s => s.replace(/\r\n/g, '\n').replace(/create extension if not exists \w+[^;]*;/g, '')
const read = f => norm(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const defOf = (sql, fn) => sql.match(new RegExp(`create or replace function public\\.${fn}\\([\\s\\S]*?\\n\\$function\\$;`, 'i'))[0]
const diff = (now, before) => [now.split('\n').filter(l => !before.split('\n').includes(l)).map(l => l.trim()), before.split('\n').filter(l => !now.split('\n').includes(l)).map(l => l.trim())]
const kindsIn = s => [...s.matchAll(/'([a-z-]+)'/g)].map(m => m[1])

test('靜態：兩個函式各只把同一份種類清單加上 headless，其餘逐字相同；回復檔是上一版定義', () => {
  const sql = read(MIG), down = norm(fs.readFileSync(DOWN, 'utf8'))
  assert.deepEqual(diff(defOf(sql, 'asn_relay_send_core'), defOf(read(PREV_SEND), 'asn_relay_send_core')), [
    ["and coalesce(p.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless')"],
    ["and coalesce(p.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse')"],
  ])
  assert.deepEqual(diff(defOf(sql, 'asn_relay_asn_presence_set'), defOf(read(PREV_SET), 'asn_relay_asn_presence_set')), [
    ["case when p_kind in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless') then p_kind end,"],
    ["case when p_kind in ('cloud-agent-node', 'cloud-agent-python', 'muse') then p_kind end,"],
  ])
  assert.equal(defOf(down, 'asn_relay_send_core'), defOf(read(PREV_SEND), 'asn_relay_send_core'))
  assert.equal(defOf(down, 'asn_relay_asn_presence_set'), defOf(read(PREV_SET), 'asn_relay_asn_presence_set'))
  assert.match(down, /lock table relay\.asn_presence in share row exclusive mode;\nupdate relay\.asn_presence set kind = null where kind = 'headless';/)
  assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
  assert.doesNotMatch(sql, /^\s*grant execute on function public\.asn_relay_send_core/im)
  assert.match(sql, /grant execute on function public\.asn_relay_asn_presence_set\(text, text, text, text, text, boolean, text, text\) to service_role;/)
  assert.ok(files.includes(MIG))
})

test('靜態：Edge 收的種類、資料表的檢查、寫入函式三處清單一致', () => {
  const edge = kindsIn(fs.readFileSync(EDGE, 'utf8').match(/export const KINDS = \[([^\]]*)\]/)[1].replace(/"/g, "'"))
  const sql = read(MIG)
  assert.deepEqual(kindsIn(sql.match(/check \(kind is null or kind in \(([^)]*)\)\)/)[1]), edge)
  assert.deepEqual(kindsIn(sql.match(/case when p_kind in \(([^)]*)\)/)[1]), edge)
  assert.ok(edge.includes('headless'))
})

closeAtEnd()
let PGlite = null
PGlite = await fastPGlite()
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

async function world(upTo = null) {
  const db = track(await PGlite.after([SETUP, ...files.filter(f => !upTo || f < upTo).map(read)]))
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name, features) values ('${T1}', '${U1}', '擁有者', '{"dm_rooms": false}');`)
  const q = async (t, a) => (await db.query(t, a)).rows
  const node = (id, o = {}) => db.query(
    `insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, platform, tenant_id, owner_user, status, machine)
     values ($1, $1, $2, $3, 'other', $7, $4, $5, $6, 'active', 'm')`,
    [id, 'k-' + id, 'bell-' + id, o.platform ?? null, T1, U1, o.role ?? 'member'])
  const report = async (n, kind = null) => (({ bell_topics, bell_due_ms, ...rest }) => rest)((await q(`select public.asn_relay_asn_presence_set($1, $2, '0.3.54', 'online', null, null, $3, null) r`, [n, n + '-ASN', kind]))[0].r)
  const alias = (await q(`select public.asn_person_alias($1) a`, [U1]))[0].a
  const send = async (from, to, agent = null) => (await q(`select public.asn_relay_send_core($1, '寄件窗', $2, $3, '內文', null) r`, [from, to, agent]))[0].r
  const rows = () => q(`select to_node, to_agent from relay.messages order by to_node`)
  const kinds = () => q(`select node, kind from relay.asn_presence order by node`)
  return { db, node, report, alias, send, rows, kinds, exec: t => db.exec(t) }
}

async function scenarios() {
  return {
    '桌機與無視窗版都在線：只投桌機': async w => {
      await w.node('AI'); await w.node('PC', { platform: 'windows' }); await w.node('HL', { platform: 'linux' })
      await w.report('PC'); assert.deepEqual(await w.report('HL', 'headless'), { ok: true })
      assert.deepEqual(await w.kinds(), [{ node: 'HL', kind: 'headless' }, { node: 'PC', kind: null }])
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 1)
      assert.deepEqual((await w.rows()).map(x => [x.to_node, x.to_agent]), [['PC', 'PC-ASN']])
    },
    '只有無視窗版在線：不分送給它，留一列給擁有者節點': async w => {
      await w.node('AI', { role: 'owner' }); await w.node('HL', { platform: 'linux' })
      await w.report('HL', 'headless')
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 0)
      assert.deepEqual((await w.rows()).map(x => x.to_node), ['AI'])
    },
    '寄給無視窗版本身的信照常送達': async w => {
      await w.node('AI'); await w.node('HL', { platform: 'linux' })
      await w.report('HL', 'headless')
      await w.send('AI', 'HL', '湯圓')
      assert.deepEqual((await w.rows()).map(x => [x.to_node, x.to_agent]), [['HL', '湯圓']])
    },
    '舊版橋不帶種類：照舊收到分送，要等節點更新才生效': async w => {
      await w.node('AI'); await w.node('HL', { platform: 'linux' })
      await w.report('HL')
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 1)
      assert.deepEqual((await w.rows()).map(x => [x.to_node, x.to_agent]), [['HL', 'HL-ASN']])
    },
  }
}

test('行為：無視窗版回報 headless 後不收擁有者分送；寄給它本身的信、舊版橋不受影響', { skip }, async () => {
  for (const [name, fn] of Object.entries(await scenarios())) await useThenClose(await world(), fn).catch(e => { e.message = `${name}：${e.message}`; throw e })
})

test('還原驗證：沒套本 migration 時，前兩條會紅、後兩條仍綠', { skip }, async () => {
  const all = Object.entries(await scenarios())
  for (const [i, [name, fn]] of all.entries()) {
    const outcome = await useThenClose(await world(MIG), fn).then(() => 'green', () => 'red')
    assert.equal(outcome, i < 2 ? 'red' : 'green', name)
  }
})

test('回復檔：套完再回復，已寫的 headless 清成空值，之後回報的 headless 也不再記', { skip }, async () => {
  const w = await world()
  await w.node('HL', { platform: 'linux' })
  await w.report('HL', 'headless')
  await w.exec(norm(fs.readFileSync(DOWN, 'utf8')))
  assert.deepEqual(await w.kinds(), [{ node: 'HL', kind: null }])
  await w.report('HL', 'headless')
  assert.deepEqual(await w.kinds(), [{ node: 'HL', kind: null }])
})
