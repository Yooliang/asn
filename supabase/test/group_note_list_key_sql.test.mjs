import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222500000_group_note_list_key.sql'
const PREV = '20261222120000_card_read.sql'
const FN = 'public.asn_relay_group_note_list'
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

test('#5992 靜態：以上一版為底，回的鍵改走 room_ext_key、不回原始成員鍵；回復檔換回上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(files.filter(f => f < F && new RegExp(`create or replace function\\s+${FN.replace('.', '\\.')}\\s*\\(`, 'i').test(readMigration(f))).at(-1), PREV)
  assert.equal(fnOf(down), fnOf(readMigration(PREV)))
  assert.match(fnOf(mig), /'key', relay\.room_ext_key\(p_room, m\.member, v_reader, v_rt\)/)
  assert.match(fnOf(mig), /'cards', coalesce\(/)
  assert.doesNotMatch(fnOf(mig), /'member'/)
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
const PHN = 'phn7a1', W1 = 'wrk9b2', Q2 = 'oth3c4', Q3 = 'thr5d6', PID = 'p_' + '1'.repeat(20)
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
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', 'p01', 'claude', now());
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${PID}', '${T1}', '${W1}', 'p01');`)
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
  await invite('n1', { p_ai_note: '客戶' })
  assert.ok((await rpc(db, 'asn_relay_group_invite_accept', { p_user: U2, p_node: Q2, p_code_hash: hash('n1') })).room_id)
  await invite('n2', {})
  assert.ok((await rpc(db, 'asn_relay_group_invite_accept', { p_user: U3, p_node: Q3, p_code_hash: hash('n2') })).room_id)
  const notes = (user, node) => rpc(db, 'asn_relay_group_note_list', { p_user: user, p_node: node, p_room: g.id })
  const members = async tenant => (await db.query('select relay.room_members_view($1, $2::uuid) v', [g.id, tenant])).rows[0].v
  return { db, g, notes, members }
}

test('#5992 實跑：邀請人讀到的鍵就是成員清單上那一位的鍵，不露出對方帳號編號', { skip }, async () => {
  const w = await world()
  const mine = await w.notes(U1, PHN)
  const byName = Object.fromEntries((await w.members(T1)).map(m => [m.name, m.key]))
  assert.deepEqual(mine.notes.map(n => [n.key, n.name, n.ai_note]), [[byName['案主'], '案主', '客戶'], [byName['同事'], '同事', null]])
  assert.match(mine.notes[0].key, /^x:[0-9a-f-]{36}$/)
  assert.doesNotMatch(JSON.stringify(mine), new RegExp(`${U2}|${U3}|~u:`))
  assert.deepEqual(mine.notes.map(n => n.cards.map(c => [c.ai, c.partner_id])), [[[`${W1}~p01`, PID]], [[`${W1}~p01`, PID]]], '#5898 讀張數那一版回的 cards 要留著')
  assert.deepEqual(await w.notes(U2, Q2), { notes: [] })
  assert.deepEqual(await w.notes(U3, Q3), { notes: [] })
  assert.deepEqual(await w.notes(U1, Q2), { error: 'forbidden' })
})

test('#5992 實跑：讀的人跟群組不同租戶時，讀到的也是成員清單上的鍵，不露出群組建立者的真實鍵', { skip }, async () => {
  const w = await world()
  const host = (await w.db.query('select relay.room_human_member($1, $2::uuid) k', [w.g.id, U1])).rows[0].k
  await w.db.query("update relay.room_members set invited_by = $1, ai_note = '回來看看' where room_id = $2 and member = $3", [U2, w.g.id, host])
  const mine = await w.notes(U2, Q2)
  const byName = Object.fromEntries((await w.members(T2)).map(m => [m.name, m.key]))
  assert.deepEqual(mine.notes.map(n => [n.key, n.ai_note]), [[byName['邀請人'], '回來看看']])
  assert.match(mine.notes[0].key, /^x:[0-9a-f-]{36}$/, '跟群組同租戶的成員，對別的租戶的讀者也只給代號')
  assert.doesNotMatch(JSON.stringify(mine), new RegExp(`${U1}|~u:|~owner`))
})

test('#5992 還原驗證：沒套本 migration 時回的是原始成員鍵（拿掉修正會紅）', { skip }, async () => {
  const w = await world({ apply: false })
  const mine = await w.notes(U1, PHN)
  assert.deepEqual(mine.notes.map(n => n.member), [`~u:${U2}`, `~u:${U3}`])
  assert.equal(mine.notes[0].key, undefined)
})

test('#5992 回復檔：套完再回復，回到原始成員鍵', { skip }, async () => {
  const w = await world()
  assert.ok((await w.notes(U1, PHN)).notes[0].key)
  await w.db.exec(down)
  assert.equal((await w.notes(U1, PHN)).notes[0].member, `~u:${U2}`)
})
