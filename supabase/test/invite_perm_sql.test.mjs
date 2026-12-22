import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261221920000_invite_perm.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const ACCEPT = 'asn_relay_group_invite_accept'
const SIG12 = 'asn_relay_group_invite_create(uuid, text, text, text, text, text, integer, text, text, text, text, text)'

const fnOf = (sql, name) => {
  const i = sql.toLowerCase().indexOf(`create or replace function public.${name}(`)
  assert.ok(i >= 0, name)
  const open = sql.indexOf('$function$', i)
  return sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).map(l => l.replace(/\s+--.*$/, '')).join('\n')
const lastDefiner = name => files.filter(f => f < F && new RegExp(`create or replace function\\s+public\\.${name}\\s*\\(`, 'i').test(readMigration(f))).at(-1)

test('#4392 靜態：版本號沒撞；接受邀請與建立邀請的底稿是最後一個覆寫它們的 migration，回復檔換回同一份程式', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  const prev = lastDefiner(ACCEPT)
  assert.equal(prev, '20261208235500_group_cap_all_paths.sql')
  assert.equal(code(fnOf(down, ACCEPT)), code(fnOf(readMigration(prev), ACCEPT)))
  const added = code(fnOf(mig, ACCEPT)).replace(/  update relay\.room_members\n[^;]*;\n/, '')
  assert.equal(added, code(fnOf(readMigration(prev), ACCEPT)), '接受邀請只多帶權限、備註、同意與邀請人那一段')
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  assert.ok(mig.includes('drop function if exists public.asn_relay_group_invite_create(uuid, text, text, text, text, text, integer, text);'), '舊簽名先拿掉，不留兩個多載')
  assert.equal(lastDefiner('asn_relay_group_invite_create'), '20261023170200_groups_p1a_actions.sql')
  assert.equal(code(fnOf(down, 'asn_relay_group_invite_create')), code(fnOf(readMigration('20261023170200_groups_p1a_actions.sql'), 'asn_relay_group_invite_create')))
  assert.ok(mig.includes(`revoke all on function public.${SIG12} from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function public.${SIG12} to service_role;`))
  assert.ok(mig.includes('revoke all on function public.asn_relay_group_note_list(uuid, text, text) from public, anon, authenticated;'))
  assert.ok(mig.includes('grant execute on function public.asn_relay_group_note_list(uuid, text, text) to service_role;'))
  assert.ok(down.includes(`drop function if exists public.${SIG12};`))
  assert.ok(down.includes('drop function if exists public.asn_relay_group_note_list(uuid, text, text);'))
  assert.doesNotMatch(code(mig), /'view'\s*,\s*'ask'\s*\)\s*then|perm_max|member_perm_max/i, '權限上限只在 Edge 的 MEMBER_PERM_MAX，資料庫函式不另寫上限')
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
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '邀請人'), ('${T2}', '${U2}', '朋友'), ('${T3}', '${U3}', '主持人的朋友');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${Q2}', '朋友的手機', 'k3', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('${Q3}', '第三人的手機', 'k4', 'bell-q3', 'member', '${T3}', '${U3}', 'active', '手機');
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', 'p01', 'claude', now());`)
  return db
}
const rpc = async (db, fn, args) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}
const roomInvite = (db, room, code, extra = {}) => rpc(db, 'asn_relay_group_invite_create', {
  p_user: U1, p_node: PHN, p_kind: 'room', p_room: room, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(code),
  p_invitee: null, p_perm: null, p_ai_note: null, p_consent_version: null, ...extra,
})
const accept = (db, user, node, code) => rpc(db, ACCEPT, { p_user: user, p_node: node, p_code_hash: hash(code) })
const memberRow = async (db, room, user) => (await db.query(
  `select invited_by::text, perm, ai_note, consent_version, consent_by::text, consent_at is not null as consented from relay.room_members where room_id = $1 and member = $2`,
  [room, '~u:' + user])).rows[0]

