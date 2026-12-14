// #2161 第④塊：「這台電腦在不在線」收成 relay.node_online（20261208190000_node_online_rule.sql）
// 靜態：兩支函式與上一版只差指定的段落；回復檔本體逐字＝上一版。
// 實跑（pglite，沒裝就略過）：只有指令列活著→離線；只有在線回報、只有名單→在線；過期→離線；回復檔回到看節點 last_seen_at。
import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd } from './_pglite_close.mjs'
import { boot, one, rows, read, files, skip, PC, PC2, T1, U1, P, S } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20261208190000_node_online_rule.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PREV = { asn_relay_launchers: '20261126110000_launch_model.sql', asn_relay_partner_op: '20261208170000_reserved_name_fn.sql' }
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const body = (sql, name) => {
  const low = sql.toLowerCase()
  const s = low.indexOf(`create or replace function public.${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, low.indexOf('$function$;', low.indexOf('$function$', s) + 5) + 11)
}
/** 兩段文字掐頭去尾相同的行之後，剩下的就是改掉的段落 */
const changed = (a, b) => {
  const x = a.split('\n'), y = b.split('\n')
  let h = 0
  while (h < x.length && x[h] === y[h]) h++
  let t = 0
  while (t < x.length - h && x[x.length - 1 - t] === y[y.length - 1 - t]) t++
  return [x.slice(h, x.length - t).map(l => l.trim()), y.slice(h, y.length - t).map(l => l.trim())]
}

test('靜態：版本號沒撞；兩支函式與上一版只差在線判斷那一段', () => {
  assert.equal(files.filter(f => f.startsWith('20261208190000_')).length, 1)
  for (const [name, prev] of Object.entries(PREV)) {
    const defines = files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function public.${name}(`))
    assert.equal(defines.at(-1), prev, `${name} 本張之前最後一次定義`)
    assert.equal(body(down, name), body(read(prev), name), `${name} 回復檔逐字＝上一版`)
  }
  assert.deepEqual(changed(body(read(PREV.asn_relay_launchers), 'asn_relay_launchers'), body(mig, 'asn_relay_launchers')), [
    ["'online', coalesce(n.last_seen_at > now() - relay.online_window(), false)) order by n.id), '[]'::jsonb)"],
    ["'online', relay.node_online(n.id)) order by n.id), '[]'::jsonb)"],
  ])
  const [before, after] = changed(body(read(PREV.asn_relay_partner_op), 'asn_relay_partner_op'), body(mig, 'asn_relay_partner_op'))
  assert.equal(before.length, 4)
  assert.deepEqual(after, ['-- 那台電腦的 ASN 要在線（規則只在 relay.node_online），不然喚醒會卡到逾時', 'v_online := relay.node_online(p_node);'])
  assert.doesNotMatch(code(mig), /last_seen_at/)
  assert.ok(code(down).indexOf('drop function if exists relay.node_online(text);') > code(down).lastIndexOf('create or replace function'), '先換回兩支、最後才刪本體')
})

const PID = P(1)
async function seeded() {
  const d = await boot(f => f <= F)
  await d.exec(`
    update relay.nodes set launcher = '{"profiles":[{"id":"claude"}],"cwd_allow":["D:/w"]}'::jsonb where id = '${PC}';
    insert into relay.partners(partner_id, tenant_id, node, current_name, current_session, engine) values ('${PID}', '${T1}', '${PC}', '小悠', '${S(1)}', 'claude');`)
  return d
}
/** 清掉上一個情境，擺出這一個：節點心跳（指令列會更新的那一欄）、在線回報、名單回報各是幾分鐘前（null＝沒有） */
async function arrange(d, { seen = null, presence = null, roster = null }) {
  await d.exec(`delete from relay.asn_presence; delete from relay.roster; delete from relay.partner_ops;`)
  const ago = m => `now() - interval '${m} seconds'`
  await d.exec(`update relay.nodes set last_seen_at = ${seen === null ? 'null' : ago(seen)} where id = '${PC}'`)
  if (presence !== null) await d.exec(`insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('${PC}', 'ASN', '0.3.0', 'online', ${ago(presence)})`)
  // 名單上放的是同一台的另一個視窗：要喚醒的那一位是關著的
  if (roster !== null) await d.exec(`insert into relay.roster(node, name, engine, seen_at) values ('${PC}', '別的視窗', 'claude', ${ago(roster)})`)
}
const launcherOnline = async d => (await one(d, 'public.asn_relay_launchers($1, null, $2)', [PC, U1])).machines.find(m => m.node === PC).online
const wake = d => one(d, "public.asn_relay_partner_op($1, $2, $3, null, 'resume', null, null, null, $4)", [PC, U1, PC, PID])

