import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { STUCK_SCREENS } from '../../app/ui/lib/launch/stuck-screens.mjs'
import { RAW_STATUS } from '../../app/ui/lib/partner/partner-status.mjs'

closeAtEnd()
const F = '20261230093000_roster_bell_stuck.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const NOT_A_SCREEN = ['unknown', 'blank', 'no_window', 'read_failed']
const LABELS = [...new Set(STUCK_SCREENS.filter(s => !NOT_A_SCREEN.includes(s.code)).map(s => s.label))]
const LIVE_CARRIES = ['online', 'busy', 'away', 'unknown']
const HELD = Object.keys(RAW_STATUS).filter(s => !LIVE_CARRIES.includes(RAW_STATUS[s].to))
const labelOf = code => STUCK_SCREENS.find(s => s.code === code).label
const ROSTER = 'public.asn_relay_roster(text, jsonb)'

test('#9086 靜態：不整支重寫別張也在改的名單函式、不是要人工的 migration、沒有註釋', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 15))).length, 1)
  assert.doesNotMatch(mig, /create or replace function public\./)
  assert.deepEqual(destructiveParts(mig), [])
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--|\/\*/)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

const SIG = 'relay.roster_stuck_mark(text, text)'

async function world({ withNew = true, split = false } = {}) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (withNew) await db.exec(mig)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '甲');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster, last_seen_at) values
      ('pc1', '家用', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true, now()),
      ('pc2', '公司', 'k2', 'bell-pc2', 'member', '${T1}', '${U1}', 'active', '電腦', 'linux', true, now()),
      ('ph1', '手機', 'k3', 'bell-ph1', 'member', '${T1}', '${U1}', 'active', '手機', 'android', false, now());`)
  if (split) await db.exec(`update relay.roster_bell_conf set status_skip_ready = true; update relay.nodes set presence_ready_at = now() where id in ('pc2', 'ph1')`)
  return db
}
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const post = async (db, status, detail) => {
  const r = await one(db, 'public.asn_relay_roster($1, $2::jsonb)', ['pc1', JSON.stringify([{ name: '小幫手', status, engine: 'claude', ...(detail ? { detail } : {}) }])])
  return { ...r, bell_topics: [...r.bell_topics].sort() }
}
const flush = async db => [...(await one(db, 'public.asn_relay_roster_bell_flush($1)', ['pc1'])).bell_topics].sort()
const quiet = db => db.exec(`update relay.roster_bells set rung_at = null, pending_nodes = '{}', pending_structural = false`)
const elapse = db => db.exec(`update relay.roster_bells set rung_at = rung_at - interval '31 seconds'`)
const ALL = ['bell-pc2', 'bell-ph1']

for (const split of [false, true]) {
  const when = split ? '分流開著、別台都支援' : '分流關著'
  test(`#9086 實跑（pglite）：${when}，忙閒不變，停住、換一種畫面、恢復都敲`, { skip }, async () => {
    const db = await world({ split })
    await post(db, 'busy')
    for (const detail of [labelOf('permission'), labelOf('usage_limit'), labelOf('login'), null]) {
      await quiet(db)
      assert.deepEqual((await post(db, 'busy', detail)).bell_topics, ALL, detail ?? '恢復')
      await quiet(db)
      const same = await post(db, 'busy', detail)
      assert.deepEqual([same.bell_topics, same.changed], [[], false], '同樣內容再報不敲')
    }
  })

  test(`#9086 實跑（pglite）：${when}，其他說明變了照舊不敲`, { skip }, async () => {
    const db = await world({ split })
    await post(db, 'busy', '背景工作 1 件')
    for (const detail of ['背景工作 2 件', '排程等待中', `${labelOf('permission')}的附註`, null]) {
      await quiet(db)
      const r = await post(db, 'busy', detail)
      assert.deepEqual([r.bell_topics, r.changed], [[], true], detail ?? '說明拿掉')
    }
  })
}

test('#9086 實跑（pglite）：分流開著，只有忙閒變照舊不敲支援的台', { skip }, async () => {
  const db = await world({ split: true })
  await post(db, 'idle')
  await quiet(db)
  assert.deepEqual((await post(db, 'busy')).bell_topics, [])
  await post(db, 'busy', labelOf('permission'))
  await quiet(db)
  assert.deepEqual((await post(db, 'idle', labelOf('permission'))).bell_topics, [], '停住的畫面沒變，只有忙閒變')
})

