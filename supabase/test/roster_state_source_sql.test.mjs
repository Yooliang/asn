import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { STATE_SOURCES, partnerStateOf, rosterEntryReport } from '../../app/ui/lib/partner/partner-state.mjs'

closeAtEnd()
const F = '20261229914000_roster_state_source.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const ROSTER = 'public.asn_relay_roster(text, jsonb)', LIST = 'public.asn_relay_list(uuid, boolean)'
const defOf = (db, sig) => one(db, 'pg_get_functiondef($1::regprocedure)', [sig])
const aclOf = async (db, sig) => (await db.query('select proacl::text r from pg_proc where oid = $1::regprocedure', [sig])).rows[0].r
const KEYS = Object.keys(STATE_SOURCES)
const PARTNER_END = "                then a.v->>'partner_id' end\n"
const LIST_OLD = "'hidden', r.hidden, 'elevated', r.elevated,"

test('#6339 靜態：只加一欄、不整支重寫別人也在改的函式、沒有註釋', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 15))).length, 1)
  assert.match(mig, /^alter table relay\.roster add column if not exists state_source text;$/m)
  assert.ok(down.indexOf('alter table relay.roster drop column if exists state_source;') > down.lastIndexOf('$list$;'))
  for (const sql of [mig, down]) {
    assert.doesNotMatch(sql, /create\s+or\s+replace\s+function/i)
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--|\/\*/)
  }
  assert.deepEqual(destructiveParts(mig), [])
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2'
const PID = 'p_' + 'c0de'.repeat(5)

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world({ withNew = true } = {}) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (withNew) await db.exec(mig)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster, last_seen_at) values
      ('${PC}', '家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true, now());`)
  return db
}
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const roster = (db, agents) => one(db, 'public.asn_relay_roster($1, $2::jsonb)', [PC, JSON.stringify(agents)])
const stored = async db => Object.fromEntries((await db.query('select name, state_source from relay.roster where node = $1', [PC])).rows.map(r => [r.name, r.state_source]))
const member = async db => (await one(db, 'public.asn_relay_list($1::uuid)', [T1])).find(m => m.id === PC)
const byName = list => Object.fromEntries(list.map(a => [a.name, a]))
const hasColumn = async db => (await db.query("select count(*)::int n from information_schema.columns where table_schema = 'relay' and table_name = 'roster' and column_name = 'state_source'")).rows[0].n === 1
const LEGAL = KEYS.map((k, i) => ({ name: `視窗${i}`, status: 'idle', engine: STATE_SOURCES[k].engine, state_source: k }))
const CODEX = { name: '寫程式', status: 'busy', engine: 'codex', partner_id: PID, state_source: 'codex-app-server' }

test('#6339 實跑：兩支函式只多存、多帶狀態來源，其他逐字沿用當下那一版；權限不變；回復檔逐字換回去', { skip }, async () => {
  const db = await world({ withNew: false })
  const [roster0, list0, acl0] = [await defOf(db, ROSTER), await defOf(db, LIST), [await aclOf(db, ROSTER), await aclOf(db, LIST)]]
  assert.equal(list0.split(LIST_OLD).length - 1, 2)
  await db.exec(mig)
  assert.equal(await defOf(db, ROSTER), roster0
    .replace('elevated, declared_partner_id)', 'elevated, declared_partner_id, state_source)')
    .replace(PARTNER_END, `${PARTNER_END.slice(0, -1)},\n           case when a.v->>'state_source' in (${KEYS.map(k => `'${k}'`).join(', ')}) then a.v->>'state_source' end\n`))
  assert.equal(await defOf(db, LIST), list0.split(LIST_OLD).join(`${LIST_OLD} 'state_source', r.state_source,`))
  assert.deepEqual([await aclOf(db, ROSTER), await aclOf(db, LIST)], acl0)
  await db.exec(down)
  assert.deepEqual([await defOf(db, ROSTER), await defOf(db, LIST)], [roster0, list0])
})

