import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const rd = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const F = '20261214500000_node_platform_no_rewrite.sql'
const PREV = '20261214300000_node_platform_one_writer.sql'
const MIG = rd(`migrations/${F}`)
const DOWN = rd(`rollback/${F.replace('.sql', '_down.sql')}`)
const PREV_MIG = rd(`migrations/${PREV}`)
const FIRST = rd('migrations/20261028120000_node_platform.sql')
const REPLACE = rd('migrations/20261124210000_device_replace.sql')
const WRITER = 'create or replace function relay.node_platform_write('
const grab = (src, start) => { const i = src.indexOf(start); assert.ok(i >= 0, start); return src.slice(i, src.indexOf('$function$;', i) + '$function$;'.length) }
const squash = s => s.replace(/\s+/g, ' ').trim().toLowerCase()
const OLD = squash(`  if p_touch_reason then
    update relay.nodes set platform = v_new, launch_closed_reason = v_reason where id = p_node and status = 'active';
    if not found then
      return jsonb_build_object('error', 'forbidden');
    end if;
  else`)
const NEW = squash(`  if p_touch_reason then
    if not v_found then
      return jsonb_build_object('error', 'forbidden');
    end if;
    update relay.nodes set platform = v_new, launch_closed_reason = v_reason where id = p_node and status = 'active' and (platform is distinct from v_new or launch_closed_reason is distinct from v_reason);
  else`)

test('靜態：只改名單回報分支那一段，其餘與上一版一字不差；回復檔逐字＝上一版；權限不放寬、不動資料', () => {
  assert.equal(fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.startsWith('20261214500000_')).length, 1, '版本號沒撞')
  const prev = squash(grab(PREV_MIG, WRITER))
  assert.equal(prev.split(OLD).length - 1, 1, '上一版有那一段')
  assert.equal(squash(grab(MIG, WRITER)), prev.replace(OLD, NEW))
  assert.equal(squash(grab(DOWN, WRITER)), prev)
  for (const sql of [MIG, DOWN]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.match(sql, /revoke all on function relay\.node_platform_write\(text, text, text, boolean, boolean, boolean\) from public, anon, authenticated;/)
    assert.doesNotMatch(sql, /grant |drop |truncate|alter table|create table|delete from|^\s*--/im)
  }
})

let PGlite = null
PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 pglite'

