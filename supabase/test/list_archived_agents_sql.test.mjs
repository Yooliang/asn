// #2852 名單另外列出「已封存而且視窗已關」的夥伴：20261208200000_list_archived_agents.sql
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈；「套用前」＝只套檔名小於本張的檔。
import { closeAtEnd } from './_pglite_close.mjs'
import { boot, files, read, skip, T1, T2, PC, PC2, OTHER, P } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

closeAtEnd()
const F = '20261208200000_list_archived_agents.sql'
const PREV = '20261208180000_partner_archived_one.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const body = sql => {
  const s = sql.toLowerCase().indexOf('create or replace function public.asn_relay_list(')
  assert.ok(s >= 0)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const squash = s => code(s).replace(/\s+/g, ' ').trim().toLowerCase()

test('靜態：只多一欄 archived_agents，其餘與上一版一字不差；回復檔逐字＝上一版；不動資料與權限', () => {
  assert.equal(files.filter(f => f.startsWith('20261208200000_')).length, 1, '版本號沒撞')
  const defines = files.filter(f => f < F && read(f).toLowerCase().includes('create or replace function public.asn_relay_list('))
  assert.equal(defines.at(-1), PREV, 'asn_relay_list 本張之前最後一次定義')
  const now = squash(body(mig)), added = now.slice(now.indexOf("'archived_agents'"), now.indexOf("'asn', coalesce"))
  assert.equal(now.replace(added, ''), squash(body(read(PREV))))
  assert.equal(squash(body(down)), squash(body(read(PREV))))
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(code(sql), /drop |truncate|alter table|create table|delete from|update relay|insert into|grant [^;]*to (anon|authenticated|public)/i)
    assert.match(code(sql), /revoke all on function public\.asn_relay_list\(uuid, boolean\) from public, anon, authenticated;/)
    assert.match(code(sql), /grant execute on function public\.asn_relay_list\(uuid, boolean\) to service_role;/)
  }
})

const DAY = 86400e3
const ago = ms => new Date(Date.now() - ms).toISOString()
const partner = (db, n, name, { node = PC, tenant = T1, active = DAY } = {}) =>
  db.query(`insert into relay.partners(partner_id, tenant_id, node, current_name, engine, last_active_at, updated_at) values ($1, $2, $3, $4, 'claude', $5::timestamptz, $5::timestamptz)`,
    [P(n), tenant, node, name, ago(active)])
const archive = (db, key, name, { tenant = T1, node = PC } = {}) =>
  db.query(`insert into relay.partner_archives(tenant_id, key, node, name, archived_by) values ($1, $2, $3, $4, $3)`, [tenant, key, node, name])
const member = async (db, node = PC) => (await db.query(`select public.asn_relay_list($1::uuid) r`, [T1])).rows[0].r.find(m => m.id === node)
const namesOf = l => l.map(a => a.name).sort()
const roster = (db, agents, node = PC) => db.query(`select public.asn_relay_roster($1, $2::jsonb)`, [node, JSON.stringify(agents)])

test('實跑：已封存且已關的列在 archived_agents（帶編號、archived），不在 agents／offline_agents；名字被接走的用最後用過的名字', { skip }, async () => {
  const db = await boot(f => f <= F)
  await partner(db, 1, '關掉的'); await archive(db, P(1), '關掉的')
  await partner(db, 2, null); await archive(db, P(2), '封存時記的')      // 名字被下一任接走
  await db.query(`insert into relay.partner_names(partner_id, name, renamed_at) values ($1, '更早的', now() - interval '3 days'), ($1, '上一任', now() - interval '1 day')`, [P(2)])
  await partner(db, 3, '沒封存')
  await partner(db, 4, '舊鍵封的'); await archive(db, 'n:wrk9b2/舊鍵封的', '舊鍵封的')
  const m = await member(db)
  assert.deepEqual(namesOf(m.archived_agents), ['上一任', '關掉的', '舊鍵封的'].sort())
  for (const a of m.archived_agents) assert.deepEqual([a.archived, a.online, a.status, 'usage' in a], [true, false, 'offline', false])
  assert.deepEqual(m.archived_agents.map(a => a.partner_id).sort(), [P(1), P(2), P(4)])
  assert.deepEqual(namesOf(m.offline_agents), ['沒封存'])
  assert.deepEqual(m.agents, [])
})

test('實跑：超過 30 天、沒有任何名字、別台、別帳號的封存不列；名單裡還在的照舊由原欄位帶 archived', { skip }, async () => {
  const db = await boot(f => f <= F)
  await partner(db, 1, '太久', { active: 40 * DAY }); await archive(db, P(1), '太久')
  await partner(db, 2, null); await archive(db, P(2), '沒用過名字')        // 現名與舊名都沒有
  await partner(db, 3, '別帳號封的'); await archive(db, P(3), '別帳號封的', { tenant: T2, node: OTHER })
  await partner(db, 4, '別台的', { node: PC2 }); await archive(db, P(4), '別台的', { node: PC2 })
  await partner(db, 5, '開著的'); await roster(db, [{ name: '開著的', status: 'idle', engine: 'claude', partner_id: P(5) }]); await archive(db, P(5), '開著的')
  const m = await member(db)
  assert.deepEqual(m.archived_agents, [])
  assert.deepEqual(m.agents.map(a => [a.name, a.archived]), [['開著的', true]])
  assert.deepEqual(namesOf((await member(db, PC2)).archived_agents), ['別台的'])
})

test('實跑：已封存的上限和離線列的 50 位分開算，互不擠掉', { skip }, async () => {
  const db = await boot(f => f <= F)
  for (let i = 1; i <= 55; i++) { await partner(db, i, `封${String(i).padStart(2, '0')}`, { active: i * 3600e3 }); await archive(db, P(i), `封${i}`) }
  for (let i = 101; i <= 155; i++) await partner(db, i, `關${i}`, { active: i * 60e3 })
  const m = await member(db)
  assert.equal(m.archived_agents.length, 50)
  assert.equal(m.offline_agents.length, 50)
  const kept = namesOf(m.archived_agents)
  assert.ok(kept.includes('封50') && !kept.includes('封51'), '留最近的 50 位')
})

test('實跑：套回復檔後沒有 archived_agents，其他欄位照舊', { skip }, async () => {
  const db = await boot(f => f <= F)
  await partner(db, 1, '關掉的'); await archive(db, P(1), '關掉的'); await partner(db, 2, '沒封存')
  const before = await member(db)
  await db.exec(down)
  const after = await member(db)
  assert.equal('archived_agents' in after, false)
  assert.deepEqual(after.offline_agents, before.offline_agents)
  assert.deepEqual(after.archived_keys, before.archived_keys)
})