test('#9086 實跑（pglite）：30 秒內停住又恢復只敲一次，最後一次補敲；分流開著補敲也敲全部', { skip }, async () => {
  for (const split of [false, true]) {
    const db = await world({ split })
    await post(db, 'busy')
    await quiet(db)
    assert.deepEqual((await post(db, 'busy', labelOf('permission'))).bell_topics, ALL)
    const back = await post(db, 'busy')
    assert.deepEqual(back.bell_topics, [])
    assert.ok(back.bell_due_ms > 0 && back.bell_due_ms <= 30000)
    await elapse(db)
    assert.deepEqual(await flush(db), ALL)
    assert.deepEqual(await flush(db), [])
    await db.close()
  }
})

for (const split of [false, true]) {
  test(`#9086 實跑（pglite）：${split ? '分流開著、別台都支援' : '分流關著'}，沒有畫面說明的廠牌靠狀態認：停住和恢復都敲`, { skip }, async () => {
    const db = await world({ split })
    await post(db, 'busy')
    for (const status of [...HELD, 'busy']) {
      await quiet(db)
      assert.deepEqual((await post(db, status)).bell_topics, ALL, status)
    }
  })
}

test('#9086 實跑（pglite）：現行的資料庫認得的停住畫面跟電腦端那份逐字相同，狀態跟畫面的對照表相同，多一個少一個都不行', { skip }, async () => {
  assert.ok(LABELS.every(l => l === l.trim() && [...l].length <= 80), '名單存說明時會去頭尾空白、最多留 80 字，超過就比不到')
  const db = await world()
  for (const f of files.filter(f => f > F)) await db.exec(runnable(readMigration(f)))
  const src = (await db.query('select prosrc r from pg_proc where oid = $1::regprocedure', [SIG])).rows[0].r
  const listed = [...src.matchAll(/'([^']*)'/g)].map(m => m[1]).filter(Boolean)
  assert.deepEqual(listed.sort(), [...HELD, ...LABELS].sort())
  const mark = (status, detail) => one(db, 'relay.roster_stuck_mark($1, $2)', [status, detail])
  for (const label of LABELS) assert.equal(await mark('busy', label), label)
  for (const status of HELD) assert.equal(await mark(status, null), status)
  assert.notEqual(await mark('quota', LABELS[0]), await mark('busy', LABELS[0]), '說明沒變、狀態恢復了也要分得出來')
  for (const [s, d] of [[null, null], ['busy', ''], ['idle', '背景工作中'], ['waiting', null], ...STUCK_SCREENS.filter(x => NOT_A_SCREEN.includes(x.code)).map(x => ['idle', x.label])]) assert.equal(await mark(s, d), '')
  for (const role of ['anon', 'authenticated']) assert.equal(await one(db, `has_function_privilege('${role}', '${SIG}', 'execute')`), false, role)
})

test('#9086 實跑（pglite）：名單函式權限不變、再套一次不變；內容和預期不同就整支退回；回復檔逐字換回', { skip }, async () => {
  const db = await world({ withNew: false })
  const def = () => one(db, 'pg_get_functiondef($1::regprocedure)', [ROSTER])
  const acl = async () => (await db.query('select proacl::text r from pg_proc where oid = $1::regprocedure', [ROSTER])).rows[0].r
  const [was, wasAcl] = [await def(), await acl()]
  await db.exec(mig)
  const now = await def()
  assert.notEqual(now, was)
  assert.equal(await acl(), wasAcl)
  await db.exec(mig)
  assert.equal(await def(), now)
  await db.exec(down)
  assert.equal(await def(), was)
  assert.equal(await one(db, `to_regprocedure('${SIG}')::text`), null)
  await db.exec(was.replace(`jsonb_agg(r.name order by r.name)`, `jsonb_agg(r.name  order by r.name)`))
  await assert.rejects(() => db.exec(mig), /停住的畫面接不上去/)
  await db.exec('rollback')
  assert.equal(await one(db, `to_regprocedure('${SIG}')::text`), null, '接不上就什麼都不留')
})