async function boot(extra = []) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, status text default 'active', platform text, launch_closed_reason text, owner_user uuid,
      constraint nodes_platform_check check (platform is null or platform in ('linux', 'windows', 'macos', 'android', 'ios')),
      constraint nodes_launch_closed_reason_check check (launch_closed_reason is null or (char_length(launch_closed_reason) between 1 and 120 and launch_closed_reason !~ '[[:cntrl:]]')));
    create table relay.account_events(id bigint generated always as identity primary key, user_id uuid, event text, node text, detail jsonb);
    create table relay.check_log(node text);
    create function relay.new_device_check(p_node text) returns jsonb language plpgsql as $$
      begin insert into relay.check_log values (p_node); return jsonb_build_object('ok', true); end $$;
    insert into relay.nodes(id) values ('pc'), ('phone'), ('gone');
    update relay.nodes set status = 'left' where id = 'gone';`)
  await db.exec(grab(FIRST, 'create or replace function public.asn_relay_set_platform('))
  await db.exec(grab(REPLACE, 'create or replace function public.asn_relay_set_node_platform('))
  await db.exec(PREV_MIG)
  for (const sql of extra) await db.exec(sql)
  const one = async (t, a) => (await db.query(t, a)).rows[0].r
  return {
    db,
    setPlatform: (n, p, r) => one('select public.asn_relay_set_platform($1,$2,$3) r', [n, p, r]),
    setNodePlatform: (n, p) => one('select public.asn_relay_set_node_platform($1,$2) r', [n, p]),
    xmin: async id => (await db.query('select xmin::text x from relay.nodes where id = $1', [id])).rows[0].x,
    row: async id => (await db.query('select platform, launch_closed_reason from relay.nodes where id = $1', [id])).rows[0],
  }
}

test('實跑：套用這張之前，名單回報同樣的值再報一次仍會重寫那一列（前提，沒有它下面的測試證明不了什麼）', { skip }, async () => {
  const b = await boot()
  await b.setPlatform('pc', 'linux', '原因')
  const before = await b.xmin('pc')
  await b.setPlatform('pc', 'linux', '原因')
  assert.notEqual(await b.xmin('pc'), before)
})

test('實跑：名單回報同樣的平台與原因再報一次，不重寫那一列；任何一個變了才寫', { skip }, async () => {
  const b = await boot([MIG])
  assert.deepEqual(await b.setPlatform('pc', 'linux', '原因'), { ok: true })
  const x = await b.xmin('pc')
  assert.deepEqual(await b.setPlatform('pc', 'linux', '原因'), { ok: true })
  assert.deepEqual(await b.setPlatform('pc', 'linux', '  原因  '), { ok: true }, '整理後相同也算相同')
  assert.equal(await b.xmin('pc'), x, '值沒變不重寫')
  assert.deepEqual(await b.setPlatform('pc', 'windows', '原因'), { ok: true })
  assert.deepEqual(await b.row('pc'), { platform: 'windows', launch_closed_reason: '原因' })
  const y = await b.xmin('pc')
  assert.notEqual(y, x, '平台變了要寫')
  assert.deepEqual(await b.setPlatform('pc', 'windows', '換了原因'), { ok: true })
  assert.deepEqual(await b.row('pc'), { platform: 'windows', launch_closed_reason: '換了原因' })
  assert.notEqual(await b.xmin('pc'), y, '只有原因變了也要寫')
  await b.setPlatform('pc', 'windows', null)
  assert.deepEqual(await b.row('pc'), { platform: 'windows', launch_closed_reason: null }, '原因清空要寫')
  const z = await b.xmin('pc')
  await b.setPlatform('pc', 'windows', '   ')
  assert.equal(await b.xmin('pc'), z, '空白原因與空原因相同，不重寫')
})

test('實跑：節點不存在或已撤銷仍回 forbidden，也不寫任何東西；在線回報路徑行為不變', { skip }, async () => {
  const b = await boot([MIG])
  assert.deepEqual(await b.setPlatform('gone', 'linux', null), { error: 'forbidden' })
  assert.deepEqual(await b.setPlatform('nobody', 'linux', '原因'), { error: 'forbidden' })
  assert.deepEqual(await b.row('gone'), { platform: null, launch_closed_reason: null })
  assert.deepEqual(await b.setNodePlatform('nobody', 'linux'), { ok: true })
  assert.deepEqual(await b.setNodePlatform('gone', 'linux'), { ok: true })
  assert.equal((await b.row('gone')).platform, null)
  assert.deepEqual(await b.setNodePlatform('phone', 'beos'), { error: 'bad_request' })
  await b.setPlatform('pc', 'windows', '不開放')
  const x = await b.xmin('pc')
  assert.deepEqual(await b.setNodePlatform('pc', 'windows'), { ok: true })
  assert.equal(await b.xmin('pc'), x, '在線回報同樣的值本來就不重寫')
  assert.deepEqual(await b.setNodePlatform('pc', 'macos'), { ok: true })
  assert.deepEqual(await b.row('pc'), { platform: 'macos', launch_closed_reason: '不開放' })
})

test('實跑：名單回報不查新設備、在線回報只在平台由空變有值時查，與上一版相同', { skip }, async () => {
  const b = await boot([MIG])
  await b.setPlatform('pc', 'linux', null)
  await b.setPlatform('pc', 'linux', null)
  assert.deepEqual((await b.db.query('select node from relay.check_log')).rows, [])
  await b.setNodePlatform('phone', 'android')
  await b.setNodePlatform('phone', 'android')
  assert.deepEqual((await b.db.query('select node from relay.check_log')).rows.map(r => r.node), ['phone'])
})

test('實跑：回復檔換回上一版後，名單回報同樣的值又會重寫，其餘照舊可用', { skip }, async () => {
  const b = await boot([MIG, DOWN])
  await b.setPlatform('pc', 'linux', '原因')
  const x = await b.xmin('pc')
  await b.setPlatform('pc', 'linux', '原因')
  assert.notEqual(await b.xmin('pc'), x)
  assert.deepEqual(await b.setPlatform('gone', 'linux', null), { error: 'forbidden' })
})
