import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const rd = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const MIG = rd('migrations/20261214300000_node_platform_one_writer.sql')
const DOWN = rd('rollback/20261214300000_node_platform_one_writer_down.sql')
const FIRST = rd('migrations/20261028120000_node_platform.sql')
const REPLACE = rd('migrations/20261124210000_device_replace.sql')
const EDGE = rd('functions/relay/index.ts')
const grab = (src, start) => { const i = src.indexOf(start); assert.ok(i >= 0, start); return src.slice(i, src.indexOf('$function$;', i) + '$function$;'.length) }

const WRITER = 'create or replace function relay.node_platform_write('
const SET_PLATFORM = 'create or replace function public.asn_relay_set_platform('
const SET_NODE_PLATFORM = 'create or replace function public.asn_relay_set_node_platform('

test('靜態：舊用戶端走 asn_relay_set_platform 與 asn_relay_set_node_platform 兩條路徑，都寫進同一個單一寫入處', () => {
  assert.match(grab(MIG, SET_PLATFORM), /return relay\.node_platform_write\(p_node, p_platform, p_closed_reason, true, false, false\);/)
  assert.match(grab(MIG, SET_NODE_PLATFORM), /return relay\.node_platform_write\(p_node, p_platform, null, false, true, true\);/)
  assert.doesNotMatch(grab(MIG, SET_PLATFORM), /update relay\.nodes/)
  assert.doesNotMatch(grab(MIG, SET_NODE_PLATFORM), /update relay\.nodes/)
  const writes = MIG.match(/update relay\.nodes/g) ?? []
  assert.equal(writes.length, 2, '寫 relay.nodes 的 update 只在單一寫入處（兩個分支）')
  assert.equal((grab(MIG, WRITER).match(/update relay\.nodes/g) ?? []).length, 2)
  assert.match(MIG, /revoke all on function relay\.node_platform_write\(text, text, text, boolean, boolean, boolean\) from public, anon, authenticated;/)
  assert.doesNotMatch(MIG, /grant execute on function relay\.node_platform_write/)
  assert.match(MIG, /grant execute on function public\.asn_relay_set_platform\(text, text, text\) to service_role;/)
  assert.match(MIG, /grant execute on function public\.asn_relay_set_node_platform\(text, text\) to service_role;/)
  assert.equal((MIG.match(/security definer\s*\n\s*set search_path to ''/g) ?? []).length, 3)
  assert.doesNotMatch(MIG, /^\s*--/m)
})

test('靜態：Edge 的兩個呼叫點與參數不變（舊用戶端的動作與參數照常收）', () => {
  assert.ok(EDGE.includes('db.rpc("asn_relay_set_platform", { p_node: me.id, p_platform: np.platform, p_closed_reason: np.reason })'))
  assert.ok(EDGE.includes('db.rpc("asn_relay_set_node_platform", { p_node: me.id, p_platform: p.platform })'))
})

test('靜態：回復檔把兩個函式換回舊本體並 drop 單一寫入處，drop 在換回之後', () => {
  const first = grab(FIRST, SET_PLATFORM).replace(/\n\s*--.*$/gm, '')
  assert.ok(DOWN.includes(first), '第一個函式原文')
  const prev = grab(REPLACE, SET_NODE_PLATFORM).replace(/\n\s*--.*$/gm, '')
  assert.ok(DOWN.includes(prev), '第二個函式原文')
  assert.ok(DOWN.indexOf(SET_NODE_PLATFORM) < DOWN.indexOf('drop function if exists relay.node_platform_write'))
  assert.ok(DOWN.indexOf(SET_PLATFORM) < DOWN.indexOf('drop function if exists relay.node_platform_write'))
})

let PGlite = null
PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 pglite'

async function boot() {
  const steps = [`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, status text default 'active', platform text, launch_closed_reason text, owner_user uuid,
      constraint nodes_platform_check check (platform is null or platform in ('linux', 'windows', 'macos', 'android', 'ios')),
      constraint nodes_launch_closed_reason_check check (launch_closed_reason is null or (char_length(launch_closed_reason) between 1 and 120 and launch_closed_reason !~ '[[:cntrl:]]')));
    create table relay.account_events(id bigint generated always as identity primary key, user_id uuid, event text, node text, detail jsonb);
    create table relay.check_log(node text);
    create function relay.new_device_check(p_node text) returns jsonb language plpgsql as $$
      begin insert into relay.check_log values (p_node); return jsonb_build_object('ok', true); end $$;
    insert into relay.nodes(id) values ('pc'), ('phone'), ('gone');
    update relay.nodes set status = 'left' where id = 'gone';`]
  steps.push(grab(FIRST, SET_PLATFORM))
  steps.push(grab(REPLACE, SET_NODE_PLATFORM))
  steps.push(MIG)
  const db = track(await PGlite.after(steps))
  const one = async (t, a) => (await db.query(t, a)).rows[0].r
  return {
    db,
    setPlatform: (n, p, r) => one('select public.asn_relay_set_platform($1,$2,$3) r', [n, p, r]),
    setNodePlatform: (n, p) => one('select public.asn_relay_set_node_platform($1,$2) r', [n, p]),
    row: async id => (await db.query('select platform, launch_closed_reason from relay.nodes where id = $1', [id])).rows[0],
    checks: async () => (await db.query('select node from relay.check_log order by node')).rows.map(r => r.node),
  }
}

