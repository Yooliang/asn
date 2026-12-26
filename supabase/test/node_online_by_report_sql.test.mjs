import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd } from './_pglite_close.mjs'
import { boot, one, rows, files, read, skip, T1, U1, PC, PC2 } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20261214400000_node_online_by_report.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const squash = s => code(s).replace(/\s+/g, ' ').trim().toLowerCase()
const body = (sql, qname) => {
  const low = sql.toLowerCase()
  const s = low.indexOf(`create or replace function ${qname}(`)
  assert.ok(s >= 0, qname)
  return sql.slice(s, low.indexOf('$function$;', low.indexOf('$function$', s) + 5) + 11)
}

const LIST = 'public.asn_relay_list'
const CLOUD = 'public.asn_cloud_node_list'
const ROOM = 'relay.room_member_presence'
const NODE = 'relay.node_online'
const PREV = {
  [LIST]: '20261214210000_list_name_match_narrow.sql',
  [CLOUD]: '20261123120000_online_window.sql',
  [ROOM]: '20261123120000_online_window.sql',
  [NODE]: '20261208190000_node_online_rule.sql',
}
const SWAP = {
  [LIST]: [[
    "'online', coalesce(n.last_seen_at > now() - relay.online_window(), false), 'presence', case when n.last_seen_at > now() - relay.online_window() then 'live'",
    "'online', relay.node_online(n.id), 'presence', case when relay.node_online(n.id) then 'live'",
  ]],
  [CLOUD]: [[
    "'online', coalesce(n.last_seen_at > now() - relay.online_window(), false)) order by n.created_at",
    "'online', relay.node_online(n.id)) order by n.created_at",
  ]],
  [ROOM]: [[
    "jsonb_build_object('online', coalesce(n.last_seen_at > now() - relay.online_window(), false), 'engine', case when n.kind in",
    "jsonb_build_object('online', coalesce(relay.node_online(n.id), false), 'engine', case when n.kind in",
  ]],
}
const swapped = (prev, pairs) => pairs.reduce((s, [a, b]) => {
  const x = a.toLowerCase()
  assert.equal(s.split(x).length - 1, 1, `上一版應剛好有一處：${a}`)
  return s.split(x).join(b.toLowerCase())
}, prev)

