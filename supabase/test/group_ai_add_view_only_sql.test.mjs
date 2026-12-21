import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261221940000_group_ai_add_view_only.sql'
const PREV = '20261208234500_group_ai_add_all_or_none.sql'
const FN = 'public.asn_relay_group_ai_add'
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

test('#5719 靜態：以最後一版為底，只加只看檢查；回復檔換回上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(files.filter(f => f < F && new RegExp(`create or replace function\\s+${FN.replace('.', '\\.')}\\s*\\(`, 'i').test(readMigration(f))).at(-1), PREV)
  const before = fnOf(readMigration(PREV))
  const anchor = "  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;\n"
  assert.equal(before.split(anchor).length, 2)
  const want = before.replace(anchor, anchor +
    "  if exists (select 1 from relay.room_members rm where rm.room_id = p_room and rm.member = v_hk and rm.perm = 'view') then\n" +
    "    return jsonb_build_object('error', 'view_only');\n  end if;\n")
  assert.equal(fnOf(mig), want)
  assert.equal(fnOf(down), before)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--/)
    assert.doesNotMatch(code(sql), /\bgrant\b|\brevoke\b|drop |truncate|alter table|create table|delete from/i)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const PHN = 'phn7a1', W1 = 'wrk9b2', Q2 = 'oth3c4', Q3 = 'thr5d6'
const hash = s => createHash('sha256').update(s).digest('hex')

async function boot({ apply = true } = {}) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
  if (apply) await db.exec(mig)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '邀請人'), ('${T2}', '${U2}', '案主'), ('${T3}', '${U3}', '同事');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${Q2}', '案主的手機', 'k3', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('${Q3}', '同事的電腦', 'k4', 'bell-q3', 'member', '${T3}', '${U3}', 'active', '電腦');
    insert into relay.roster(node, name, engine, seen_at) values
      ('${W1}', 'p01', 'claude', now()), ('${Q2}', '助理', 'claude', now()), ('${Q3}', '助理', 'claude', now());`)
  return db
}
const rpc = async (db, fn, args) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}

async function world(opts) {
  const db = await boot(opts)
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  assert.ok(g.id, JSON.stringify(g))
  const invite = (c, extra) => rpc(db, 'asn_relay_group_invite_create', {
    p_user: U1, p_node: PHN, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
    p_invitee: null, p_perm: null, p_ai_note: null, p_consent_version: null, ...extra,
  })
  await invite('viewer', { p_perm: 'view' })
  assert.ok((await rpc(db, 'asn_relay_group_invite_accept', { p_user: U2, p_node: Q2, p_code_hash: hash('viewer') })).room_id)
  await invite('asker', { p_perm: 'ask', p_consent_version: '2993-v9' })
  assert.ok((await rpc(db, 'asn_relay_group_invite_accept', { p_user: U3, p_node: Q3, p_code_hash: hash('asker') })).room_id)
  const add = (user, node, key) => rpc(db, 'asn_relay_group_ai_add', { p_user: user, p_node: node, p_room: g.id, p_keys: [key] })
  const state = async () => (await db.query(`select
    (select count(*)::int from relay.room_members where room_id = $1 and left_at is null) members,
    (select count(*)::int from relay.room_messages where room_id = $1) messages`, [g.id])).rows[0]
  return { db, g, add, state }
}

test('#5719 實跑：只看的成員帶自己的 AI 進群組回 view_only，一位都不寫入、沒有系統訊息', { skip }, async () => {
  const w = await world()
  const before = await w.state()
  assert.deepEqual(await w.add(U2, Q2, `${Q2}~助理`), { error: 'view_only' })
  assert.deepEqual(await w.state(), before)
})

test('#5719 實跑：能問的成員與主持人照常帶自己的 AI 進群組', { skip }, async () => {
  const w = await world()
  assert.equal((await w.add(U3, Q3, `${Q3}~助理`)).added, 1)
  await w.db.query(`insert into relay.roster(node, name, engine, seen_at) values ('${W1}', 'p02', 'claude', now())`)
  assert.equal((await w.add(U1, PHN, `${W1}~p02`)).added, 1)
})

test('#5719 還原驗證：沒套本 migration 時，只看的成員帶得進來（拿掉檢查會紅）', { skip }, async () => {
  const w = await world({ apply: false })
  assert.equal((await w.add(U2, Q2, `${Q2}~助理`)).added, 1)
})

test('#5719 回復檔：套完再回復，只看的成員又帶得進來', { skip }, async () => {
  const w = await world()
  assert.deepEqual(await w.add(U2, Q2, `${Q2}~助理`), { error: 'view_only' })
  await w.db.exec(down)
  assert.equal((await w.add(U2, Q2, `${Q2}~助理`)).added, 1)
})
