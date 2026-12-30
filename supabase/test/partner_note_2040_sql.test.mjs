import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { get, guest, pc, phone, PID, post, skip, world } from './_retry_world.mjs'
import { PC, PC2, P, S, T1, U1, boot, one } from './_partner_sync_boot.mjs'
import { readMigration } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261230170000_partner_note.sql'
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const write = (w, text, who = pc) => w.call('partner_note_set', post(who, { partner_id: PID, text }))
const readBy = (w, who) => w.call('partner_note', get(who, { partner: PID }))

test('#2040 夥伴寫自己的固定提醒：擁有者在別台看得到全文和時間，再寫就換掉，空字串清掉', { skip }, async () => {
  const w = await world()
  assert.equal((await readBy(w, phone)).body.note, null)
  assert.equal((await write(w, ' 先看 docs/版本規劃.md\r\n再開工 ')).status, 200)
  const first = (await readBy(w, phone)).body
  assert.equal(first.note, '先看 docs/版本規劃.md\n再開工')
  assert.ok(Date.now() - Date.parse(first.note_at) < 60_000)
  await write(w, first.note)
  assert.equal((await readBy(w, phone)).body.note_at, first.note_at, '內容沒變，時間不動')
  await write(w, '改寫了')
  assert.equal((await readBy(w, phone)).body.note, '改寫了')
  await write(w, '')
  const gone = (await readBy(w, phone)).body
  assert.deepEqual([gone.note, gone.note_at], [null, null])
})

test('#2040 只能改自己那台上的夥伴；別的帳號看不到；超過 500 字不收', { skip }, async () => {
  const w = await world()
  for (const who of [phone, guest]) assert.equal((await write(w, '不是我', who)).status, 404)
  assert.equal((await readBy(w, guest)).status, 404)
  assert.deepEqual([(await write(w, '字'.repeat(501))).status, (await write(w, '字'.repeat(500))).status], [400, 200])
  await assert.rejects(w.db.query('update relay.partners set note = $2 where partner_id = $1', [PID, '字'.repeat(501)]), /partners_note_check/)
})

test('#2040 一對一的信跟著帶收信夥伴自己的提醒，群組的不帶', { skip }, async () => {
  const db = await boot(() => true)
  await db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name, current_session, engine) values
    ('${P(1)}', '${T1}', '${PC}', '小甲', '${S(1)}', 'claude'), ('${P(2)}', '${T1}', '${PC2}', '小乙', '${S(2)}', 'codex');
    insert into relay.rooms(id, name, tenant_id, created_by) values ('r1', '專案群', '${T1}', '${PC}');
    insert into relay.room_members(room_id, member, partner_id) values ('r1', '${PC}~小甲', '${P(1)}'), ('r1', '${PC2}~小乙', '${P(2)}');`)
  const tips = async () => {
    const { rows: [{ id }] } = await db.query(`insert into relay.messages(tenant_id, from_node, from_agent, to_node, to_agent, body) values ('${T1}', '${PC}', '小甲', '${PC2}', '小乙', '早安') returning id`)
    return (await one(db, 'public.asn_relay_mail_tips($1, $2::uuid[])', [PC2, [id]]))[id]
  }
  assert.equal('note' in await tips(), false)
  await one(db, 'public.asn_relay_partner_note_set($1, $2, $3)', [PC, P(1), '寄信那位的'])
  assert.equal('note' in await tips(), false, '不帶別人的')
  await one(db, 'public.asn_relay_partner_note_set($1, $2, $3)', [PC2, P(2), '收信這位的'])
  const { text, at } = (await tips()).note
  assert.equal(text, '收信這位的')
  assert.match(at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
  const seq = await one(db, `relay.room_append('r1', $1, 'member', '大家好', '{}', 'ai', false, null)`, [`${PC}~小甲`])
  assert.equal('note' in (await one(db, `public.asn_relay_room_tips($1, $2, 'r1', $3::bigint[])`, [PC2, `${PC2}~小乙`, [seq]]))[seq], false)
  const src = await one(db, `(select prosrc from pg_proc where oid = 'relay.pair_tips(text, text, text, bigint[])'::regprocedure)`)
  assert.match(src, /'note', relay\.partner_note_of\(p_partner\)/)
})

test('#2040 新函式只有後台自己能呼叫；退回檔換回原樣、留著寫過的內容、可重跑', { skip }, async () => {
  const db = await boot(() => true)
  const fresh = ['public.asn_relay_partner_note_set(text, text, text)', 'public.asn_relay_partner_note(text, text)', 'relay.partner_note_of(text)']
  const kept = ['relay.mail_tip_views(jsonb)', 'public.asn_relay_mail_tips(text, uuid[])', 'relay.pair_tips(text, text, text, bigint[])']
  for (const sig of [...fresh, ...kept]) for (const role of ['anon', 'authenticated']) assert.equal(await one(db, `has_function_privilege('${role}', '${sig}', 'execute')`), false, `${role} ${sig}`)
  for (const sig of [fresh[0], fresh[1], kept[1]]) assert.equal(await one(db, `has_function_privilege('service_role', '${sig}', 'execute')`), true, sig)
  const src = (d, sig) => one(d, `(select prosrc from pg_proc where oid = to_regprocedure('${sig}'))`)
  const old = await boot(f => f < F)
  for (let i = 0; i < 2; i += 1) {
    await db.exec(down)
    for (const sig of fresh) assert.equal(await one(db, `to_regprocedure('${sig}') is null`), true, sig)
    for (const sig of kept) assert.equal(await src(db, sig), await src(old, sig), sig)
  }
  assert.equal(await one(db, `(select count(*)::int from information_schema.columns where table_schema = 'relay' and table_name = 'partners' and column_name in ('note', 'note_at'))`), 2)
  await db.exec(readMigration(F))
  assert.equal(await one(db, `to_regprocedure('${fresh[1]}') is not null`), true)
})

test('#2040 停用的設備讀不到也寫不進去', { skip }, async () => {
  const db = await boot(() => true)
  await db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${P(1)}', '${T1}', '${PC}', '小甲');
    update relay.nodes set status = 'revoked' where id = '${PC}'`)
  assert.deepEqual(await one(db, 'public.asn_relay_partner_note_set($1, $2, $3)', [PC, P(1), '不該寫進去']), { error: 'not_found' })
  assert.deepEqual(await one(db, 'public.asn_relay_partner_note($1, $2)', [PC, P(1)]), { error: 'not_found' })
})

test('#2040 換班後新視窗沿用同一段', { skip }, async () => {
  const db = await boot(() => true)
  await db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${P(1)}', '${T1}', '${PC}', '小甲'), ('${P(2)}', '${T1}', '${PC2}', '小甲二')`)
  await one(db, 'public.asn_relay_partner_note_set($1, $2, $3)', [PC, P(1), '要看版本規劃'])
  assert.equal((await one(db, 'public.asn_relay_partner_succeed($1, $2, $3, $4, $5)', [U1, PC, P(1), PC2, '小甲二'])).ok, true)
  assert.equal((await one(db, 'public.asn_relay_partner_note($1, $2)', [PC2, P(1)])).note, '要看版本規劃')
  assert.equal((await one(db, 'public.asn_relay_partner_note_set($1, $2, $3)', [PC2, P(1), '新視窗改的'])).partner_id, P(1))
})
