import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const DIR = new URL('../migrations/', import.meta.url)
const MIG = '20261221600000_owner_mail_no_cloud.sql'
const PREV = '20261123120000_online_window.sql'
const DOWN = new URL('../rollback/20261221600000_owner_mail_no_cloud_down.sql', import.meta.url)
const norm = s => s.replace(/\r\n/g, '\n').replace(/create extension if not exists \w+[^;]*;/g, '')
const read = f => norm(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const defOf = sql => sql.match(/CREATE OR REPLACE FUNCTION public\.asn_relay_send_core\([\s\S]*?\n\$function\$;/i)[0].split('\n').filter(l => !/^\s*--/.test(l)).join('\n')

test('靜態：只多兩段排除，其餘與上一版逐字相同；授權不動；回復檔是上一版定義', () => {
  const now = defOf(read(MIG)).split('\n'), before = defOf(read(PREV)).split('\n')
  const added = now.filter(l => !before.includes(l))
  assert.deepEqual(added.map(l => l.trim()), [
    "and n.created_via is distinct from 'cloud-invite'",
    "and coalesce(p.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse')",
    "and n.created_via is distinct from 'cloud-invite'",
  ])
  assert.deepEqual(before.filter(l => !now.includes(l)), [], '上一版沒有一行被刪或改')
  const sql = read(MIG)
  assert.doesNotMatch(sql, /grant |revoke |drop |alter /i)
  assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
  assert.equal(defOf(norm(fs.readFileSync(DOWN, 'utf8'))), defOf(read(PREV)))
  assert.ok(files.includes(MIG))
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
  const db = track(new PGlite())
  await db.exec(SETUP)
  for (const f of files) { if (upTo && f >= upTo) break; await db.exec(read(f)) }
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');`)
  const q = async (t, a) => (await db.query(t, a)).rows
  const node = (id, o = {}) => db.query(
    `insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, platform, tenant_id, owner_user, status, machine, created_via)
     values ($1, $1, $2, $3, 'other', 'member', $4, $5, $6, 'active', 'm', $7)`,
    [id, 'k-' + id, 'bell-' + id, o.platform ?? null, T1, U1, o.via ?? null])
  const presence = (n, kind = null) => db.query(`insert into relay.asn_presence(node, window_name, version, status, kind) values ($1, 'ASN', '0.3.54', 'online', $2)`, [n, kind])
  const alias = (await q(`select public.asn_person_alias($1) a`, [U1]))[0].a
  const send = async (from, to, agent = null) => (await q(`select public.asn_relay_send_core($1, '寄件窗', $2, $3, '內文', null) r`, [from, to, agent]))[0].r
  const rows = () => q(`select to_node, to_agent from relay.messages order by to_node`)
  return { node, presence, alias, send, rows }
}

async function scenarios() {
  return {
    '桌機與雲端代理都在線：只投桌機': async w => {
      await w.node('AI'); await w.node('PC', { platform: 'windows' }); await w.node('CL', { via: 'cloud-invite' })
      await w.presence('PC'); await w.presence('CL')
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 1)
      assert.deepEqual((await w.rows()).map(x => x.to_node), ['PC'])
    },
    '只靠回報種類認出的雲端代理也不投': async w => {
      await w.node('AI'); await w.node('PC', { platform: 'windows' }); await w.node('CL2')
      await w.presence('PC'); await w.presence('CL2', 'muse')
      await w.send('AI', w.alias)
      assert.deepEqual((await w.rows()).map(x => x.to_node), ['PC'])
    },
    '只有雲端代理在線：不分送給它，留一列給非雲端的節點': async w => {
      await w.node('AI'); await w.node('CL', { via: 'cloud-invite' })
      await w.presence('CL')
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 0)
      assert.deepEqual((await w.rows()).map(x => x.to_node), ['AI'])
    },
    '寄給雲端代理本身的信照常送達': async w => {
      await w.node('AI'); await w.node('CL', { via: 'cloud-invite' })
      await w.presence('CL')
      await w.send('AI', 'CL', '湯圓')
      assert.deepEqual((await w.rows()).map(x => [x.to_node, x.to_agent]), [['CL', '湯圓']])
    },
  }
}

test('行為：寄給擁有者的信只投他的 ASN 視窗，不投雲端代理；寄給雲端代理本身的信不受影響', { skip }, async () => {
  for (const [name, fn] of Object.entries(await scenarios())) await (await openWorld(() => world()))(fn).catch(e => { e.message = `${name}：${e.message}`; throw e })
})

test('還原驗證：沒套本 migration（上一版定義）時，前三條會紅、第四條仍綠', { skip }, async () => {
  const all = Object.entries(await scenarios())
  for (const [i, [name, fn]] of all.entries()) {
    const outcome = await (await openWorld(() => world(MIG)))(fn).then(() => 'green', () => 'red')
    assert.equal(outcome, i < 3 ? 'red' : 'green', name)
  }
})