test('實跑：舊用戶端走 asn_relay_set_platform 與 asn_relay_set_node_platform 兩條路徑，都寫進同一個單一寫入處（換成替身兩條都經過）', { skip }, async () => {
  const b = await boot()
  await b.db.exec(`create or replace function relay.node_platform_write(p_node text, p_platform text, p_reason text, p_touch_reason boolean, p_strict boolean, p_check_new_device boolean)
    returns jsonb language sql as $$ select jsonb_build_object('via', 'stub', 'touch', p_touch_reason, 'strict', p_strict, 'check', p_check_new_device) $$`)
  assert.deepEqual(await b.setPlatform('pc', 'windows', 'x'), { via: 'stub', touch: true, strict: false, check: false })
  assert.deepEqual(await b.setNodePlatform('pc', 'android'), { via: 'stub', touch: false, strict: true, check: true })
  assert.deepEqual(await b.row('pc'), { platform: null, launch_closed_reason: null }, '兩個入口自己不寫表')
})

test('實跑：兩條舊路徑的結果與合併前一樣（回傳、寫入的欄位、第一次回報才查新設備）', { skip }, async () => {
  const b = await boot()
  assert.deepEqual(await b.setPlatform('pc', 'linux', `  公司的伺服器\n不開放${'字'.repeat(200)}  `), { ok: true })
  const r = await b.row('pc')
  assert.equal(r.platform, 'linux')
  assert.ok(r.launch_closed_reason.startsWith('公司的伺服器 不開放'))
  assert.equal([...r.launch_closed_reason].length, 120)
  await b.setPlatform('pc', 'beos', '   ')
  assert.deepEqual(await b.row('pc'), { platform: null, launch_closed_reason: null }, '不在清單存空、空白原因存空')
  assert.deepEqual(await b.setPlatform('gone', 'linux', null), { error: 'forbidden' })
  assert.deepEqual(await b.setPlatform('nobody', 'linux', null), { error: 'forbidden' })

  await b.setPlatform('pc', 'windows', '不開放')
  assert.deepEqual(await b.setNodePlatform('pc', 'macos'), { ok: true })
  assert.deepEqual(await b.row('pc'), { platform: 'macos', launch_closed_reason: '不開放' }, '在線回報不碰 launch_closed_reason')
  assert.deepEqual(await b.setNodePlatform('phone', 'android'), { ok: true })
  assert.deepEqual(await b.row('phone'), { platform: 'android', launch_closed_reason: null })
  for (const bad of ['beos', null, '']) assert.deepEqual(await b.setNodePlatform('phone', bad), { error: 'bad_request' })
  assert.deepEqual(await b.setNodePlatform('nobody', 'linux'), { ok: true })
  assert.deepEqual(await b.setNodePlatform('gone', 'linux'), { ok: true })
  assert.equal((await b.row('gone')).platform, null)
})

test('實跑：在線回報路徑（asn_relay_set_node_platform）只在平台由空變有值的第一次查新設備；檢查丟例外不影響回報', { skip }, async () => {
  const b = await boot()
  await b.setNodePlatform('pc', 'windows')
  await b.setNodePlatform('pc', 'windows')
  await b.setNodePlatform('pc', 'macos')
  assert.deepEqual(await b.checks(), ['pc'])
  await b.setNodePlatform('phone', 'android')
  await b.setNodePlatform('phone', 'android')
  assert.deepEqual(await b.checks(), ['pc', 'phone'])
  await b.db.exec(`insert into relay.nodes(id) values ('pc2'); create or replace function relay.new_device_check(p_node text) returns jsonb language plpgsql as $$ begin raise exception 'boom'; end $$;`)
  assert.deepEqual(await b.setNodePlatform('pc2', 'linux'), { ok: true })
  assert.equal((await b.row('pc2')).platform, 'linux')
})

test('實跑：雲端節點走名單回報（asn_relay_set_platform、帶 platform linux），同帳號有離線的 Linux 舊節點：不查新設備、不發通知，與合併前相同', { skip }, async () => {
  const b = await boot()
  await b.db.exec(`insert into relay.nodes(id, platform) values ('old-dgx', 'linux'), ('cloud', null), ('cloud2', null)`)
  assert.deepEqual(await b.setPlatform('cloud', 'linux', null), { ok: true })
  assert.deepEqual(await b.setPlatform('cloud', 'linux', null), { ok: true })
  assert.equal((await b.row('cloud')).platform, 'linux')
  assert.deepEqual(await b.checks(), [], '名單回報從來不查新設備')
  await b.setPlatform('pc', 'windows', '原因')
  assert.deepEqual(await b.checks(), [])
  assert.deepEqual(await b.setNodePlatform('cloud2', 'linux'), { ok: true })
  assert.deepEqual(await b.checks(), ['cloud2'], '在線回報照舊會查')
})

test('實跑：回復檔換回舊本體後兩個函式仍可用，單一寫入處已不在', { skip }, async () => {
  const b = await boot()
  await b.db.exec(DOWN)
  assert.equal((await b.db.query("select count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'relay' and p.proname = 'node_platform_write'")).rows[0].c, 0)
  assert.deepEqual(await b.setPlatform('pc', 'linux', '原因'), { ok: true })
  assert.deepEqual(await b.setNodePlatform('phone', 'ios'), { ok: true })
  assert.deepEqual(await b.row('pc'), { platform: 'linux', launch_closed_reason: '原因' })
  assert.deepEqual(await b.setNodePlatform('phone', 'x'), { error: 'bad_request' })
  assert.deepEqual(await b.setPlatform('gone', 'linux', null), { error: 'forbidden' })
})

closeAtEnd()