test('#4392 實跑：舊的 8 個參數照常建立，邀請對象記 asn、權限與同意都空', { skip }, async () => {
  const db = await boot()
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '專案群' })
  const r = await rpc(db, 'asn_relay_group_invite_create', { p_user: U1, p_node: PHN, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('old-code') })
  assert.ok(r.id, JSON.stringify(r))
  const row = (await db.query('select invitee, perm, ai_note, consent_at from relay.person_invites where id = $1', [r.id])).rows[0]
  assert.deepEqual(row, { invitee: 'asn', perm: null, ai_note: null, consent_at: null })
  assert.ok((await accept(db, U2, Q2, 'old-code')).room_id)
  assert.deepEqual(await memberRow(db, g.id, U2), { invited_by: U1, perm: null, ai_note: null, consent_version: null, consent_by: null, consented: false })
})

test('#4392 實跑：高於只看沒有同意被拒；有同意就記下誰、何時、哪一版，接受後帶到成員資格', { skip }, async () => {
  const db = await boot()
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '專案群' })
  assert.deepEqual(await roomInvite(db, g.id, 'c1', { p_perm: 'ask' }), { error: 'consent_required' })
  assert.deepEqual(await roomInvite(db, g.id, 'c1', { p_perm: 'do' }), { error: 'consent_required' })
  assert.equal((await db.query('select count(*)::int n from relay.person_invites')).rows[0].n, 0)
  const r = await roomInvite(db, g.id, 'c1', { p_perm: 'ask', p_ai_note: '財務窗口', p_consent_version: '2993-v9', p_invitee: 'line' })
  assert.deepEqual((await db.query('select invitee, perm from relay.person_invites where id = $1', [r.id])).rows[0], { invitee: 'line', perm: 'ask' })
  assert.ok((await accept(db, U2, Q2, 'c1')).room_id)
  assert.deepEqual(await memberRow(db, g.id, U2), { invited_by: U1, perm: 'ask', ai_note: '財務窗口', consent_version: '2993-v9', consent_by: U1, consented: true })
  await assert.rejects(db.query(`update relay.room_members set consent_at = null where member = '~u:${U2}'`), /room_members_consent_check/)
})

test('#4392 實跑：一對一升級成群組那條路也帶到邀請人與權限', { skip }, async () => {
  const db = await boot()
  const r = await rpc(db, 'asn_relay_group_invite_create', {
    p_user: U1, p_node: PHN, p_kind: 'conversation', p_room: null, p_src_node: W1, p_src_agent: 'p01', p_seed: 0, p_code_hash: hash('c2'),
    p_invitee: 'asn', p_perm: 'view', p_ai_note: '設計師', p_consent_version: null,
  })
  assert.ok(r.id, JSON.stringify(r))
  const a = await accept(db, U2, Q2, 'c2')
  assert.ok(a.room_id, JSON.stringify(a))
  assert.deepEqual(await memberRow(db, a.room_id, U2), { invited_by: U1, perm: 'view', ai_note: '設計師', consent_version: null, consent_by: null, consented: false })
})

test('#4392 實跑：格式不對一律 bad_request、不寫入；備註超過 50 字或含控制字元被拒', { skip }, async () => {
  const db = await boot()
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '專案群' })
  for (const bad of [{ p_invitee: 'guest' }, { p_perm: 'admin' }, { p_ai_note: '字'.repeat(51) }, { p_ai_note: '換\n行' }, { p_ai_note: '' }, { p_consent_version: '有 空白' }]) {
    assert.deepEqual(await roomInvite(db, g.id, 'c3', bad), { error: 'bad_request' }, JSON.stringify(bad))
  }
  assert.ok((await roomInvite(db, g.id, 'c3', { p_ai_note: '字'.repeat(50) })).id)
  assert.equal((await db.query('select count(*)::int n from relay.person_invites')).rows[0].n, 1)
})

