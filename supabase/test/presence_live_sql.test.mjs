import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { destructiveParts } from '../../release/migration_risk.mjs'

closeAtEnd()
const F = '20261229832000_presence_live.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, DIR), 'utf8').replace(/\r+\n/g, '\n')

const HEAD = /create\s+or\s+replace\s+function\s+([a-z_.]+)\s*\(/gi
function defsOf(sql) {
  const out = new Map()
  for (const m of sql.matchAll(HEAD)) {
    const d = /\bas\s+(\$[a-z_]*\$)/i.exec(sql.slice(m.index + m[0].length))
    if (!d) continue
    const from = m.index + m[0].length + d.index + d[0].length
    const close = sql.indexOf(d[1], from)
    if (close < 0) continue
    out.set(m[1].toLowerCase(), sql.slice(m.index, close + d[1].length))
  }
  return out
}
function latestDefs(list) {
  const out = new Map()
  for (const f of list) for (const [k, v] of defsOf(read(f))) out.set(k, { f, v })
  return out
}
const before = latestDefs(files.filter(f => f < F))
const now = latestDefs(files)
const mine = defsOf(mig)

const subst = t => t
  .replace(/(\b[a-z]+)\.updated_at > now\(\) - case when n\.platform in \('android', 'ios'\) then interval '30 days' else relay\.online_window\(\) end/g,
    (_, a) => `case when n.platform in ('android', 'ios') then ${a}.updated_at > now() - interval '30 days' else relay.presence_live(${a}.updated_at, ${a}.live_until) end`)
  .replaceAll('max(p.updated_at) > now() - relay.online_window() as live', 'bool_or(relay.presence_live(p.updated_at, p.live_until)) as live')
  .replace(/(\b[a-z]+)\.updated_at > now\(\) - relay\.online_window\(\)/g, (_, a) => `relay.presence_live(${a}.updated_at, ${a}.live_until)`)
  .replace(/(?<![.\w])updated_at > now\(\) - relay\.online_window\(\)/g, 'relay.presence_live(updated_at, live_until)')
  .replace(/(?<![.\w])updated_at <= now\(\) - relay\.online_window\(\)/g, 'not relay.presence_live(updated_at, live_until)')
  .replace(/(\b[a-z]+)\.seen_at > now\(\) - relay\.online_window\(\)/g, (_, a) => `relay.roster_live(${a}.node, ${a}.seen_at)`)
  .replace(/(\b[a-z]+)\.seen_at <= now\(\) - relay\.online_window\(\)/g, (_, a) => `not relay.roster_live(${a}.node, ${a}.seen_at)`)
  .replace(/(?<![.\w])seen_at > now\(\) - relay\.online_window\(\)/g, 'relay.roster_live(node, seen_at)')
  .replace(/^[ \t]*--[^\n]*\n/gm, '')
const HAND = ['public.asn_relay_asn_presence_set', 'public.asn_relay_presence_live', 'relay.dm_screen', 'relay.device_replace_old_nodes', 'relay.roster_bell', 'relay.presence_live', 'relay.roster_live', 'relay.bell_reachable', 'relay.room_member_presence']
const RAW = [
  /(?<![a-z_])updated_at\s*>=?\s*now\(\)\s*-\s*(?:case\b[^;]*?else\s+)?relay\.online_window\(\)/,
  /(?<![a-z_])updated_at\s*<=?\s*now\(\)\s*-\s*relay\.online_window\(\)/,
  /(?<![a-z_])seen_at\s*[<>]=?\s*now\(\)\s*-\s*relay\.online_window\(\)/,
  /max\([a-z_]*\.?updated_at\)\s*>=?\s*now\(\)\s*-\s*relay\.online_window\(\)/,
  /last_seen_at\s*>=?\s*now\(\)\s*-\s*interval\s*'10 minutes'/,
]

test('靜態：只授權 service_role、不被判成要人工的 migration、沒有註釋', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 15))).length, 1)
  assert.doesNotMatch(mig, /grant execute[^;]*to (anon|authenticated|public)/)
  assert.deepEqual(destructiveParts(mig), [])
  assert.doesNotMatch(mig, /--|\/\*/)
})

