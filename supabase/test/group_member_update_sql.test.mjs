import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261223210000_group_member_update.sql'
const SIG = 'public.asn_relay_group_member_update(uuid, text, text, uuid, text)'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()

test('#4403 靜態：新增改身分備註的資料庫函式，只給後台呼叫；回復檔把它拿掉；不再改權限', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(files.filter(f => f < F && /asn_relay_group_member_update/.test(readMigration(f))).length, 0)
  assert.ok(mig.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function ${SIG} to service_role;`))
  assert.ok(down.includes(`drop function if exists ${SIG};`))
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
  const body = mig.slice(mig.indexOf('$function$'))
  assert.ok(body.indexOf("'not_inviter'") < body.indexOf('update relay.room_members'), '備註檢查在任何寫入之前')
  assert.doesNotMatch(body, /perm|consent/, '改權限與同意那段已拿掉')
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const PHN = 'phn7a1', W1 = 'wrk9b2', P2 = 'phn2c3', P3 = 'phn3e5'
const hash = s => createHash('sha256').update(s).digest('hex')

async function world(apply = mig) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
  if (apply) await db.exec(apply)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '主持人'), ('${T2}', '${U2}', '案主'), ('${T3}', '${U3}', '同事');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${P2}', '案主的手機', 'k3', 'bell-p2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('${P3}', '同事的手機', 'k5', 'bell-p3', 'member', '${T3}', '${U3}', 'active', '手機');
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', 'p01', 'claude', now());`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  const room = g.id
  const invite = async (c, u, node, extra) => {
    const inv = await rpc('asn_relay_group_invite_create', {
      p_user: U1, p_node: PHN, p_kind: 'room', p_room: room, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
      p_invitee: null, p_perm: null, p_ai_note: null, p_consent_version: null, ...extra,
    })
    assert.ok(inv.id, JSON.stringify(inv))
    assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: u, p_node: node, p_code_hash: hash(c) })).room_id, room)
  }
  await invite('client', U2, P2, { p_perm: 'ask', p_ai_note: '案主', p_consent_version: '2993-v9' })
  await invite('peer', U3, P3, {})
  const ref = async member => (await db.query('select member_ref from relay.room_members where room_id = $1 and member = $2', [room, member])).rows[0].member_ref
  const row = async member => (await db.query('select perm, ai_note, consent_by::text consent_by, consent_version from relay.room_members where room_id = $1 and member = $2', [room, member])).rows[0]
  const update = async (user, node, member, args) => rpc('asn_relay_group_member_update', {
    p_user: user, p_node: node, p_room: room, p_ref: await ref(member), p_ai_note: null, ...args,
  })
  const post = body => rpc('asn_relay_room_post', { p_node: P2, p_agent: null, p_room: room, p_body: body, p_mentions: [], p_owner: false, p_signed_user: U2 })
  const aiSees = async body => (await rpc('asn_relay_room_read', { p_node: W1, p_agent: 'p01', p_room: room, p_since: 0, p_limit: 50, p_owner: false, p_tail: false, p_mark: false }))
    .messages.find(m => m.body === body)
  return { db, rpc, room, ref, row, update, post, aiSees }
}

const C2 = `~u:${U2}`, C3 = `~u:${U3}`

test('#4403 邀請人改身分備註：立刻生效，回傳不帶備註，AI 下一次讀到新的', { skip }, async () => {
  const w = await world()
  assert.ok((await w.post('幫我看報價')).seq)
  assert.deepEqual(await w.update(U1, PHN, C2, { p_ai_note: '案主公司' }), { ok: true })
  assert.deepEqual(await w.row(C2), { perm: 'ask', ai_note: '案主公司', consent_by: U1, consent_version: '2993-v9' }, '權限與同意紀錄都沒動')
  assert.equal((await w.aiSees('幫我看報價')).from_note, '案主公司')
  assert.deepEqual(await w.update(U1, PHN, C2, { p_ai_note: null }), { ok: true })
  assert.equal((await w.row(C2)).ai_note, null, '邀請人可以清掉備註')
})

test('#4403 改身分備註只有邀請這位的人：別的成員、不是邀請人的主持人都被拒，回傳不含備註，備註沒動', { skip }, async () => {
  const w = await world()
  assert.deepEqual(await w.update(U3, P3, C2, { p_ai_note: '別人改的' }), { error: 'not_inviter' })
  await w.db.query('update relay.room_members set invited_by = $2 where room_id = $1 and member = $3', [w.room, U3, C2])
  const r = await w.update(U1, PHN, C2, { p_ai_note: '主持人改的' })
  assert.deepEqual(r, { error: 'not_inviter' })
  assert.ok(!('ai_note' in r), '主持人不是邀請人時，回傳不含備註')
  assert.equal((await w.row(C2)).ai_note, '案主')
  assert.deepEqual(await w.update(U3, P3, C2, { p_ai_note: '同事改的' }), { ok: true })
  assert.equal((await w.row(C2)).ai_note, '同事改的')
})

test('#4403 只改真人：自己、AI、已離開的人、格式不對都不動', { skip }, async () => {
  const w = await world()
  assert.deepEqual(await w.update(U1, PHN, `~u:${U1}`, { p_ai_note: '自己' }), { error: 'bad_request' })
  assert.deepEqual(await w.update(U1, PHN, `${W1}~p01`, { p_ai_note: 'AI' }), { error: 'bad_request' })
  assert.deepEqual(await w.update(U1, PHN, C2, { p_ai_note: '甲'.repeat(51) }), { error: 'bad_request' })
  assert.deepEqual(await w.update(U1, PHN, C2, { p_ai_note: '' }), { error: 'bad_request' })
  assert.deepEqual(await w.update(U1, PHN, C2, { p_ai_note: '換\n行' }), { error: 'bad_request' })
  assert.deepEqual(await w.update(U1, P2, C2, { p_ai_note: '別人的節點' }), { error: 'forbidden' })
  await w.db.query('update relay.room_members set invited_by = $2 where room_id = $1 and member = $3', [w.room, U1, C3])
  assert.equal((await w.rpc('asn_relay_group_leave', { p_user: U3, p_node: P3, p_room: w.room })).ok, true)
  assert.deepEqual(await w.update(U1, PHN, C3, { p_ai_note: '已離開' }), { error: 'not_found' })
  assert.equal((await w.row(C2)).ai_note, '案主')
})

test('#4403 還原驗證：拿掉邀請人檢查，別人就能改備註（守門會紅）', { skip }, async () => {
  const loose = mig.replace("  if m.invited_by is distinct from p_user then return jsonb_build_object('error', 'not_inviter'); end if;\n", '')
  assert.notEqual(loose, mig)
  const w = await world(loose)
  assert.deepEqual(await w.update(U3, P3, C2, { p_ai_note: '別人改的' }), { ok: true })
  assert.equal((await w.row(C2)).ai_note, '別人改的')
})
