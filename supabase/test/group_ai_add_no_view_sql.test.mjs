import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224163100_group_ai_add_no_view.sql'
const PREV = '20261221960000_group_ai_add_view_only.sql'
const FN = 'public.asn_relay_group_ai_add'
const CUT = "  if exists (select 1 from relay.room_members rm where rm.room_id = p_room and rm.member = v_hk and rm.perm = 'view') then\n    return jsonb_build_object('error', 'view_only');\n  end if;\n"
const CLEAR = "update relay.room_members set perm = null where perm = 'view';\nupdate relay.person_invites set perm = null where perm = 'view';\n"
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).map(l => l.replace(/\s+--.*$/, '')).join('\n')
const fnOf = sql => {
  const i = sql.toLowerCase().indexOf(`create or replace function ${FN}(`)
  assert.ok(i >= 0, FN)
  const open = sql.indexOf('$function$', i)
  return code(sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length))
}

test('#6851 靜態：以最後一版為底只拿掉只看檢查、清兩張表的 view；回復檔換回上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(files.filter(f => f < F && new RegExp(`create or replace function\\s+${FN.replace('.', '\\.')}\\s*\\(`, 'i').test(readMigration(f))).at(-1), PREV)
  const before = fnOf(readMigration(PREV))
  assert.equal(before.split(CUT).length, 2, '上一版剛好有這一段')
  assert.equal(fnOf(mig), before.replace(CUT, ''))
  assert.equal(fnOf(down), before)
  assert.equal(mig.split(CLEAR).length, 2, '清資料只有這兩句')
  assert.doesNotMatch(mig.replace(CLEAR, ''), /^\s*update\s/im)
  assert.doesNotMatch(down, /^\s*update\s/im)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--/)
    assert.doesNotMatch(code(sql), /\bgrant\b|\brevoke\b|drop |truncate|alter table|create table|delete from/i)
  }
  assert.doesNotMatch(mig, /view_only/)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333', U4 = '44444444-4444-4444-4444-444444444444'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003', T4 = 'aaaaaaaa-0000-0000-0000-000000000004'
const PHN = 'phn7a1', W1 = 'wrk9b2', Q2 = 'oth3c4', Q3 = 'thr5d6', Q4 = 'fou7e8'
const hash = s => createHash('sha256').update(s).digest('hex')

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world(sql = mig) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y'), ('${U4}', 'd@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '邀請人'), ('${T2}', '${U2}', '案主'), ('${T3}', '${U3}', '同事'), ('${T4}', '${U4}', '後來的人');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${Q2}', '案主的手機', 'k3', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('${Q3}', '同事的電腦', 'k4', 'bell-q3', 'member', '${T3}', '${U3}', 'active', '電腦'),
      ('${Q4}', '後來的手機', 'k5', 'bell-q4', 'member', '${T4}', '${U4}', 'active', '手機');
    insert into relay.roster(node, name, engine, seen_at) values
      ('${W1}', 'p01', 'claude', now()), ('${Q2}', '助理', 'claude', now()), ('${Q3}', '助理', 'claude', now()), ('${Q4}', '助理', 'claude', now());`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  assert.ok(g.id, JSON.stringify(g))
  const invite = async (c, perm, consent = null) => assert.ok((await rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: PHN, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
    p_invitee: null, p_perm: perm, p_ai_note: null, p_consent_version: consent,
  })).id)
  const accept = async (user, node, c) => assert.ok((await rpc('asn_relay_group_invite_accept', { p_user: user, p_node: node, p_code_hash: hash(c) })).room_id)
  await invite('viewer', 'view')
  await accept(U2, Q2, 'viewer')
  await invite('asker', 'ask', '2993-v9')
  await accept(U3, Q3, 'asker')
  await invite('pending', 'view')
  if (sql) await db.exec(sql)
  const add = (user, node, keys) => rpc('asn_relay_group_ai_add', { p_user: user, p_node: node, p_room: g.id, p_keys: keys })
  const perms = async table => (await db.query(`select perm, count(*)::int n from relay.${table} where perm is not null group by perm order by perm`)).rows
  const permOf = async user => (await db.query('select perm from relay.room_members where room_id = $1 and member = $2', [g.id, `~u:${user}`])).rows[0].perm
  const state = async () => (await db.query(`select
    (select count(*)::int from relay.room_members where room_id = $1 and left_at is null) members,
    (select count(*)::int from relay.room_messages where room_id = $1) messages`, [g.id])).rows[0]
  return { db, g, rpc, invite, accept, add, perms, permOf, state }
}

test('#6851 實跑：以前記成只看的成員帶得進自己的 AI；兩張表都沒有 view，能問的不動', { skip }, async () => {
  const w = await world()
  assert.equal(await w.permOf(U2), null)
  assert.deepEqual(await w.perms('room_members'), [{ perm: 'ask', n: 1 }])
  assert.deepEqual(await w.perms('person_invites'), [{ perm: 'ask', n: 1 }])
  assert.equal(await w.permOf(U3), 'ask')
  const r = await w.add(U2, Q2, [`${Q2}~助理`])
  assert.equal(r.added, 1, JSON.stringify(r))
  assert.equal((await w.add(U3, Q3, [`${Q3}~助理`])).added, 1)
})

test('#6851 實跑：套完之後舊 Edge 再記成只看的新成員，也帶得進自己的 AI', { skip }, async () => {
  const w = await world()
  await w.invite('late', 'view')
  await w.accept(U4, Q4, 'late')
  assert.equal(await w.permOf(U4), 'view')
  const r = await w.add(U4, Q4, [`${Q4}~助理`])
  assert.equal(r.added, 1, JSON.stringify(r))
})

test('#6851 實跑：不是自己的 AI、不是成員、人數滿了仍被擋，一位都不寫入', { skip }, async () => {
  const w = await world()
  const before = await w.state()
  assert.deepEqual(await w.add(U2, Q2, [`${Q3}~助理`]), { error: 'bad_member', member: `${Q3}~助理` })
  assert.deepEqual(await w.add(U4, Q4, [`${Q4}~助理`]), { error: 'not_member' })
  await w.db.query('update relay.rooms set member_cap = $2 where id = $1', [w.g.id, before.members])
  assert.deepEqual(await w.add(U2, Q2, [`${Q2}~助理`]), { error: 'member_limit' })
  assert.deepEqual(await w.state(), before)
})

test('#6851 還原驗證：沒套這張時，記成只看的成員帶 AI 回 view_only、兩張表都還有 view', { skip }, async () => {
  const w = await world('')
  assert.deepEqual(await w.add(U2, Q2, [`${Q2}~助理`]), { error: 'view_only' })
  assert.deepEqual(await w.perms('room_members'), [{ perm: 'ask', n: 1 }, { perm: 'view', n: 1 }])
  assert.deepEqual(await w.perms('person_invites'), [{ perm: 'ask', n: 1 }, { perm: 'view', n: 2 }])
})

test('#6851 回復檔實跑：套上再回復，記成只看的成員帶 AI 又回 view_only', { skip }, async () => {
  const w = await world(mig + '\n' + down)
  await w.invite('late', 'view')
  await w.accept(U4, Q4, 'late')
  assert.deepEqual(await w.add(U4, Q4, [`${Q4}~助理`]), { error: 'view_only' })
  assert.equal(await w.permOf(U2), null, '回復檔只換回函式，清掉的資料不還原')
})