test('靜態：每支改寫的函式都是上一版逐字換成共用判斷，沒有夾帶別的改動', () => {
  const changed = [...mine.keys()].filter(k => !HAND.includes(k))
  assert.ok(changed.length >= 18, String(changed.length))
  for (const k of changed) assert.equal(mine.get(k), subst(before.get(k).v), k)
  assert.equal(mine.get('relay.room_member_presence'), subst(before.get('relay.room_member_presence').v).replace('relay.roster_live(r.node, r.seen_at)',
    'relay.presence_live(r.seen_at, null) or exists (select 1 from relay.asn_presence lp where lp.node = r.node and lp.live_until > now() and r.seen_at > now() - (lp.live_until - lp.updated_at))'))
})

const PATCHED = ['public.asn_relay_partner_op']

test('守門：所有函式的最新定義都不准再直接拿 updated_at、seen_at 跟 online_window() 比，名單鈴對象也不准只看十分鐘；一律走共用判斷', () => {
  for (const [k, { f, v }] of now) {
    if (['relay.presence_live', 'relay.roster_live', 'relay.bell_reachable', ...PATCHED].includes(k)) continue
    for (const re of RAW) assert.doesNotMatch(v, re, `${k}（${f}）`)
  }
})

test('守門：這次改寫的每支函式，所有 migration 的最新定義都還在用共用判斷（後來的 PR 整支重寫也退不回去）', () => {
  const shared = /relay\.(presence_live|roster_live|bell_reachable|room_member_presence)\(|live_until = null/
  for (const k of mine.keys()) {
    if (['relay.presence_live', 'relay.roster_live', 'relay.bell_reachable', 'public.asn_relay_presence_live'].includes(k)) continue
    const { f, v } = now.get(k)
    assert.match(v, shared, `${k}（${f}）`)
  }
  const view = now.get('relay.room_members_view').v
  assert.match(view, /relay\.room_member_presence\(/, '成員清單的在線走 room_member_presence')
  assert.doesNotMatch(view.replaceAll('relay.room_member_presence(', 'relay.room_member_presence_gone('), shared, '拿掉這條路守門要紅')
  assert.match(now.get('relay.room_member_presence').v, /relay\.(presence_live|roster_live|bell_reachable)\(/, 'room_member_presence 本身走共用判斷')
})

test('守門的正則抓得到舊寫法：換行、大於等於、case 寫法、取最大值、名單鈴十分鐘', () => {
  for (const bad of [
    'and p.updated_at >\n    now() - relay.online_window()',
    'and a.updated_at >= now() - relay.online_window()',
    "a.updated_at > now() - case when n.platform in ('android', 'ios') then interval '30 days' else relay.online_window() end",
    'max(p.updated_at) > now() - relay.online_window() as live',
    'r.seen_at <= now() - relay.online_window()',
    "and o.last_seen_at > now() - interval '10 minutes'",
  ]) assert.ok(RAW.some(re => re.test(bad)), bad)
  assert.ok(!RAW.some(re => re.test("updated_at = least(updated_at, now() - relay.online_window() - interval '1 second')")))
  assert.ok(!RAW.some(re => re.test('n.last_seen_at > now() - relay.online_window()')))
})

test('靜態：在線回報函式簽名不變，只在每次回報與正常關閉時把有效期清掉；有效期另一支函式設；名單鈴對象改用共用判斷', () => {
  const ps = mine.get('public.asn_relay_asn_presence_set')
  assert.equal(ps, subst(before.get('public.asn_relay_asn_presence_set').v)
    .replace('      fg_at = null,\n', '      fg_at = null,\n      live_until = null,\n')
    .replace('kind = excluded.kind, update_state = excluded.update_state;', 'kind = excluded.kind, update_state = excluded.update_state, live_until = null;'))
  assert.doesNotMatch(mig, /drop function/)
  assert.match(mine.get('public.asn_relay_presence_live'), /least\(greatest\(p_next_within, 30\), 600\)/)
  assert.match(mig, /grant execute on function public\.asn_relay_presence_live\(text, text, integer\) to service_role;/)
  assert.equal(mine.get('relay.dm_screen'), subst(before.get('relay.dm_screen').v).replace('select p.window_name, p.updated_at from relay.asn_presence p', 'select p.window_name, p.updated_at, p.live_until from relay.asn_presence p'))
  assert.equal(mine.get('relay.device_replace_old_nodes'), before.get('relay.device_replace_old_nodes').v.replace('     and s.last_seen < now() - relay.online_window()\n', '     and s.last_seen < now() - relay.online_window()\n     and not exists (select 1 from relay.asn_presence p where p.node = o.id and relay.presence_live(p.updated_at, p.live_until))\n'))
  const rb = mine.get('relay.roster_bell')
  assert.equal(rb, before.get('relay.roster_bell').v.replace("      and o.last_seen_at > now() - interval '10 minutes'\n", '      and relay.bell_reachable(o.id, o.last_seen_at)\n'))
})

test('靜態：回復檔把每支函式逐字換回上一版（只拿掉函式裡的註釋行），拿掉共用判斷、有效期函式與新欄位', () => {
  assert.doesNotMatch(down, /--|\/\*/)
  const back = defsOf(down)
  for (const k of mine.keys()) {
    if (['relay.presence_live', 'relay.roster_live', 'relay.bell_reachable', 'public.asn_relay_presence_live'].includes(k)) continue
    assert.equal(back.get(k), before.get(k).v.replace(/^[ \t]*--[^\n]*\n/gm, ''), k)
  }
  for (const d of ['relay.bell_reachable(text, timestamptz)', 'relay.roster_live(text, timestamptz)', 'relay.presence_live(timestamptz, timestamptz)', 'public.asn_relay_presence_live(text, text, integer)']) {
    assert.ok(down.includes(`drop function if exists ${d};`), d)
  }
  assert.match(down, /alter table relay\.asn_presence drop column if exists live_until;/)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'

async function boot({ upTo = F } = {}) {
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
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '甲');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster, last_seen_at) values
      ('pc1', '家用', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true, now()),
      ('pc2', '公司', 'k2', 'bell-pc2', 'member', '${T1}', '${U1}', 'active', '電腦', 'linux', true, now());`)
  return db
}
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const report = async (db, node, next, status = 'online') => {
  const r = await one(db, `public.asn_relay_asn_presence_set($1, 'ASN', '0.4.26', $2, null, true, null, null)`, [node, status])
  if (next === undefined || status === 'offline' || r.error) return r
  return { ...r, ...(await one(db, `public.asn_relay_presence_live($1, 'ASN', $2)`, [node, next])) }
}
const ago = (db, node, minutes) => db.exec(`update relay.asn_presence set updated_at = updated_at - interval '${minutes} minutes', live_until = live_until - interval '${minutes} minutes' where node = '${node}'`)
const online = (db, node) => one(db, `relay.node_online($1)`, [node])

test('靜態：管理夥伴那支照現行定義替換三處名單在線判斷，不整支重貼；回復檔換回去', () => {
  assert.ok(!mine.has('public.asn_relay_partner_op'), '不整支重貼，主線後來加的叫停、開新對話才不會被蓋掉')
  assert.match(mig, /pg_get_functiondef\('public\.asn_relay_partner_op\(text, uuid, text, text, text, text, text, text, text, uuid\)'::regprocedure\)/)
  assert.match(mig, /<> 3 \* char_length\(v_was\)/)
  assert.match(down, /pg_get_functiondef\('public\.asn_relay_partner_op\(/)
  assert.ok(files.at(-1) >= F || files.filter(f => f > F).every(f => !/asn_relay_partner_op/.test(read(f))), '排在最後改管理夥伴的那支之後')
})

test('實跑（pglite）：管理夥伴的最新定義走名單共用判斷，叫停和開新對話都還在；回復檔套回去也還在', { skip }, async () => {
  const db = await boot()
  const def = async () => one(db, `pg_catalog.pg_get_functiondef('public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text, uuid)'::regprocedure)`)
  const on = await def()
  assert.equal(on.split('relay.roster_live(node, seen_at)').length - 1, 3)
  for (const re of RAW) assert.doesNotMatch(on, re)
  assert.match(on, /'interrupt', 'new_chat'/)
  await db.exec(down)
  const off = await def()
  assert.equal(off.split('seen_at > now() - relay.online_window()').length - 1, 3)
  assert.match(off, /'interrupt', 'new_chat'/)
})

test('實跑（pglite）：帶十分鐘，第 9、11 分鐘還在線（多留兩分半給晚到的回報）、第 13 分鐘離線；回應帶後台接受的秒數', { skip }, async () => {
  const db = await boot()
  const r = await report(db, 'pc1', 600)
  assert.equal(r.live_seconds, 600)
  await ago(db, 'pc1', 9)
  assert.equal(await online(db, 'pc1'), true)
  await ago(db, 'pc1', 2)
  assert.equal(await online(db, 'pc1'), true, '第 11 分鐘：十分鐘一次的回報晚一點到也還在線')
  await ago(db, 'pc1', 2)
  assert.equal(await online(db, 'pc1'), false)
})

test('實跑（pglite）：沒帶（舊版）照五分鐘，回應沒有新欄位', { skip }, async () => {
  const db = await boot()
  const r = await report(db, 'pc1')
  assert.equal('live_seconds' in r, false)
  await ago(db, 'pc1', 4)
  assert.equal(await online(db, 'pc1'), true)
  await ago(db, 'pc1', 2)
  assert.equal(await online(db, 'pc1'), false)
})

test('實跑（pglite）：帶很短的秒數也不會比舊版的五分鐘早離線', { skip }, async () => {
  const db = await boot()
  await report(db, 'pc1', 30)
  await ago(db, 'pc1', 4)
  assert.equal(await online(db, 'pc1'), true)
  await ago(db, 'pc1', 2)
  assert.equal(await online(db, 'pc1'), false)
})

test('實跑（pglite）：太短的提高到 30 秒、太長的壓到 600 秒；改回不帶（舊版）下一次回報就回到五分鐘的規則', { skip }, async () => {
  const db = await boot()
  assert.equal((await report(db, 'pc1', 5)).live_seconds, 30)
  assert.equal((await report(db, 'pc1', 9999)).live_seconds, 600)
  await report(db, 'pc1')
  assert.equal((await db.query(`select live_until from relay.asn_presence where node = 'pc1'`)).rows[0].live_until, null)
})

test('實跑（pglite）：正常關閉清掉有效期，馬上算離線', { skip }, async () => {
  const db = await boot()
  await report(db, 'pc1', 600)
  const r = await report(db, 'pc1', 600, 'offline')
  assert.equal('live_seconds' in r, false)
  assert.equal(await online(db, 'pc1'), false)
})

test('實跑（pglite）：名單那一邊看同一個有效期：名單在有效期那段時間內報過才算在線，太舊的不跟著復活', { skip }, async () => {
  const db = await boot()
  const live = ago => one(db, `relay.roster_live('pc1', now() - interval '${ago}')`)
  assert.equal(await live('9 minutes'), false)
  await report(db, 'pc1', 600)
  assert.equal(await live('9 minutes'), true)
  assert.equal(await live('13 minutes'), false)
  assert.equal(await live('2 days'), false)
  await report(db, 'pc1', 600, 'offline')
  assert.equal(await live('9 minutes'), false)
  assert.equal(await live('1 minute'), true, '剛報的名單照舊五分鐘')
})

test('實跑（pglite）：群組成員的在線跟名單共用判斷每一列都一樣，而且每位成員不多叫一支函式', { skip }, async () => {
  const db = await boot()
  await db.exec(`insert into relay.roster(node, name, status, engine, seen_at) select n, 'a' || m, 'idle', 'claude', now() - m * interval '1 minute'
    from unnest(array['pc1', 'pc2']) n, generate_series(0, 16) m`)
  await report(db, 'pc1', 600)
  await ago(db, 'pc1', 2)
  const rows = (await db.query(`select r.node, r.name, relay.roster_live(r.node, r.seen_at) as want, (relay.room_member_presence(r.node || '~' || r.name) ->> 'online')::boolean as got from relay.roster r`)).rows
  assert.equal(rows.length, 34)
  for (const r of rows) assert.equal(r.got, r.want, `${r.node} ${r.name}`)
  assert.ok(rows.some(r => r.node === 'pc1' && r.got) && rows.some(r => r.node === 'pc1' && !r.got) && rows.some(r => r.node === 'pc2' && !r.got))
  assert.ok(rows.filter(r => r.node === 'pc1' && r.got).length > rows.filter(r => r.node === 'pc2' && r.got).length, '有效期那台多算幾位在線')
  await db.exec("set track_functions = 'all'; begin")
  await db.query(`select relay.room_member_presence(node || '~' || name) from relay.roster`)
  const calls = (await db.query("select funcname, calls from pg_stat_xact_user_functions")).rows
  await db.exec('commit')
  assert.deepEqual(calls.filter(c => c.funcname !== 'room_member_presence').map(c => c.funcname), [])
})

test('實跑（pglite）：名單列表：帶十分鐘時 9 分鐘前報的夥伴在「在線」，13 分鐘前報的在「離線」', { skip }, async () => {
  const db = await boot()
  await db.exec(`insert into relay.roster(node, name, status, engine, seen_at) values
    ('pc1', '小幫手', 'idle', 'claude', now() - interval '9 minutes'), ('pc1', '老幫手', 'idle', 'claude', now() - interval '13 minutes')`)
  await report(db, 'pc1', 600)
  const me = (await db.query(`select public.asn_relay_list($1::uuid) r`, [T1])).rows[0].r.find(m => m.id === 'pc1')
  const names = l => (l ?? []).map(a => a.name).sort()
  assert.deepEqual(names(me.agents), ['小幫手'])
  assert.deepEqual(names(me.offline_agents), ['老幫手'])
})

test('實跑（pglite）：十分鐘才來一次的設備照樣收到名單鈴；沒有有效期、超過十分鐘沒來的不敲', { skip }, async () => {
  const db = await boot()
  await report(db, 'pc2', 600)
  await db.exec(`update relay.nodes set last_seen_at = now() - interval '12 minutes' where id = 'pc2'`)
  await db.exec(`update relay.roster_bells set rung_at = rung_at - interval '31 seconds'`)
  const r = await one(db, `public.asn_relay_roster_ring('pc1')`)
  assert.deepEqual(r.bell_topics, ['bell-pc2'])
  await report(db, 'pc2', undefined)
  await db.exec(`update relay.roster_bells set rung_at = rung_at - interval '31 seconds'`)
  assert.deepEqual((await one(db, `public.asn_relay_roster_ring('pc1')`)).bell_topics, [])
})

test('實跑（pglite）：設有效期只認還在線的那一列；離線、沒回報過、離開的台回 not_found', { skip }, async () => {
  const db = await boot()
  assert.equal((await one(db, `public.asn_relay_presence_live('pc1', 'ASN', 600)`)).error, 'not_found')
  await report(db, 'pc1')
  assert.equal((await one(db, `public.asn_relay_presence_live('pc1', '別的視窗', 600)`)).error, 'not_found')
  assert.equal((await one(db, `public.asn_relay_presence_live('pc1', 'ASN', null)`)).error, 'bad_request')
  await report(db, 'pc1', undefined, 'offline')
  assert.equal((await one(db, `public.asn_relay_presence_live('pc1', 'ASN', 600)`)).error, 'not_found', '正常關閉之後不能再設有效期')
  assert.equal(await online(db, 'pc1'), false)
  await db.exec(`update relay.nodes set status = 'left' where id = 'pc1'`)
  assert.equal((await one(db, `public.asn_relay_presence_live('pc1', 'ASN', 600)`)).error, 'not_found')
})

test('實跑（pglite）：十分鐘回報一次，能力欄位每次都重寫，不會在兩次回報之間過期', { skip }, async () => {
  const db = await boot()
  const caps = () => one(db, `public.asn_relay_set_node_caps('pc1', '{"ask_show": 1}'::jsonb)`)
  const fresh = () => one(db, `relay.node_cap_fresh('pc1', 'ask_show')`)
  const later = async minutes => {
    await ago(db, 'pc1', minutes)
    await db.exec(`update relay.nodes set caps_at = caps_at - interval '${minutes} minutes' where id = 'pc1'`)
  }
  await report(db, 'pc1', 600)
  assert.equal((await caps()).ok, true)
  for (let round = 0; round < 4; round++) {
    await later(10)
    assert.equal(await fresh(), true, `第 ${round + 1} 次回報之前能力還算數`)
    await report(db, 'pc1', 600)
    await caps()
  }
  await later(6)
  const at = (await db.query(`select caps_at from relay.nodes where id = 'pc1'`)).rows[0].caps_at
  await caps()
  assert.deepEqual((await db.query(`select caps_at from relay.nodes where id = 'pc1'`)).rows[0].caps_at, at, '不到七分鐘、內容沒變就不重寫')
})

test('實跑（pglite）：回復檔套回去，在線回報照常、新欄位與新函式都沒了', { skip }, async () => {
  const db = await boot()
  await report(db, 'pc1', 600)
  await db.exec(down)
  const r = await report(db, 'pc1')
  assert.equal(r.ok, true)
  assert.equal((await db.query(`select count(*)::int n from information_schema.columns where table_schema = 'relay' and table_name = 'asn_presence' and column_name = 'live_until'`)).rows[0].n, 0)
  await assert.rejects(one(db, `public.asn_relay_presence_live('pc1', 'ASN', 600)`), /asn_relay_presence_live/)
  const caps = await one(db, `pg_catalog.pg_get_functiondef('public.asn_relay_set_node_caps(text, jsonb)'::regprocedure)`)
  assert.match(caps, /caps_at <= now\(\) - relay\.online_window\(\) \* 3/)
  assert.doesNotMatch(caps, /7 minutes/)
})