test('靜態：版本號沒撞且最大；四支函式上一版是誰；只換判斷在線的那幾行；回復檔逐字＝上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261214400000_')).length, 1, '版本號沒撞')
  assert.ok(F > files.filter(f => f < F).at(-1), '版本號比之前的都大')
  for (const [fn, prev] of Object.entries(PREV)) {
    const defines = files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function ${fn}(`))
    assert.equal(defines.at(-1), prev, `${fn} 本張之前最後一次定義`)
    assert.equal(squash(body(down, fn)), squash(body(read(prev), fn)), `${fn} 回復檔逐字＝上一版`)
    if (fn !== NODE) assert.equal(squash(body(mig, fn)), swapped(squash(body(read(prev), fn)), SWAP[fn]), `${fn} 只換在線判斷`)
  }
  assert.doesNotMatch(squash(body(mig, NODE)), /\bn\.last_seen_at\b.*\bn\.last_seen_at\b/)
  assert.match(squash(body(mig, NODE)), /from relay\.nodes n where n\.id = p_node/)
})

test('靜態：權限照抄上一版、不放寬；不動資料；asn_relay_inbox_watch 本體沒重寫、只加說明', () => {
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(code(sql), /drop |truncate|alter table|create table|delete from|update relay|insert into|grant [^;]*to (anon|authenticated|public)/i)
    for (const sig of ['relay.node_online(text)', 'public.asn_relay_list(uuid, boolean)', 'public.asn_cloud_node_list(uuid)', 'relay.room_member_presence(text)']) {
      assert.ok(code(sql).includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    }
    for (const sig of ['relay.node_online(text)', 'public.asn_relay_list(uuid, boolean)', 'public.asn_cloud_node_list(uuid)']) {
      assert.ok(code(sql).includes(`grant execute on function ${sig} to service_role;`), sig)
    }
    assert.doesNotMatch(code(sql), /grant execute on function relay\.room_member_presence/)
    assert.doesNotMatch(code(sql).toLowerCase(), /create or replace function public\.asn_relay_inbox_watch/)
  }
  const defines = files.filter(f => read(f).toLowerCase().includes('create or replace function public.asn_relay_inbox_watch('))
  assert.equal(defines.filter(f => f < F).at(-1), '20261124100000_unnamed_device_label.sql')
  for (const f of defines.filter(f => f > F)) {
    assert.match(body(read(f), 'public.asn_relay_inbox_watch'), /\bn\.last_seen_at\b/, `${f} 照舊用 last_seen_at 判在線`)
    assert.doesNotMatch(code(read(f)), /comment on function public\.asn_relay_inbox_watch|drop function[^;]*asn_relay_inbox_watch/, `${f} 說明留著`)
  }
  assert.match(code(mig), /comment on function public\.asn_relay_inbox_watch\(boolean\) is '刻意用 last_seen_at 判在線：[^']*名單回報也會刷新 last_seen_at[^']*';/)
  assert.match(code(down), /comment on function public\.asn_relay_inbox_watch\(boolean\) is null;/)
})

const ago = s => `now() - interval '${s} seconds'`
async function seeded(include = f => f <= F) {
  const d = await boot(include)
  await d.exec(`update relay.nodes set created_via = 'cloud-invite' where id = '${PC}'`)
  return d
}
async function arrange(d, { seen = null, presence = null, roster = null, other = false }) {
  await d.exec(`delete from relay.asn_presence; delete from relay.roster;`)
  await d.exec(`update relay.nodes set last_seen_at = ${seen === null ? 'null' : ago(seen)} where id = '${PC}'`)
  if (presence !== null) await d.exec(`insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('${PC}', 'ASN', '0.3.0', 'online', ${ago(presence)})`)
  if (roster !== null) await d.exec(`insert into relay.roster(node, name, engine, seen_at) values ('${PC}', '視窗', 'claude', ${ago(roster)})`)
  if (other) await d.exec(`insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('${PC2}', 'ASN', '0.3.0', 'online', now())`)
}
async function probe(d) {
  const m = (await one(d, 'public.asn_relay_list($1::uuid)', [T1])).find(x => x.id === PC)
  const c = (await one(d, 'public.asn_cloud_node_list($1::uuid)', [U1])).find(x => x.id === PC)
  return {
    fn: await one(d, 'relay.node_online($1)', [PC]),
    list: m.online, presence: m.presence, lastSeen: m.last_seen_at,
    cloud: c.online,
    room: (await one(d, 'relay.room_member_presence($1)', [PC])).online,
  }
}
const same = (p, online, presence) => {
  assert.deepEqual([p.fn, p.list, p.cloud, p.room], [online, online, online, online])
  assert.equal(p.presence, presence)
}

const CASES = [
  ['①只有 last_seen_at 新鮮、兩張表都沒有紀錄（指令列專用或網頁）', { seen: 1 }, true, 'live'],
  ['②沒有名單權限的雲端代理：只有 last_seen_at 新鮮', { seen: 30 }, true, 'live'],
  ['③在線回報新鮮', { presence: 1 }, true, 'live'],
  ['③名單回報新鮮', { roster: 1 }, true, 'live'],
  ['③在線回報過期、名單新鮮', { presence: 600, roster: 1, seen: 600 }, true, 'live'],
  ['④在線回報有過但過期、只剩 last_seen_at 新鮮', { presence: 600, seen: 1 }, false, 'recent'],
  ['④名單回報有過但過期、只剩 last_seen_at 新鮮', { roster: 600, seen: 1 }, false, 'recent'],
  ['④兩張表都有過但過期、只剩 last_seen_at 新鮮', { presence: 600, roster: 600, seen: 1 }, false, 'recent'],
  ['⑤兩張表都過期且 last_seen_at 也過期', { presence: 600, roster: 600, seen: 600 }, false, 'recent'],
  ['⑤兩張表都過期、last_seen_at 超過一天', { presence: 600, roster: 600, seen: 90000 }, false, 'idle'],
  ['⑤沒有任何紀錄、last_seen_at 過期', { seen: 600 }, false, 'recent'],
  ['⑤沒有任何紀錄、last_seen_at 超過一天', { seen: 90000 }, false, 'idle'],
  ['⑤什麼都沒有', {}, false, 'idle'],
  ['只看這一台：別台有新鮮回報、這台只有 last_seen_at', { seen: 1, other: true }, true, 'live'],
]

test('前提：上一版（本張之前）對①是離線、對④是在線——新舊規則真的不同，反向斷言才有意義', { skip }, async () => {
  const d = await seeded(f => f < F)
  await arrange(d, { seen: 1 })
  assert.equal(await one(d, 'relay.node_online($1)', [PC]), false, '舊規則：沒有任何回報就算離線')
  await arrange(d, { presence: 600, seen: 1 })
  assert.equal(await one(d, 'relay.node_online($1)', [PC]), false)
  assert.equal((await probe(d)).list, true, '舊的名單讀端：只看 last_seen_at，有回報過期也算在線')
})

test('實跑：node_online 與名單、雲端代理清單、房間成員四個讀端同一條規則', { skip }, async () => {
  const d = await seeded()
  await arrange(d, { seen: 1 })
  assert.equal(await one(d, 'relay.node_online($1)', [PC]), true, '本張規則：只有 last_seen_at 新鮮、沒有任何回報＝在線')
  await arrange(d, { presence: 600, seen: 1 })
  assert.equal(await one(d, 'relay.node_online($1)', [PC]), false, '本張規則：有過回報但過期＝離線，不看 last_seen_at')
  for (const [title, state, online, presence] of CASES) {
    await arrange(d, state)
    const p = await probe(d)
    try { same(p, online, presence) } catch (e) { e.message = `${title}：${JSON.stringify(p)}\n${e.message}`; throw e }
  }
})

test('實跑：名單輸出的 last_seen_at 欄位不變（只顯示最後上線時間）', { skip }, async () => {
  const d = await seeded()
  await arrange(d, { presence: 600, seen: 1 })
  const p = await probe(d)
  assert.equal(p.list, false)
  assert.ok(p.lastSeen, '離線但 last_seen_at 照舊輸出')
  await arrange(d, { presence: 600 })
  assert.equal((await probe(d)).lastSeen, null)
})

test('實跑：不存在的節點與空值都是離線，不是 null', { skip }, async () => {
  const d = await seeded()
  assert.equal(await one(d, `relay.node_online('不存在')`), false)
  assert.equal(await one(d, `relay.node_online(null)`), false)
  assert.equal((await one(d, `relay.room_member_presence('不存在')`)).online, false)
})

test('實跑：門檻跟著 relay.online_window()', { skip }, async () => {
  const d = await seeded()
  await arrange(d, { presence: 600 })
  assert.equal(await one(d, 'relay.node_online($1)', [PC]), false)
  await d.exec(`create or replace function relay.online_window() returns interval language sql immutable set search_path to '' as $$ select interval '1 hour' $$`)
  assert.equal(await one(d, 'relay.node_online($1)', [PC]), true)
})

test('實跑：本體權限只給 service_role；room_member_presence 沒開給 service_role 以外', { skip }, async () => {
  const d = await seeded()
  const r = await rows(d, `select has_function_privilege('anon', 'relay.node_online(text)', 'execute') a,
    has_function_privilege('authenticated', 'relay.node_online(text)', 'execute') u,
    has_function_privilege('service_role', 'relay.node_online(text)', 'execute') s,
    has_function_privilege('anon', 'public.asn_relay_list(uuid, boolean)', 'execute') la,
    has_function_privilege('authenticated', 'public.asn_cloud_node_list(uuid)', 'execute') cu,
    has_function_privilege('authenticated', 'relay.room_member_presence(text)', 'execute') ru`)
  assert.deepEqual(r[0], { a: false, u: false, s: true, la: false, cu: false, ru: false })
})

test('實跑：asn_relay_inbox_watch 本體沒變，說明已寫入；回復檔把說明拿掉', { skip }, async () => {
  const d = await seeded()
  const def = async () => (await rows(d, `select pg_get_functiondef('public.asn_relay_inbox_watch(boolean)'::regprocedure) d`))[0].d
  const cmt = async () => (await rows(d, `select obj_description('public.asn_relay_inbox_watch(boolean)'::regprocedure, 'pg_proc') c`))[0].c
  const before = await boot(f => f < F)
  const prevDef = (await rows(before, `select pg_get_functiondef('public.asn_relay_inbox_watch(boolean)'::regprocedure) d`))[0].d
  assert.equal(await def(), prevDef)
  assert.match(await cmt(), /刻意用 last_seen_at 判在線/)
  await d.exec(down)
  assert.equal(await cmt(), null)
  assert.equal(await def(), prevDef)
})

test('實跑：回復檔套用後回到上一版行為（名單與雲端清單只看 last_seen_at）', { skip }, async () => {
  const d = await seeded()
  await d.exec(down)
  await arrange(d, { seen: 1 })
  assert.equal(await one(d, 'relay.node_online($1)', [PC]), false)
  assert.equal((await probe(d)).list, true)
  await arrange(d, { presence: 600, seen: 1 })
  const p = await probe(d)
  assert.deepEqual([p.list, p.cloud, p.room], [true, true, true])
})

const platform = async d => (await rows(d, `select xmin::text x, platform from relay.nodes where id = $1`, [PC]))[0]

test('實跑：在線回報（asn_relay_set_node_platform）同樣的平台值再報一次，不重寫那一列', { skip }, async () => {
  const d = await seeded()
  const a = await platform(d)
  assert.equal(a.platform, 'windows')
  assert.deepEqual(await one(d, `public.asn_relay_set_node_platform($1, 'windows')`, [PC]), { ok: true })
  assert.equal((await platform(d)).x, a.x, '值相同：xmin 不變＝沒有重寫')
  await one(d, `public.asn_relay_set_node_platform($1, 'linux')`, [PC])
  const b = await platform(d)
  assert.equal(b.platform, 'linux')
  assert.notEqual(b.x, a.x, '值不同：xmin 要變，證明 xmin 偵測得到重寫')
})

test.todo('名單回報（asn_relay_set_platform）同樣的平台值再報一次不重寫那一列：現行函式無條件 update relay.nodes（20261028120000_node_platform.sql），值相同仍會重寫；等 #3639 的版本進來再開')