test('#4392 實跑：身分備註只有邀請人本人讀得到自己邀請的那幾位；主持人以外的成員、別帳號、非成員都讀不到', { skip }, async () => {
  const db = await boot()
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '專案群' })
  await roomInvite(db, g.id, 'n1', { p_ai_note: '客戶' })
  await accept(db, U2, Q2, 'n1')
  const mine = await rpc(db, 'asn_relay_group_note_list', { p_user: U1, p_node: PHN, p_room: g.id })
  assert.deepEqual(mine.notes.map(n => [n.member, n.ai_note]), [['~u:' + U2, '客戶']])
  assert.deepEqual(await rpc(db, 'asn_relay_group_note_list', { p_user: U2, p_node: Q2, p_room: g.id }), { notes: [] })
  assert.deepEqual(await rpc(db, 'asn_relay_group_note_list', { p_user: U3, p_node: Q3, p_room: g.id }), { error: 'not_member' })
  assert.deepEqual(await rpc(db, 'asn_relay_group_note_list', { p_user: U1, p_node: Q2, p_room: g.id }), { error: 'forbidden' })
  await rpc(db, 'asn_relay_group_leave', { p_user: U2, p_node: Q2, p_room: g.id })
  assert.deepEqual(await rpc(db, 'asn_relay_group_note_list', { p_user: U1, p_node: PHN, p_room: g.id }), { notes: [] })
})

test('#4392 實跑：一般角色叫不到新函式', { skip }, async () => {
  const db = await boot()
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`)
    await assert.rejects(db.query(`select public.asn_relay_group_note_list('${U1}', '${PHN}', 'g1')`), /permission denied/, role)
    await db.exec('reset role')
  }
})

test('#4392 實跑：回復檔——新函式與欄位都拿掉，接受邀請照舊能用', { skip }, async () => {
  const db = await boot()
  await db.exec(down)
  const cols = (await db.query(`select table_name, column_name from information_schema.columns where table_schema = 'relay' and table_name in ('person_invites', 'room_members') and column_name in ('invitee', 'perm', 'ai_note', 'consent_at', 'consent_by', 'consent_version', 'invited_by')`)).rows
  assert.deepEqual(cols, [])
  const fns = (await db.query(`select p.proname name, p.pronargs::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('asn_relay_group_invite_create', 'asn_relay_group_note_list')`)).rows
  assert.deepEqual(fns, [{ name: 'asn_relay_group_invite_create', n: 8 }])
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '專案群' })
  await rpc(db, 'asn_relay_group_invite_create', { p_user: U1, p_node: PHN, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('back') })
  assert.ok((await accept(db, U2, Q2, 'back')).room_id)
})

test('#5911 實跑：一份邀請只有一個碼，兩條連結共用；一個人用掉後同一個碼第二個人回已用過，撤銷一次就都失效', { skip }, async () => {
  const db = await boot()
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '專案群' })
  const one = await roomInvite(db, g.id, 'two-links', { p_invitee: 'asn' })
  assert.ok((await accept(db, U2, Q2, 'two-links')).room_id)
  assert.equal((await accept(db, U3, Q3, 'two-links')).error, 'invite_used')
  assert.equal((await rpc(db, 'asn_relay_group_invite_revoke', { p_user: U1, p_node: PHN, p_id: one.id })).error, 'not_found', '已用掉的不能再撤銷')
  const two = await roomInvite(db, g.id, 'two-links-b', { p_invitee: 'asn' })
  assert.deepEqual(await rpc(db, 'asn_relay_group_invite_revoke', { p_user: U1, p_node: PHN, p_id: two.id }), { ok: true })
  assert.equal((await accept(db, U3, Q3, 'two-links-b')).error, 'invite_revoked')
  const legacy = await roomInvite(db, g.id, 'legacy-line', { p_invitee: 'line' })
  assert.ok(legacy.id)
  assert.ok((await accept(db, U3, Q3, 'legacy-line')).room_id, '舊版送 line 的邀請，用同一個接受動作照樣加得進去')
})