test('#6339 實跑：函式的內容跟預期不同時停下來報錯，不靜靜略過', { skip }, async () => {
  const db = await world({ withNew: false })
  await db.exec((await defOf(db, LIST)).replace(LIST_OLD, "'hidden', r.hidden,"))
  await assert.rejects(db.exec(mig), /asn_relay_list 的內容和預期不同/)
})

test('#6339 實跑：帶契約登記的來源就存下、名單帶回，前端拿名單條目算得出同一個來源與狀態', { skip }, async () => {
  const db = await world()
  assert.equal((await roster(db, [...LEGAL, CODEX])).count, KEYS.length + 1)
  assert.deepEqual(await stored(db), Object.fromEntries([...LEGAL, CODEX].map(a => [a.name, a.state_source])))
  const agents = byName((await member(db)).agents)
  for (const a of LEGAL) assert.equal(agents[a.name].state_source, a.state_source, a.name)
  const entry = agents[CODEX.name]
  assert.equal(entry.partner_id, PID)
  const s = partnerStateOf(rosterEntryReport(entry, true), Date.now())
  assert.deepEqual([s.source, s.engine, s.state], ['codex-app-server', 'codex', 'busy'])
})

test('#6339 實跑：不認得的值一律存成空值、不存原文，名單照常寫入，前端算出狀態不明', { skip }, async () => {
  const db = await world()
  const bad = ['not-a-source', 'Codex-App-Server', 'codex-app-server ', '__proto__', 'toString', '', 5, true, { x: 1 }, ['codex-app-server']]
  const agents = bad.map((v, i) => ({ name: `視窗${i}`, status: 'busy', engine: 'codex', state_source: v }))
  agents[0].partner_id = PID
  assert.equal((await roster(db, agents)).count, bad.length)
  assert.deepEqual(await stored(db), Object.fromEntries(agents.map(a => [a.name, null])))
  const listed = byName((await member(db)).agents)
  for (const a of agents) assert.equal(listed[a.name].state_source, null, a.name)
  const s = partnerStateOf(rosterEntryReport(listed['視窗0'], true), Date.now())
  assert.deepEqual([s.source, s.state], [null, 'unknown'])
})

test('#6339 實跑：舊版電腦不帶這個欄位時照舊寫入，回傳值與名單其他欄位跟沒套這支時一樣', { skip }, async () => {
  const old = [{ name: '甲', status: 'idle', cwd_label: 'proj-a', engine: 'claude', partner_id: PID }, { name: '乙', status: 'busy', engine: 'codex' }]
  const before = await world({ withNew: false })
  const after = await world()
  assert.deepEqual(await roster(after, old), await roster(before, old))
  assert.deepEqual(await stored(after), { 甲: null, 乙: null })
  const strip = list => list.map(({ state_source, ...rest }) => rest)
  const [a, b] = [await member(after), await member(before)]
  assert.deepEqual(a.agents.map(x => x.state_source), [null, null])
  assert.deepEqual(strip(a.agents), b.agents)
})

test('#6339 實跑：離線條目也帶出最後一次回報的來源', { skip }, async () => {
  const db = await world()
  await roster(db, [CODEX])
  await db.exec(`update relay.roster set seen_at = now() - interval '1 hour' where node = '${PC}'`)
  const m = await member(db)
  assert.equal(m.agents.length, 0)
  assert.equal(byName(m.offline_agents)[CODEX.name].state_source, 'codex-app-server')
})

test('#6339 實跑：migration 重跑成功；套回復檔後欄位拿掉、新版電腦的名單照收；再套回來又存得下', { skip }, async () => {
  const db = await world()
  await roster(db, [CODEX])
  await db.exec(mig)
  assert.equal((await stored(db))[CODEX.name], 'codex-app-server')
  await db.exec(down)
  assert.equal(await hasColumn(db), false)
  assert.equal((await roster(db, [CODEX])).count, 1)
  assert.equal('state_source' in byName((await member(db)).agents)[CODEX.name], false)
  await db.exec(mig)
  assert.equal(await hasColumn(db), true)
  await roster(db, [{ ...CODEX, state_source: 'acp-worker' }])
  assert.equal((await stored(db))[CODEX.name], 'acp-worker')
  assert.equal(byName((await member(db)).agents)[CODEX.name].state_source, 'acp-worker')
})
