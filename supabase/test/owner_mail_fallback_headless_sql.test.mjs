import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const DIR = new URL('../migrations/', import.meta.url)
const MIG = '20261221910000_owner_mail_fallback_headless.sql'
const PREV = '20261221800000_headless_presence_kind.sql'
const DOWN = new URL('../rollback/20261221910000_owner_mail_fallback_headless_down.sql', import.meta.url)
const norm = s => s.replace(/\r\n/g, '\n').replace(/create extension if not exists \w+[^;]*;/g, '')
const read = f => norm(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const defOf = (sql, fn) => sql.match(new RegExp(`create or replace function public\\.${fn}\\([\\s\\S]*?\\n\\$function\\$;`, 'i'))[0]
const diff = (now, before) => [now.split('\n').filter(l => !before.split('\n').includes(l)).map(l => l.trim()), before.split('\n').filter(l => !now.split('\n').includes(l)).map(l => l.trim())]

test('靜態：只改後備選節點的排序，其餘逐字相同；回復檔是上一版定義', () => {
  const sql = read(MIG), down = norm(fs.readFileSync(DOWN, 'utf8'))
  assert.deepEqual(diff(defOf(sql, 'asn_relay_send_core'), defOf(read(PREV), 'asn_relay_send_core')), [
    [
      'order by',
      'case',
      'when exists (select 1 from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, \'\') not in (\'cloud-agent-node\', \'cloud-agent-python\', \'muse\', \'headless\'))',
      'and exists (select 1 from relay.asn_presence np where np.node = n.id and np.kind in (\'cloud-agent-node\', \'cloud-agent-python\', \'muse\', \'headless\') and np.updated_at > now() - relay.online_window())',
      'and not exists (select 1 from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, \'\') not in (\'cloud-agent-node\', \'cloud-agent-python\', \'muse\', \'headless\') and gp.updated_at > now() - relay.online_window()) then 1',
      'when not exists (select 1 from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, \'\') not in (\'cloud-agent-node\', \'cloud-agent-python\', \'muse\', \'headless\'))',
      'and exists (select 1 from relay.asn_presence np where np.node = n.id and np.kind in (\'cloud-agent-node\', \'cloud-agent-python\', \'muse\', \'headless\'))',
      'and not exists (select 1 from relay.asn_presence np where np.node = n.id and np.kind in (\'cloud-agent-node\', \'cloud-agent-python\', \'muse\', \'headless\') and np.updated_at > now() - relay.online_window()) then 2',
      'when not exists (select 1 from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, \'\') not in (\'cloud-agent-node\', \'cloud-agent-python\', \'muse\', \'headless\'))',
      'and exists (select 1 from relay.asn_presence np where np.node = n.id and np.kind in (\'cloud-agent-node\', \'cloud-agent-python\', \'muse\', \'headless\') and np.updated_at > now() - relay.online_window()) then 3',
      'else 0',
      'end,',
      '(n.id = v_to) desc,',
      '(select max(gp.updated_at) from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, \'\') not in (\'cloud-agent-node\', \'cloud-agent-python\', \'muse\', \'headless\')) desc nulls last,',
      'n.created_at',
      'limit 1;',
    ],
    ['order by (n.id = v_to) desc, n.created_at limit 1;'],
  ])
  assert.equal(defOf(down, 'asn_relay_send_core'), defOf(read(PREV), 'asn_relay_send_core'))
  assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
  assert.doesNotMatch(sql, /^\s*grant execute on function public\.asn_relay_send_core/im)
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
  const node = async (id, o = {}) => {
    await db.query(
      `insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, platform, tenant_id, owner_user, status, machine, created_at)
       values ($1, $1, $2, $3, 'other', $7, $4, $5, $6, 'active', 'm', now() - ($8 || ' days')::interval)`,
      [id, 'k-' + id, 'bell-' + id, o.platform ?? null, T1, o.owner === null ? null : U1, o.role ?? 'member', String(o.ageDays ?? 0)])
  }
  const report = async (n, kind = null, agoHours = 0, win = null) => {
    const w = win ?? n + '-ASN'
    const r = (await q(`select public.asn_relay_asn_presence_set($1, $2, '0.3.54', 'online', null, null, $3, null) r`, [n, w, kind]))[0].r
    if (agoHours) await db.exec(`update relay.asn_presence set updated_at = now() - interval '${agoHours} hours' where node = '${n}' and window_name = '${w}'`)
    return r
  }
  const alias = (await q(`select public.asn_person_alias($1) a`, [U1]))[0].a
  const send = async (from, to, agent = null) => (await q(`select public.asn_relay_send_core($1, '寄件窗', $2, $3, '內文', null) r`, [from, to, agent]))[0].r
  const rows = () => q(`select to_node, to_agent from relay.messages order by to_node`)
  return { node, report, alias, send, rows, exec: t => db.exec(t) }
}

async function scenarios() {
  return {
    '只有無視窗版在線、且是擁有者節點兼最早建立：後備跳過它，落到離線桌機': async w => {
      await w.node('AI', { owner: null })
      await w.node('HL', { platform: 'linux', role: 'owner', ageDays: 30 })
      await w.node('PC', { platform: 'windows', ageDays: 10 })
      await w.report('HL', 'headless')
      await w.report('PC', null, 24)
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 0)
      assert.deepEqual((await w.rows()).map(x => [x.to_node, x.to_agent]), [['PC', w.alias]])
    },
    '無視窗版是角色節點：後備跳過它，落到沒回報過的桌機節點': async w => {
      await w.node('AI', { owner: null })
      await w.node('HL', { platform: 'linux', ageDays: 30 })
      await w.node('PC', { platform: 'windows', ageDays: 10 })
      await w.exec(`update relay.tenants set character_node = 'HL' where id = '${T1}'`)
      await w.report('HL', 'headless')
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 0)
      assert.deepEqual((await w.rows()).map(x => x.to_node), ['PC'])
    },
    '全部離線：後備不落到無視窗版，落到離線桌機': async w => {
      await w.node('AI', { owner: null })
      await w.node('HL', { platform: 'linux', role: 'owner', ageDays: 30 })
      await w.node('PC', { platform: 'windows', ageDays: 10 })
      await w.report('HL', 'headless', 2)
      await w.report('PC', null, 72)
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 0)
      assert.deepEqual((await w.rows()).map(x => x.to_node), ['PC'])
    },
    '跳過無視窗版後有兩台離線桌機：落到最近有畫面回報的那台': async w => {
      await w.node('AI', { owner: null })
      await w.node('HL', { platform: 'linux', role: 'owner', ageDays: 30 })
      await w.node('OLD', { platform: 'windows', ageDays: 20 })
      await w.node('NEW', { platform: 'windows', ageDays: 5 })
      await w.report('HL', 'headless')
      await w.report('OLD', null, 24 * 5)
      await w.report('NEW', null, 24)
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 0)
      assert.deepEqual((await w.rows()).map(x => x.to_node), ['NEW'])
    },
    '無視窗版同節點另有 muse 在線、仍沒有畫面：後備一樣跳過它': async w => {
      await w.node('AI', { owner: null })
      await w.node('HL', { platform: 'linux', role: 'owner', ageDays: 30 })
      await w.node('PC', { platform: 'windows', ageDays: 10 })
      await w.report('HL', 'headless')
      await w.exec(`insert into relay.asn_presence(node, window_name, version, status, updated_at, kind)
        values ('HL', 'HL-muse', '0.3.54', 'online', now(), 'muse')`)
      await w.report('PC', null, 24)
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 0)
      assert.deepEqual((await w.rows()).map(x => x.to_node), ['PC'])
    },
    '雙用節點目前只 headless 在線、對上離線純無視窗節點：落到雙用那台': async w => {
      await w.node('AI', { owner: null })
      await w.node('PURE', { platform: 'linux', role: 'owner', ageDays: 30 })
      await w.node('DUAL', { platform: 'windows', ageDays: 5 })
      await w.report('PURE', 'headless', 2)
      await w.report('DUAL', null, 48)
      await w.report('DUAL', 'headless', 0, 'DUAL-headless')
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 0)
      assert.deepEqual((await w.rows()).map(x => x.to_node), ['DUAL'])
    },
    '雙用節點目前只 headless 在線、對上離線一般節點：落到一般那台': async w => {
      await w.node('AI', { owner: null })
      await w.node('DUAL', { platform: 'windows', role: 'owner', ageDays: 30 })
      await w.node('PC', { platform: 'windows', ageDays: 10 })
      await w.report('DUAL', null, 48)
      await w.report('DUAL', 'headless', 0, 'DUAL-headless')
      await w.report('PC', null, 24)
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 0)
      assert.deepEqual((await w.rows()).map(x => x.to_node), ['PC'])
    },
    '有畫面回報 kind 傳空字串：寫入端正規化為空值，雙用判斷照樣成立': async w => {
      await w.node('AI', { owner: null })
      await w.node('PURE', { platform: 'linux', role: 'owner', ageDays: 30 })
      await w.node('DUAL', { platform: 'windows', ageDays: 5 })
      await w.report('PURE', 'headless', 2)
      await w.report('DUAL', '', 48)
      await w.report('DUAL', 'headless', 0, 'DUAL-headless')
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 0)
      assert.deepEqual((await w.rows()).map(x => x.to_node), ['DUAL'])
    },
    '只有 muse 回報、從未有畫面的節點在線：後備一樣跳過它，落到離線桌機': async w => {
      await w.node('AI', { owner: null })
      await w.node('MU', { platform: 'linux', role: 'owner', ageDays: 30 })
      await w.node('PC', { platform: 'windows', ageDays: 10 })
      await w.report('MU', 'muse')
      await w.report('PC', null, 24)
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 0)
      assert.deepEqual((await w.rows()).map(x => x.to_node), ['PC'])
    },
    '只有無視窗版一台可選：照舊落到它，不退信': async w => {
      await w.node('AI', { owner: null })
      await w.node('HL', { platform: 'linux', role: 'owner' })
      await w.report('HL', 'headless')
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 0)
      assert.deepEqual((await w.rows()).map(x => [x.to_node, x.to_agent]), [['HL', w.alias]])
    },
    '桌機在線：照舊只分送桌機，不走後備': async w => {
      await w.node('AI', { owner: null })
      await w.node('HL', { platform: 'linux', role: 'owner' })
      await w.node('PC', { platform: 'windows' })
      await w.report('HL', 'headless')
      await w.report('PC')
      const r = await w.send('AI', w.alias)
      assert.equal(r.fanout, 1)
      assert.deepEqual((await w.rows()).map(x => [x.to_node, x.to_agent]), [['PC', 'PC-ASN']])
    },
  }
}

test('行為：後備依一般、雙用只無畫面在線、純無畫面離線、純無畫面在線排序，沒得選落到最近一台有畫面的節點', { skip }, async () => {
  for (const [name, fn] of Object.entries(await scenarios())) await (await openWorld(() => world()))(fn).catch(e => { e.message = `${name}：${e.message}`; throw e })
})

test('還原驗證：沒套本 migration 時，前九條會紅、後兩條仍綠', { skip }, async () => {
  const all = Object.entries(await scenarios())
  for (const [i, [name, fn]] of all.entries()) {
    const outcome = await (await openWorld(() => world(MIG)))(fn).then(() => 'green', () => 'red')
    assert.equal(outcome, i < 9 ? 'red' : 'green', name)
  }
})
