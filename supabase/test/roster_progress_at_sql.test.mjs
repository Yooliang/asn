import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224475000_roster_progress_at.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const fnOf = (sql, head) => {
  const i = sql.toLowerCase().indexOf(`create or replace function ${head}(`)
  assert.ok(i >= 0, head)
  return sql.slice(i, sql.indexOf('$function$;', sql.indexOf('$function$', i) + 10) + '$function$;'.length)
}
const prevFn = head => fnOf(readMigration(files.filter(f => f < F && readMigration(f).toLowerCase().includes(`create or replace function ${head}(`)).pop()), head)
const ROSTER = 'public.asn_relay_roster', LIST = 'public.asn_relay_list'
const SOURCE_END = "then a.v->>'state_source' end\n"
const LIST_OLD = "'state_source', r.state_source,"

test('#7006 靜態：只加一欄；兩支函式只多存、多帶最近進度時間，其他逐字沿用上一版；回復檔逐字換回上一版並拿掉欄位', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 15))).length, 1)
  assert.match(mig, /^alter table relay\.roster add column if not exists progress_at bigint;$/m)
  const roster = prevFn(ROSTER)
  const was = roster.split('\n'), now = fnOf(mig, ROSTER).split('\n')
  const added = now.filter(l => !was.includes(l)), dropped = was.filter(l => !now.includes(l))
  assert.deepEqual(dropped.map(l => l.trim().slice(0, 40)), ['insert into relay.roster (node, name, st', `case when a.v->>'state_source' in ('clau`])
  assert.equal(added.length, dropped.length + 3)
  assert.ok(roster.includes(SOURCE_END))
  assert.ok(added.some(l => l === dropped[0].replace('state_source)', 'state_source, progress_at)')) && added.includes(`${dropped[1]},`))
  const list = prevFn(LIST)
  assert.equal(list.split(LIST_OLD).length - 1, 2)
  assert.equal(fnOf(mig, LIST), list.split(LIST_OLD).join(`${LIST_OLD} 'progress_at', r.progress_at,`))
  assert.equal(fnOf(down, ROSTER), roster)
  assert.equal(fnOf(down, LIST), list)
  assert.ok(down.indexOf('alter table relay.roster drop column if exists progress_at;') > down.lastIndexOf('$function$;'))
  for (const sql of [mig, down]) {
    for (const sig of ['public.asn_relay_roster(text, jsonb)', 'public.asn_relay_list(uuid, boolean)']) {
      assert.ok(sql.includes(`revoke all on function ${sig} from public, anon, authenticated;\ngrant execute on function ${sig} to service_role;`), sig)
    }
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
const stored = async db => Object.fromEntries((await db.query('select name, progress_at::float8 at from relay.roster where node = $1', [PC])).rows.map(r => [r.name, r.at]))
const member = async db => (await one(db, 'public.asn_relay_list($1::uuid)', [T1])).find(m => m.id === PC)
const byName = list => Object.fromEntries(list.map(a => [a.name, a]))
const hasColumn = async db => (await db.query("select count(*)::int n from information_schema.columns where table_schema = 'relay' and table_name = 'roster' and column_name = 'progress_at'")).rows[0].n === 1
const SINCE = Date.now() - 11 * 60_000
const STUCK = { name: '寫程式', status: 'busy', engine: 'claude', partner_id: PID, state_source: 'claude-plugin', progress_at: SINCE }

test('#7006 實跑：停滯的條目存下時間、名單帶回同一個數字；沒停滯的是空值', { skip }, async () => {
  const db = await world()
  const { progress_at, ...busy } = STUCK
  assert.equal((await roster(db, [STUCK, { ...busy, name: '另一位', partner_id: 'p_' + 'ab'.repeat(10) }])).count, 2)
  const agents = byName((await member(db)).agents)
  assert.equal(agents[STUCK.name].progress_at, SINCE)
  assert.equal(typeof agents[STUCK.name].progress_at, 'number')
  assert.equal(agents[STUCK.name].state_source, 'claude-plugin')
  assert.equal(agents['另一位'].progress_at, null)
  assert.equal((await roster(db, [busy])).count, 1)
  assert.equal(byName((await member(db)).agents)[STUCK.name].progress_at, null, '恢復之後不留舊時間')
})

test('#7006 實跑：不合理的時間一律存成空值，名單照常寫入', { skip }, async () => {
  const db = await world()
  const bad = [String(SINCE), 0, -5, SINCE + 0.5, Date.now() + 60 * 60_000, 1e30, true, null, {}, [SINCE]]
  const agents = bad.map((v, i) => ({ name: `視窗${i}`, status: 'busy', engine: 'claude', progress_at: v }))
  assert.equal((await roster(db, agents)).count, bad.length)
  assert.deepEqual(await stored(db), Object.fromEntries(agents.map(a => [a.name, null])))
})

test('#7006 實跑：舊版電腦不帶這個欄位時照舊寫入，回傳值與名單其他欄位跟沒套這支時一樣', { skip }, async () => {
  const old = [{ name: '甲', status: 'idle', cwd_label: 'proj-a', engine: 'claude', partner_id: PID }, { name: '乙', status: 'busy', engine: 'codex', state_source: 'codex-app-server' }]
  const before = await world({ withNew: false })
  const after = await world()
  assert.deepEqual(await roster(after, old), await roster(before, old))
  const [a, b] = [await member(after), await member(before)]
  assert.deepEqual(a.agents.map(({ progress_at, ...rest }) => rest), b.agents)
  assert.deepEqual(a.agents.map(x => x.progress_at), [null, null])
})

test('#7006 實跑：過線與恢復不另外敲名單鈴（狀態與說明沒變）', { skip }, async () => {
  const db = await world()
  const { progress_at, ...busy } = STUCK
  await roster(db, [busy])
  for (const agents of [[STUCK], [busy]]) {
    const r = await roster(db, agents)
    assert.deepEqual([r.changed, r.bell_topics], [false, []])
  }
})

test('#7006 實跑：migration 重跑成功；套回復檔後欄位拿掉、狀態來源還在、新版電腦的名單照收；再套回來又存得下', { skip }, async () => {
  const db = await world()
  await roster(db, [STUCK])
  await db.exec(mig)
  assert.equal((await stored(db))[STUCK.name], SINCE)
  await db.exec(down)
  assert.equal(await hasColumn(db), false)
  assert.equal((await roster(db, [STUCK])).count, 1)
  const listed = byName((await member(db)).agents)[STUCK.name]
  assert.deepEqual(['progress_at' in listed, listed.state_source], [false, 'claude-plugin'])
  await db.exec(mig)
  await roster(db, [STUCK])
  assert.equal(byName((await member(db)).agents)[STUCK.name].progress_at, SINCE)
})
