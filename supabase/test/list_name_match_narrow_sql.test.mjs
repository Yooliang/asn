import { closeAtEnd } from './_pglite_close.mjs'
import { boot, files, read, skip, T1, PC, P } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

closeAtEnd()
const F = '20261214210000_list_name_match_narrow.sql'
const PREV = '20261208200000_list_archived_agents.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const body = sql => {
  const s = sql.toLowerCase().indexOf('create or replace function public.asn_relay_list(')
  assert.ok(s >= 0)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const squash = s => code(s).replace(/\s+/g, ' ').trim().toLowerCase()
const OLD = 'or r.name = p.current_name))'
const NEW = 'or (r.partner_id is null and r.declared_partner_id is null and r.name = p.current_name)))'

test('靜態：只改兩處名字比對，其餘與上一版一字不差；回復檔逐字＝上一版；不動資料與權限', () => {
  assert.equal(files.filter(f => f.startsWith('20261214210000_')).length, 1, '版本號沒撞')
  assert.ok(F > files.filter(f => f < F).at(-1), '版本號比之前的都大')
  const defines = files.filter(f => f < F && read(f).toLowerCase().includes('create or replace function public.asn_relay_list('))
  assert.equal(defines.at(-1), PREV, 'asn_relay_list 本張之前最後一次定義')
  const prev = squash(body(read(PREV)))
  assert.equal(prev.split(OLD).length - 1, 2)
  assert.equal(squash(body(mig)), prev.split(OLD).join(NEW))
  assert.equal(squash(body(down)), prev)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(code(sql), /drop |truncate|alter table|create table|delete from|update relay|insert into|grant [^;]*to (anon|authenticated|public)/i)
    assert.match(code(sql), /revoke all on function public\.asn_relay_list\(uuid, boolean\) from public, anon, authenticated;/)
    assert.match(code(sql), /grant execute on function public\.asn_relay_list\(uuid, boolean\) to service_role;/)
  }
})

const DAY = 86400e3
const ago = ms => new Date(Date.now() - ms).toISOString()
const partner = (db, n, name) =>
  db.query(`insert into relay.partners(partner_id, tenant_id, node, current_name, engine, last_active_at, updated_at) values ($1, $2, $3, $4, 'claude', $5::timestamptz, $5::timestamptz)`,
    [P(n), T1, PC, name, ago(DAY)])
const archive = (db, n, name) =>
  db.query(`insert into relay.partner_archives(tenant_id, key, node, name, archived_by) values ($1, $2, $3, $4, $3)`, [T1, P(n), PC, name])
const row = async (db, name, { id = null, declared = null } = {}) => {
  await db.query(`insert into relay.roster(node, name, engine, seen_at) values ($1, $2, 'claude', now())`, [PC, name])
  await db.query(`update relay.roster set partner_id = $3, declared_partner_id = $4 where node = $1 and name = $2`, [PC, name, id, declared])
}
const member = async db => (await db.query(`select public.asn_relay_list($1::uuid) r`, [T1])).rows[0].r.find(m => m.id === PC)
const namesOf = l => l.map(a => a.name).sort()

async function world(include) {
  const db = await boot(include)
  const names = ['舊同名', '被佔名', '佔位者', '換過名', '申報同名', '封舊同名', '封被佔名', '封佔位者']
  for (const [i, name] of names.entries()) await partner(db, i + 1, name)
  await archive(db, 6, '封舊同名'); await archive(db, 7, '封被佔名')
  await row(db, '舊同名')
  await row(db, '被佔名', { id: P(3) })
  await row(db, '新名字', { id: P(4) })
  await row(db, '申報同名', { declared: P(5) })
  await row(db, '封舊同名')
  await row(db, '封被佔名', { id: P(8) })
  return db
}

test('實跑：沒有編號的舊列同名仍算在名單裡；有編號的列只認編號，名字相同的另一位不再被擋', { skip }, async () => {
  const db = await world(f => f <= F)
  const m = await member(db)
  const off = namesOf(m.offline_agents)
  assert.ok(!off.includes('舊同名'), '兩個編號都空、名字相同：還在名單裡，不列離線')
  assert.ok(off.includes('被佔名'), '同名的列帶著別人的編號：不擋這一位')
  assert.ok(!off.includes('換過名') && !off.includes('申報同名'), '編號對得上的照舊算在名單裡')
  const arc = namesOf(m.archived_agents)
  assert.ok(!arc.includes('封舊同名'), '封存那段：沒有編號的舊列同名仍算在名單裡')
  assert.ok(arc.includes('封被佔名'), '封存那段：同名的列帶著別人的編號，不擋這一位')
})

test('實跑：套回復檔後兩種同名都擋回去，和上一版一樣', { skip }, async () => {
  const db = await world(f => f <= F)
  await db.exec(down)
  const m = await member(db)
  assert.ok(!namesOf(m.offline_agents).includes('被佔名'))
  assert.ok(!namesOf(m.archived_agents).includes('封被佔名'))
})

test('實跑：上一版（套用前）就是會被同名的列擋掉，證明新舊行為真的不同', { skip }, async () => {
  const db = await world(f => f < F)
  const m = await member(db)
  assert.ok(!namesOf(m.offline_agents).includes('被佔名'))
  assert.ok(!namesOf(m.archived_agents).includes('封被佔名'))
})

test('實跑：列沒有夥伴編號、申報的編號是別位的，名字剛好和另一位相同：那一位仍算離線，不被名字擋掉；封存那段同樣', { skip }, async () => {
  const db = await boot(f => f <= F)
  await partner(db, 1, '被申報')
  await partner(db, 2, '同名的另一位')
  await partner(db, 3, '封存同名')
  await archive(db, 3, '封存同名')
  await row(db, '同名的另一位', { declared: P(1) })
  await row(db, '封存同名', { declared: P(1) })
  const m = await member(db)
  assert.ok(namesOf(m.offline_agents).includes('同名的另一位'), '申報了別位的編號：名字相同也不算它在名單裡')
  assert.ok(namesOf(m.archived_agents).includes('封存同名'), '封存那段：同上')
})

test('實跑：申報的編號就是這位自己的，名字不同也算在名單裡（不靠名字）', { skip }, async () => {
  const db = await boot(f => f <= F)
  await partner(db, 1, '申報自己')
  await row(db, '另一個名字', { declared: P(1) })
  const m = await member(db)
  assert.ok(!namesOf(m.offline_agents).includes('申報自己'))
})