const CASES = [
  ['只有指令列活著（只更新節點 last_seen_at）', { seen: 1 }, false],
  ['只有在線回報', { presence: 1 }, true],
  ['只有名單回報', { roster: 1 }, true],
  ['兩個回報都過期、指令列還活著', { seen: 1, presence: 600, roster: 600 }, false],
  ['在線回報過期、名單新鮮', { presence: 600, roster: 1 }, true],
  ['什麼都沒有', {}, false],
]

test('實跑：開新夥伴與管理鈕讀的 online、喚醒的後台擋，同一條規則', { skip }, async () => {
  const d = await seeded()
  for (const [title, state, online] of CASES) {
    await arrange(d, state)
    assert.equal(await launcherOnline(d), online, `launchers：${title}`)
    const r = await wake(d)
    if (online) assert.ok(r.id, `喚醒：${title} → ${JSON.stringify(r)}`)
    else assert.equal(r.error, 'device_offline', `喚醒：${title}`)
  }
})

test('實跑：門檻跟著 relay.online_window()', { skip }, async () => {
  const d = await seeded()
  await arrange(d, { presence: 600 })
  assert.equal(await launcherOnline(d), false)
  await d.exec(`create or replace function relay.online_window() returns interval language sql immutable set search_path to '' as $$ select interval '1 hour' $$`)
  assert.equal(await launcherOnline(d), true)
})

test('實跑：只看這一台——別台有回報、這台沒有，仍是離線', { skip }, async () => {
  const d = await seeded()
  // 兩種回報分開擺：任一段少了「這一台」的條件都要紅
  for (const insert of [
    `insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('${PC2}', 'ASN', '0.3.0', 'online', now())`,
    `insert into relay.roster(node, name, engine, seen_at) values ('${PC2}', '別台的視窗', 'claude', now())`,
  ]) {
    await arrange(d, {})
    await d.exec(insert)
    assert.equal(await launcherOnline(d), false, insert)
    assert.equal((await wake(d)).error, 'device_offline', insert)
  }
})

test('實跑：本體權限只給 service_role', { skip }, async () => {
  const d = await seeded()
  const r = await rows(d, `select has_function_privilege('anon', 'relay.node_online(text)', 'execute') a,
    has_function_privilege('authenticated', 'relay.node_online(text)', 'execute') u,
    has_function_privilege('service_role', 'relay.node_online(text)', 'execute') s`)
  assert.deepEqual(r[0], { a: false, u: false, s: true })
})

test('實跑：回復檔套用後回到上一版行為（看節點 last_seen_at），本體刪掉', { skip }, async () => {
  const d = await seeded()
  await d.exec(down)
  assert.deepEqual(await rows(d, `select proname from pg_proc where proname = 'node_online'`), [])
  await arrange(d, { seen: 1 })
  assert.equal(await launcherOnline(d), true)
  assert.ok((await wake(d)).id)
  await arrange(d, { presence: 1 })
  assert.equal(await launcherOnline(d), false)
  assert.equal((await wake(d)).error, 'device_offline')
})
