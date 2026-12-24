import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { SNAPSHOT_SQL, readMigration } from '../tools/schema-lib.mjs'
import { dmFixture, one, all, U1, U2, T1, T2, ME, AI1, AI2, PHN, PC, W1, W2, WEB, Q2, QW, P1, P2 } from './_dm_fixture.mjs'

closeAtEnd()
const F = '20261225010000_dm_migrate.sql'
const UP_TO_HERE = { upto: '20261225010001' }
const sql = readMigration(F)
const { open: openRaw, skip } = await dmFixture()
const TABLES = ['rooms', 'room_members', 'room_messages', 'room_cursors', 'dm_legacy_ids', 'attachments', 'messages', 'read_marks']

async function open(options) {
  const { db, rpc } = await openRaw(options)
  await db.exec(`insert into relay.asn_presence(node, window_name, version, status) values ('${PHN}', '手機畫面', '0.4.0', 'online'), ('${WEB}', 'web', '0.4.0', 'online')`)
  const alias = await one(db, `select public.asn_person_alias('${U1}')`)
  const idem = (args, at) => rpc('asn_relay_send_idem', { p_client_id: null, p_reply_to: null, p_from_agent: null, p_to_agent: null, ...args }).then(async r => {
    assert.ok(r.id, JSON.stringify(r))
    if (at) await db.query(`update relay.messages set created_at = $2 where id = $1 or fanout_id = $1`, [r.id, at])
    return r.id
  })
  const say = (body, { at, to = [W1, 'p01'], reply = null, client = null, from = PHN } = {}) =>
    idem({ p_client_id: client, p_from_node: from, p_to_node: to[0], p_to_agent: to[1], p_body: body, p_reply_to: reply, p_signed_user: U1, p_as_person: true }, at)
  const tell = (body, { at, from = [W1, 'p01'], reply = null, client = null } = {}) =>
    idem({ p_client_id: client, p_from_node: from[0], p_from_agent: from[1], p_to_node: alias, p_body: body, p_reply_to: reply }, at)
  const pass = (body, { at, from = [W1, 'p01'], to = [W2, 'p02'], reply = null } = {}) =>
    idem({ p_from_node: from[0], p_from_agent: from[1], p_to_node: to[0], p_to_agent: to[1], p_body: body, p_reply_to: reply }, at)
  const pull = async (node, take = () => true) => {
    const got = await rpc('asn_relay_inbox', { p_node: node })
    const ids = got.filter(take).map(m => m.id)
    if (ids.length) await rpc('asn_relay_ack', { p_node: node, p_ids: ids })
    return got.map(m => m.body)
  }
  const step = (fn, user, next, limit) => one(db, `select relay.${fn}(p_user => $1, p_next => $2, p_limit => $3)`, [user, next === null ? null : JSON.stringify(next), limit])
  const drive = async (fn, { user = U1, limit = 500, each = () => {} } = {}) => {
    const out = []
    for (let next = null, i = 0; ; i++) {
      assert.ok(i < 2000, '一直做不完')
      const r = await step(fn, user, next, limit)
      assert.ok(r.ok, JSON.stringify(r))
      out.push(r)
      await each(r)
      if (r.done) return out
      next = r.next
    }
  }
  return {
    db, rpc, alias, say, tell, pass, pull, step,
    migrate: options => drive('dm_migrate_step', options),
    back: options => drive('dm_rollback_step', options),
    on: v => rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: v }),
    check: async (user = U1) => (await all(db, 'select * from relay.dm_migration_check($1)', [user]))[0],
  }
}
const sum = (steps, key) => steps.reduce((n, s) => n + (s[key] ?? 0), 0)
const ago = minutes => new Date(Date.now() - minutes * 60_000).toISOString()
const roomOf = (db, a, b) => one(db, `select max(id) from relay.rooms where kind = 'pair' and pair_a = least($1 collate "C", $2 collate "C") and pair_b = greatest($1 collate "C", $2 collate "C")`, [a, b])
const talk = async (db, a, b) => all(db, `select seq::int, body, from_identity, reply_to_seq::int from relay.room_messages where room_id = $1 order by seq`, [await roomOf(db, a, b)])
const bodies = async (db, a, b) => (await talk(db, a, b)).map(m => m.body)
const cursor = async (db, a, b, who, node) => (await all(db, `select acked_seq::int a, acked_ahead::text ahead, delivered_seq::int d from relay.room_cursors where room_id = $1 and identity = $2 and node = $3`, [await roomOf(db, a, b), who, node]))[0]
const waiting = async (db, a, b, who, node) => (await all(db, `select m.body from relay.room_cursors c join relay.room_messages m on m.room_id = c.room_id and m.seq > c.acked_seq and not (m.seq <@ c.acked_ahead) and m.from_identity <> c.identity and m.from_kind is distinct from 'system'
  where c.room_id = $1 and c.identity = $2 and c.node = $3 order by m.seq`, [await roomOf(db, a, b), who, node])).map(m => m.body)
const readSeq = async (db, a, b, who) => one(db, `select read_seq::int from relay.room_members where room_id = $1 and identity = $2`, [await roomOf(db, a, b), who])
const picture = async db => {
  const out = {}
  for (const t of TABLES) out[t] = (await all(db, `select to_jsonb(t)::text x from relay.${t} t order by 1`)).map(r => r.x)
  return out
}
const who = (identity, node) => ({ p_node: node, p_label: identity === ME ? null : { [AI1]: 'p01', [AI2]: 'p02' }[identity], p_signed_user: identity === ME ? U1 : null })
async function native(t, a, b, from, body, { node, client = null, reply = null } = {}) {
  await t.db.exec('select pg_sleep(0.002)')
  const r = await t.rpc('asn_relay_pair_post', { ...who(from, node), p_room: await roomOf(t.db, a, b), p_body: body, p_reply_to_seq: reply, p_client_id: client })
  assert.ok(r.seq && r.id && !r.duplicate, JSON.stringify(r))
  return r
}
const finish = async (t, room, identity, node, seqs) => {
  const r = await t.rpc('asn_relay_room_ack', { ...who(identity, node), p_room: room, p_seqs: seqs, p_upto: null })
  assert.ok(r.ok, JSON.stringify(r))
  return r
}
const look = async (t, room, identity, node, x = {}) => {
  const r = await t.rpc('asn_relay_pair_read', { ...who(identity, node), p_room: room, p_since: null, p_limit: null, p_tail: false, p_mark: false, p_pending: false, ...x })
  assert.ok(r.messages, JSON.stringify(r))
  return r
}

test('#3069 靜態：會自動部署，所以套用時不動任何資料、等不到鎖就放棄；回復檔把每一支都拿掉', () => {
  assert.deepEqual(destructiveParts(sql), [])
  const names = [...sql.matchAll(/create or replace function (relay\.\w+)\(/g)].map(m => m[1])
  assert.equal(new Set(names).size, names.length)
  const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
  for (const n of names) {
    assert.match(down, new RegExp(`drop function if exists ${n.replace('.', '\\.')}\\(`), n)
    assert.ok(sql.slice(sql.indexOf('do $grants$')).includes(`'${n.replace('relay.', '')}'`), `${n} 要收回一般角色的權限`)
  }
  const dispatch = sql.slice(sql.indexOf('create or replace function relay.dm_step('), sql.indexOf('create or replace function relay.dm_migrate_step('))
  assert.match(dispatch, /if not pg_try_advisory_xact_lock\(hashtextextended\('dm_migrate:' \|\| v_t::text, 0\)\) then\n    return jsonb_build_object\('error', 'busy'\);\n  end if;\n  v_out := case v_stage/, '同一個帳號同時只有一個在跑，先鎖才動手')
  assert.doesNotMatch(sql.replace(/\$function\$[\s\S]*?\$function\$/g, ''), /\b(insert|update|delete|alter table|create (unique )?index|cron\.)\b/i, '套用只建函式')
  for (const n of ['dm_copy_batch', 'dm_marks_batch', 'dm_merge_batch', 'dm_attachments_batch', 'dm_return_batch', 'dm_return_marks_batch']) assert.match(sql, new RegExp(`function relay\\.${n}\\([^\\n]*\\n[^\\n]*set lock_timeout to '5s'`), n)
})

test('#3069 搬舊信：照時間排、扇出只算一則、回覆接得回去、身分與信任照原樣；通知留在舊表；舊表一個字都不動', { skip }, async () => {
  const t = await open()
  const { db } = t
  const ask = await t.say('幫我看一下', { at: ago(60), client: randomUUID() })
  const answer = await t.tell('看好了', { at: ago(50), reply: ask })
  await t.say('謝謝', { at: ago(40), reply: answer })
  await t.pass('你接手', { at: ago(55) })
  await t.pass('收到', { at: ago(45), from: [W2, 'p02'], to: [W1, 'p01'] })
  assert.equal((await t.rpc('asn_relay_chat_note', { p_node: W1, p_partner_id: P1, p_code: 'handover_ok' })).notify, 'sent')
  await t.rpc('asn_relay_send_notice', { p_node: W1, p_topic: 'outbox_bad', p_body: '通知一則' })
  const old = (await picture(db)).messages
  assert.ok(await one(db, `select count(*)::int from relay.messages where fanout_id = '${answer}'`) > 2, '前提：寄給本人的真的展開成好幾列')

  const steps = await t.migrate()
  assert.deepEqual((await picture(db)).messages, old)
  const mine = await talk(db, ME, AI1)
  assert.deepEqual(mine.slice(0, 3), [
    { seq: 1, body: '幫我看一下', from_identity: ME, reply_to_seq: null },
    { seq: 2, body: '看好了', from_identity: AI1, reply_to_seq: 1 },
    { seq: 3, body: '謝謝', from_identity: ME, reply_to_seq: 2 }])
  assert.deepEqual(mine.slice(3).map(m => [m.body, m.from_identity]), [['p01 已換班，新視窗接手了。', AI1]])
  assert.equal(await one(db, `select sys_topic from relay.room_messages where from_kind = 'system'`), 'sys:handover_ok')
  assert.deepEqual(await bodies(db, AI1, AI2), ['你接手', '收到'])
  const meta = await all(db, `select trust, owner_signed, from_kind, from_node, client_id is not null as keyed, legacy_id from relay.room_messages where room_id = $1 order by seq limit 2`, [await roomOf(db, ME, AI1)])
  assert.deepEqual(meta, [
    { trust: 'owner', owner_signed: true, from_kind: 'human', from_node: PHN, keyed: true, legacy_id: ask },
    { trust: 'member', owner_signed: false, from_kind: 'ai', from_node: W1, keyed: false, legacy_id: answer }])
  assert.equal(await one(db, `select count(*)::int from relay.dm_legacy_ids where seq = 2 and room_id = $1`, [await roomOf(db, ME, AI1)]), await one(db, `select count(*)::int from relay.messages where fanout_id = $1`, [answer]), '扇出每一列都登記')
  assert.equal(await one(db, `select count(*)::int from relay.dm_legacy_ids l join relay.messages m on m.id = l.legacy_id where m.kind like 'notice:%'`), 0)
  const c = await t.check()
  assert.deepEqual([c.missing_letters, c.unknown_letters, c.notice_letters, c.moved_letters], [0, 0, 1, sum(steps, 'copied')])
  assert.equal(c.old_letters, c.moved_letters + c.notice_letters + c.self_letters)
  assert.equal(c.old_pending, c.new_pending)
})

test('#3069 系統說明搬成系統訊息，不擋水位', { skip }, async () => {
  const t = await open()
  const id = await t.tell('p01 換班完成', { at: ago(5) })
  await t.db.query(`update relay.messages set kind = 'sys:handover_done' where id = $1 or fanout_id = $1`, [id])
  await t.migrate()
  assert.deepEqual(await all(t.db, 'select from_kind, sys_topic from relay.room_messages'), [{ from_kind: 'system', sys_topic: 'sys:handover_done' }])
  assert.equal((await cursor(t.db, ME, AI1, ME, PHN)).a, 1)
})

test('#3069 重跑：第二次什麼都不多、每張表逐列相同；中途停掉從頭再跑也一樣', { skip }, async () => {
  const t = await open()
  for (let i = 0; i < 12; i++) await (i % 3 ? t.say(`我${i}`, { at: ago(90 - i) }) : t.tell(`它${i}`, { at: ago(90 - i) }))
  await t.pull(PHN, m => m.body !== '它6')
  assert.equal((await t.step('dm_migrate_step', U1, null, 5)).stage, 'merge')
  assert.equal((await t.step('dm_migrate_step', U1, { stage: 'copy' }, 5)).copied, 5)
  await t.migrate({ limit: 5 })
  const first = await picture(t.db)
  assert.equal(first.room_messages.length, 12)
  const again = await t.migrate({ limit: 5 })
  assert.equal(sum(again, 'copied'), 0)
  assert.deepEqual(await picture(t.db), first)
  assert.deepEqual((await talk(t.db, ME, AI1)).map(m => m.seq), Array.from({ length: 12 }, (_, i) => i + 1))
})

test('#3069 複製進行中一直有新信：每一批之間都插新的，還有一封較早寄出卻較晚寫完的，補差後一封不漏、不重、照時間排', { skip }, async () => {
  const t = await open()
  for (let i = 0; i < 20; i++) await t.say(`舊${i}`, { at: ago(500 - i) })
  let n = 0
  await t.migrate({ limit: 4, each: async s => {
    if (s.stage !== 'copy' || n >= 6) return
    await t.tell(`新${n}`, { at: ago(100 - n) })
    n++
  } })
  await t.say('較晚寫完的', { at: ago(490.5) })
  await t.say('最後一封', { at: ago(1) })
  assert.ok((await t.check()).missing_letters >= 2)
  await t.migrate({ limit: 4 })
  const c = await t.check()
  assert.deepEqual([c.missing_letters, c.moved_letters, c.room_letters], [0, 28, 28])
  const got = await all(t.db, `select body, seq::int, at from relay.room_messages order by seq`)
  assert.equal(new Set(got.map(m => m.body)).size, 28)
  assert.deepEqual(got.map(m => m.seq), Array.from({ length: 28 }, (_, i) => i + 1))
  for (let i = 1; i < got.length; i++) assert.ok(got[i].at >= got[i - 1].at, got[i].body)
  assert.equal(c.old_pending, c.new_pending)
})

test('#3069 開關打開過之後編號不再重排：補差的信接在最後', { skip }, async () => {
  const t = await open()
  await t.say('一', { at: ago(30) })
  await t.say('三', { at: ago(10) })
  await t.migrate()
  await t.on(true)
  await t.say('二', { at: ago(20) })
  await t.migrate()
  assert.deepEqual(await bodies(t.db, ME, AI1), ['一', '三', '二'])
})

test('#3069 書籤：沒收下的才待處理，收下的、這台沒收到那一列的算歷史；中間卡一封不影響後面；補差時收下的跟著前進', { skip }, async () => {
  const t = await open()
  const { db } = t
  for (let i = 1; i <= 5; i++) await t.tell(`第${i}封`, { at: ago(60 - i) })
  await t.say('我回一封', { at: ago(50) })
  await t.pull(PHN, m => m.body !== '第2封')
  await t.pull(PC)
  await db.query(`insert into relay.read_marks(user_id, key, read_at) select $1, $2, date_trunc('milliseconds', created_at) from relay.messages where body = '第3封' limit 1`, [U1, P1])
  await t.migrate()
  assert.deepEqual(await waiting(db, ME, AI1, ME, PHN), ['第2封'])
  assert.deepEqual(await cursor(db, ME, AI1, ME, PHN), { a: 1, ahead: '{[3,7)}', d: 6 })
  assert.deepEqual(await waiting(db, ME, AI1, ME, PC), [])
  assert.deepEqual(await waiting(db, ME, AI1, ME, WEB), ['第1封', '第2封', '第3封', '第4封', '第5封'])
  assert.deepEqual(await waiting(db, ME, AI1, ME, W2), [], '沒收到那一列的設備不重收')
  assert.deepEqual(await waiting(db, ME, AI1, AI1, W1), ['我回一封'])
  assert.equal(await readSeq(db, ME, AI1, ME), 3)
  assert.equal(await readSeq(db, ME, AI1, AI1), 5)

  await t.pull(PHN)
  await t.pull(W1)
  await t.migrate()
  assert.deepEqual(await cursor(db, ME, AI1, ME, PHN), { a: 6, ahead: '{}', d: 6 })
  assert.deepEqual(await waiting(db, ME, AI1, AI1, W1), [])
  assert.equal(await readSeq(db, ME, AI1, AI1), 6)
  assert.equal(await readSeq(db, ME, AI1, ME), 3, '已讀只看已讀記號')
})

test('#3069 書籤只往前：新路徑收過的不會被舊表蓋回去；新路徑寄的不會被當成歷史', { skip }, async () => {
  const t = await open()
  const { db } = t
  for (let i = 1; i <= 3; i++) await t.say(`舊${i}`, { at: ago(30 - i) })
  await t.migrate()
  await t.on(true)
  const room = await roomOf(db, ME, AI1)
  await native(t, ME, AI1, ME, '新的', { node: PHN })
  await finish(t, room, AI1, W1, [3])
  await t.migrate()
  assert.deepEqual(await waiting(db, ME, AI1, AI1, W1), ['舊1', '舊2', '新的'])
  await finish(t, room, AI1, W1, [1, 2])
  await t.migrate()
  assert.deepEqual(await waiting(db, ME, AI1, AI1, W1), ['新的'])
})

test('#3069 同一對先用設備加視窗名開的，補上夥伴編號後併進正式的：編號重排、回覆、書籤、附件、對照都跟著走', { skip }, async () => {
  const t = await open()
  const { db } = t
  const L = 'n:wrk9b2/loose', P3 = 'p_00000000000000000003', AI3 = `p:${P3}`
  const q1 = await t.say('問一', { at: ago(60), to: [W1, 'loose'] })
  await t.tell('答一', { at: ago(50), from: [W1, 'loose'], reply: q1 })
  await t.say('問三', { at: ago(30), to: [W1, 'loose'] })
  await t.pull(W1, m => m.body === '問一')
  await t.pull(PHN)
  await t.migrate()
  assert.deepEqual(await bodies(db, ME, L), ['問一', '答一', '問三'])
  assert.equal((await t.check()).window_rooms, 1)

  await db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${P3}', '${T1}', '${W1}', 'loose')`)
  const two = await t.say('問二', { at: ago(40), to: [W1, 'loose'] })
  await db.query(`insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status, message_id) values (gen_random_uuid(), '${T1}', '${PHN}', 'file', 'text/plain', 'a.txt', 1, 'p/a', 'ready', $1)`, [q1])
  await db.query(`select relay.dm_copy_batch('${U1}', 90, 500, null)`)
  assert.deepEqual(await bodies(db, ME, AI3), ['問二'], '前提：兩個對話並存')

  const steps = await t.migrate()
  assert.equal(sum(steps, 'merged'), 1)
  assert.deepEqual(await talk(db, ME, AI3), [
    { seq: 1, body: '問一', from_identity: ME, reply_to_seq: null }, { seq: 2, body: '答一', from_identity: AI3, reply_to_seq: 1 },
    { seq: 3, body: '問二', from_identity: ME, reply_to_seq: null }, { seq: 4, body: '問三', from_identity: ME, reply_to_seq: null }])
  assert.equal(await roomOf(db, ME, L), null)
  assert.deepEqual(await waiting(db, ME, AI3, AI3, W1), ['問二', '問三'])
  assert.deepEqual(await waiting(db, ME, AI3, ME, PHN), [])
  assert.equal(await one(db, 'select seq::int from relay.dm_legacy_ids where legacy_id = $1', [two]), 3)
  assert.equal(await one(db, `select last_seq::int from relay.rooms where kind = 'pair'`), 4)
  await t.on(true)
  await t.migrate()
  assert.equal(await one(db, 'select room_seq::int from relay.attachments'), 1)
  assert.equal((await t.check()).window_rooms, 0)
})

test('#3069 開關打開後才接班：原有的編號不動，臨時編號的接在最後，處理過的不重收，再搬一次什麼都不變', { skip }, async () => {
  const t = await open()
  const { db } = t
  await t.say('給前任一', { at: ago(60) })
  await t.say('給前任二', { at: ago(20) })
  await t.say('給臨時的', { at: ago(40), to: [W2, 'p02'] })
  await t.say('給臨時的二', { at: ago(30), to: [W2, 'p02'] })
  await t.pull(W1)
  await t.pull(W2, m => m.body === '給臨時的')
  await t.migrate()
  await t.on(true)
  await db.exec(`delete from relay.roster where node = '${W1}'`)
  assert.equal((await t.rpc('asn_relay_partner_succeed', { p_user: U1, p_caller: PHN, p_predecessor: P1, p_node: W2, p_name: 'p02' })).ok, true)
  assert.equal(sum(await t.migrate(), 'merged'), 0, '接班當下片 3 就併好了，搬遷不再併一次')
  assert.deepEqual(await bodies(db, ME, AI1), ['給前任一', '給前任二', '給臨時的', '給臨時的二'])
  assert.deepEqual(await waiting(db, ME, AI1, AI1, W2), ['給臨時的二'])
  const before = await picture(db)
  await t.migrate()
  assert.deepEqual(await picture(db), before)
})

test('#3069 開關打開後才補上夥伴編號：併進正式的、接在最後，處理過的不重收；前任已經不在的編號也換成接手的那位', { skip }, async () => {
  const t = await open()
  const { db } = t
  const P3 = 'p_00000000000000000003', AI3 = `p:${P3}`
  await t.say('給視窗一', { at: ago(60), to: [W1, 'loose'] })
  await t.say('給視窗二', { at: ago(50), to: [W1, 'loose'] })
  await t.say('給前任', { at: ago(40), to: [W2, 'p02'] })
  await t.pull(W1, m => m.body === '給視窗一')
  await t.migrate()
  await t.on(true)
  await db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${P3}', '${T1}', '${W1}', 'loose')`)
  await t.say('給編號', { at: ago(55), to: [W1, 'loose'] })
  await db.query(`select relay.dm_copy_batch('${U1}', 90, 500, null)`)
  await db.exec(`delete from relay.partners where partner_id = '${P2}'`)
  await db.exec(`insert into relay.partner_handovers(partner_id, from_node, from_name, to_node, to_name, by_user, replaced_id) values ('${P1}', '${W1}', 'p01', '${W1}', 'p01', '${U1}', '${P2}')`)
  assert.equal(sum(await t.migrate({ limit: 1 }), 'merged'), 2)
  assert.deepEqual(await bodies(db, ME, AI3), ['給編號', '給視窗一', '給視窗二'])
  assert.deepEqual(await waiting(db, ME, AI3, AI3, W1), ['給編號', '給視窗二'])
  assert.deepEqual(await bodies(db, ME, AI1), ['給前任'])
  assert.deepEqual(await all(db, `select m.member, m.partner_id from relay.room_members m where m.identity <> '${ME}' order by 1`), [{ member: `~${AI1}`, partner_id: P1 }, { member: `~${AI3}`, partner_id: P3 }])
})

test('#3069 視窗後來認出是本人的畫面：對話併進本人，寄件人跟著改成人；兩端變成同一個人的封存，重跑不會一直做', { skip }, async () => {
  const t = await open()
  const { db } = t
  await t.pass('畫面寄的', { at: ago(60), from: [PC, '另一個畫面'], to: [W2, 'p02'] })
  await t.pass('寄給自己', { at: ago(50), from: [PC, '另一個畫面'], to: [PHN, null] })
  await t.migrate()
  const L = 'n:dsk8c3/另一個畫面'
  assert.deepEqual([await bodies(db, L, AI2), await bodies(db, L, ME)], [['畫面寄的'], ['寄給自己']])
  await db.exec(`insert into relay.asn_presence(node, window_name, version, status) values ('${PC}', '另一個畫面', '0.4.0', 'online')`)
  assert.equal(sum(await t.migrate({ limit: 1 }), 'merged'), 2)
  assert.deepEqual(await all(db, `select body, from_kind, from_user, from_member from relay.room_messages where room_id = $1`, [await roomOf(db, ME, AI2)]), [{ body: '畫面寄的', from_kind: 'human', from_user: U1, from_member: `~${ME}` }])
  assert.equal(await one(db, `select user_id from relay.room_members where room_id = $1 and identity = $2`, [await roomOf(db, ME, AI2), ME]), U1)
  assert.equal(await one(db, `select archived_at is not null from relay.rooms where id = $1`, [await roomOf(db, L, ME)]), true)
  assert.equal(sum(await t.migrate({ limit: 1 }), 'merged'), 0)
})

test('#3069 已讀位置：從沒有已讀記號的對話算讀到搬進來的最後一則，待處理照樣留著；有記號的照記號，舊名字的記號也算', { skip }, async () => {
  const t = await open()
  const { db } = t
  const mark = (key, body) => db.query(`insert into relay.read_marks(user_id, key, read_at) select $1, $2, date_trunc('milliseconds', created_at) from relay.messages where body = $3 limit 1`, [U1, key, body])
  for (let i = 1; i <= 3; i++) {
    await t.tell(`甲${i}`, { at: ago(60 - i) })
    await t.tell(`乙${i}`, { at: ago(50 - i), from: [W2, 'p02'] })
    await t.tell(`丙${i}`, { at: ago(40 - i), from: [W1, 'loose'] })
  }
  await mark(P2, '乙2')
  const L = 'n:wrk9b2/loose'
  await mark(L, '丙1')
  await t.migrate()
  const at = () => Promise.all([AI1, AI2, L].map(x => readSeq(db, ME, x, ME)))
  assert.deepEqual(await at(), [3, 2, 1])
  assert.deepEqual(await waiting(db, ME, AI1, ME, PHN), ['甲1', '甲2', '甲3'], '算讀過不等於處理完')
  const P3 = 'p_00000000000000000003'
  await db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${P3}', '${T1}', '${W1}', 'loose')`)
  await t.tell('甲4', { at: ago(5) })
  await t.migrate()
  assert.deepEqual([await readSeq(db, ME, AI1, ME), await readSeq(db, ME, `p:${P3}`, ME)], [4, 1])

  await t.on(true)
  await db.query(`update relay.account_events set at = now() - interval '2 minutes' where event = 'dm_rooms_set'`)
  const news = await native(t, ME, AI1, AI1, '新路徑寄的', { node: W1 })
  await t.tell('開了以後才從舊路徑來的', {})
  await t.tell('較早寄出、較晚寫完的', { at: ago(30) })
  await t.migrate()
  assert.equal(await readSeq(db, ME, AI1, ME), news.seq - 1, '開關打開之後寄來的不可以算讀過')
  await t.on(false)
  await t.back()
  assert.deepEqual((await all(db, `select key from relay.read_marks order by key`)).map(r => r.key), [L, P2, P3].sort(), '沒有真的讀過的對話，關回去不會多一筆已讀記號')
})

test('#3069 舊信的收下時間照原樣帶進書籤；夥伴那台已經撤銷也有書籤，之後換機器才不會整段重收', { skip }, async () => {
  const t = await open()
  const { db } = t
  await t.say('做過的', { at: ago(60) })
  await t.say('沒做的', { at: ago(50) })
  await t.pull(W1, m => m.body === '做過的')
  await db.exec(`update relay.messages set delivered_at = '2026-12-01T00:00:00Z', acked_at = case when acked_at is not null then timestamptz '2026-12-01T00:01:00Z' end`)
  await db.exec(`update relay.nodes set status = 'left' where id = '${W1}'`)
  await t.migrate()
  assert.deepEqual(await all(db, `select node, acked_seq::int a, delivered_at, acked_at from relay.room_cursors where identity = '${AI1}'`),
    [{ node: W1, a: 1, delivered_at: new Date('2026-12-01T00:01:00Z'), acked_at: new Date('2026-12-01T00:01:00Z') }])
  await t.on(true)
  await db.exec(`update relay.partners set node = '${W2}' where partner_id = '${P1}'; insert into relay.roster(node, name, seen_at) values ('${W2}', 'p01', now())`)
  const got = await look(t, await roomOf(db, ME, AI1), AI1, W2, { p_pending: true })
  assert.deepEqual(got.messages.map(m => m.body), ['沒做的'])
})

test('#3069 搬完接著用新動作：開到同一個對話、在搬來的書籤上前進、舊信查得到狀態、切換前寄的重試不會多一則', { skip }, async () => {
  const t = await open()
  const { db } = t
  const key = randomUUID()
  const first = await t.say('舊一', { at: ago(60), client: key })
  for (let i = 2; i <= 4; i++) await t.say(`舊${i}`, { at: ago(60 - i) })
  await t.pull(W1, m => m.body === '舊2')
  await t.migrate()
  await t.on(true)
  const start = (from, node, peer) => t.rpc('asn_relay_pair_open', { ...who(from, node), p_peer_person: false, p_peer_partner: null, p_peer_node: null, p_peer_label: null, ...peer })
  const room = await roomOf(db, ME, AI1)
  assert.match(room, /^dm-[0-9a-f]{20}$/)
  assert.deepEqual([(await start(ME, PHN, { p_peer_partner: P1 })).room, (await start(AI1, W1, { p_peer_person: true })).room], [room, room])
  assert.equal(await one(db, `select count(*)::int from relay.rooms where kind = 'pair'`), 1)
  const todo = async () => (await look(t, room, AI1, W1, { p_pending: true })).messages.map(m => m.body)
  assert.deepEqual(await todo(), ['舊一', '舊3', '舊4'])
  const one1 = await finish(t, room, AI1, W1, [1])
  assert.deepEqual([one1.acked_seq, one1.acked_ahead], [2, []])
  await finish(t, room, AI1, W1, [4])
  assert.deepEqual(await todo(), ['舊3'])
  const post = x => t.rpc('asn_relay_pair_post', { ...who(ME, PHN), p_room: room, p_body: '舊一', ...x })
  assert.deepEqual(await post({ p_client_id: key }), { room, seq: 1, id: first, duplicate: true })
  await native(t, ME, AI1, AI1, '回舊一', { node: W1, reply: 1 })
  const state = await t.rpc('asn_relay_sent_status', { p_node: PHN, p_ids: [first] })
  assert.deepEqual(state.map(r => [r.id, !!r.delivered_at, !!r.acked_at, !!r.replied_at]), [[first, true, true, true]])
  await t.migrate()
  assert.deepEqual(await todo(), ['舊3'], '再搬一次不會把做過的變回待處理')
  assert.deepEqual(await bodies(db, ME, AI1), ['舊一', '舊2', '舊3', '舊4', '回舊一'])
})

test('#3069 新路徑已經寄出、關掉後又從舊路徑重試的同一封：認得是同一則，不多搬一則，也不多寫回一次', { skip }, async () => {
  const t = await open(UP_TO_HERE)
  const { db } = t
  const key = randomUUID()
  await t.say('先有一封', { at: ago(60) })
  await t.migrate()
  await t.on(true)
  const sent = await native(t, ME, AI1, ME, '重試的那封', { node: PHN, client: key })
  await t.on(false)
  const retry = await t.say('重試的那封', { client: key })
  assert.notEqual(retry, sent.id, '前提：舊路徑不知道新路徑寄過')
  const steps = await t.migrate()
  assert.deepEqual([sum(steps, 'known'), sum(steps, 'copied')], [1, 0])
  assert.deepEqual(await bodies(db, ME, AI1), ['先有一封', '重試的那封'])
  assert.equal(await one(db, 'select seq::int from relay.dm_legacy_ids where legacy_id = $1', [retry]), sent.seq)
  assert.equal(sum(await t.back(), 'returned'), 0)
  assert.equal(await one(db, `select count(*)::int from relay.messages where body = '重試的那封'`), 1)
})

test('#3069 關回去時寄件的夥伴已經被刪掉：信照樣寫回，名字用他以前的信上那個', { skip }, async () => {
  const t = await open()
  const { db } = t
  await t.tell('舊的', { at: ago(60) })
  await t.migrate()
  await t.on(true)
  const last = await native(t, ME, AI1, AI1, '刪掉前最後一則', { node: W1 })
  await db.exec(`delete from relay.partners where partner_id = '${P1}'`)
  await t.on(false)
  assert.equal(sum(await t.back(), 'returned'), 1)
  assert.deepEqual(await all(db, `select from_node, from_agent from relay.messages where id = $1`, [last.id]), [{ from_node: W1, from_agent: 'p01' }])
})

test('#3069 自己寄給自己的、身分認不出來的留在舊表，核對數得出來，也不會讓後面的搬不到', { skip }, async () => {
  const t = await open()
  const { db } = t
  const put = (from, fromAgent, to, toAgent, at) => db.query(`insert into relay.messages(from_node, from_agent, to_node, to_agent, body, tenant_id, created_at) values ($1, $2, $3, $4, '內容', '${T1}', $5)`, [from, fromAgent, to, toAgent, at])
  for (let i = 0; i < 7; i++) await put(PHN, null, WEB, null, ago(100 - i))
  for (let i = 0; i < 5; i++) await put(W1, '長'.repeat(130), W2, 'p02', ago(90 - i))
  await t.say('正常的', { at: ago(1) })
  await t.migrate({ limit: 2 })
  const c = await t.check()
  assert.deepEqual([c.old_letters, c.moved_letters, c.missing_letters, c.self_letters, c.unknown_letters], [13, 1, 0, 7, 5])
})

test('#3069 關回去：新寫的照舊規則寫回舊表並展開，每台不漏不重；重跑不多一列；再打開也不會搬回來', { skip }, async () => {
  const t = await open()
  const { db } = t
  const q = await t.say('舊問題', { at: ago(60) })
  await t.tell('舊答案', { at: ago(50), reply: q })
  await t.migrate()
  await t.on(true)
  await t.migrate()
  const room = await roomOf(db, ME, AI1)
  const key = randomUUID()
  const ask = await native(t, ME, AI1, ME, '新問題', { node: PHN, client: key })
  const reply = await native(t, ME, AI1, AI1, '新答案', { node: W1, reply: ask.seq })
  await finish(t, room, AI1, W1, [1])
  await finish(t, room, ME, PHN, [2, reply.seq])
  await finish(t, room, ME, PC, [2])
  await look(t, room, ME, PHN, { p_since: 0, p_mark: true })
  const AT = randomUUID()
  await db.query(`insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status, room_id, room_seq) values ($1, '${T1}', '${PHN}', 'file', 'text/plain', 'a.txt', 1, 'p/a', 'ready', $2, $3)`, [AT, room, ask.seq])
  await db.exec(`insert into relay.partner_archives(tenant_id, node, name, key) values ('${T1}', '${W1}', 'p01', '${P1}')`)
  assert.deepEqual(await t.step('dm_rollback_step', U1, null, 5), { error: 'still_on' })

  await t.on(false)
  assert.equal((await t.check()).unreturned_letters, 2)
  const steps = await t.back({ limit: 1, each: async r => {
    if (r.stage === 'return' && r.next.stage === 'return_marks') assert.deepEqual((await all(db, `select to_node from relay.messages where body like '新%' and acked_at is null`)).map(m => m.to_node).sort(), [PC, WEB, W1].sort(), '寫回的當下就標好收過的，中途來拉信也不重收')
  } })
  assert.equal(sum(steps, 'returned'), 2)
  const after = await picture(db)
  await t.back({ limit: 1 })
  assert.deepEqual(await picture(db), after)
  assert.equal((await t.check()).unreturned_letters, 0)
  assert.equal(await one(db, `select count(*)::int from relay.partner_archives where key = '${P1}'`), 1, '寫回舊信不算這位夥伴又開口')

  assert.deepEqual(await t.pull(W1), ['新問題'], '新路徑收過的舊問題不再收一次')
  assert.deepEqual(await t.pull(PHN), [])
  assert.deepEqual(await t.pull(PC), ['新答案'])
  assert.deepEqual((await t.pull(WEB)).sort(), ['新答案', '舊答案'].sort())
  const history = (await t.rpc('asn_chat_history', { p_user: U1, p_node: PHN, p_partner_node: W1, p_partner_agent: 'p01', p_partner_id: P1 })).messages
  assert.deepEqual(history.map(m => [m.dir, m.body]), [['me', '舊問題'], ['them', '舊答案'], ['me', '新問題'], ['them', '新答案']])
  assert.equal(history[2].id, ask.id)
  assert.equal(history[3].reply_to, ask.id)
  assert.deepEqual((await t.rpc('asn_relay_send_idem', { p_client_id: key, p_from_node: PHN, p_from_agent: null, p_to_node: W1, p_to_agent: 'p01', p_body: '新問題', p_reply_to: null, p_signed_user: U1, p_as_person: true })), { id: ask.id, duplicate: true }, '關回去才重試的那封不會再寄一次')
  assert.equal(await one(db, `select message_id from relay.attachments where id = $1`, [AT]), ask.id)
  assert.ok(await one(db, `select read_at >= (select at from relay.room_messages where body = '新答案') from relay.read_marks where key = '${P1}'`))

  await t.tell('關著時寄的', {})
  await t.on(true)
  const again = await t.migrate()
  assert.equal(sum(again, 'copied'), 1)
  assert.deepEqual(await bodies(db, ME, AI1), ['舊問題', '舊答案', '新問題', '新答案', '關著時寄的'])
  assert.equal(await one(db, `select room_seq::int from relay.attachments where id = $1`, [AT]), ask.seq)
})

async function returnTwoRooms(t) {
  await t.say('給一號', { at: ago(60) })
  await t.say('給二號', { at: ago(50), to: [W2, 'p02'] })
  await t.migrate()
  await t.on(true)
  for (const n of [1, 2, 3]) for (const ai of [AI1, AI2]) await native(t, ME, ai, ME, `${ai} 新${n}`, { node: PHN })
  await t.on(false)
  return sum(await t.back({ limit: 2 }), 'returned')
}
test('#3069 關回去：好幾個對話分批寫回，一則不漏', { skip }, async () => {
  const t = await open()
  assert.equal(await returnTwoRooms(t), 6)
  assert.equal((await t.check()).unreturned_letters, 0)
  assert.equal(await one(t.db, `select count(distinct body)::int from relay.messages where body like '%新%'`), 6)
})

const MUTATED = [
  ['寫回分批要連對話一起比', "(m.room_id, m.seq) > (p_after ->> 'room', (p_after ->> 'seq')::bigint)", "m.seq > (p_after ->> 'seq')::bigint", async t => await returnTwoRooms(t) < 6],
  ['開關打開過之後併進來的不重排', 'if not relay.dm_ever_on(p_user) then\n      perform relay.dm_resequence(r.id);', 'if true then\n      perform relay.dm_resequence(r.id);', async t => {
    await t.say('窗一', { at: ago(60), to: [W1, 'loose'] })
    await t.say('窗二', { at: ago(50), to: [W1, 'loose'] })
    await t.migrate()
    await t.on(true)
    await t.db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ('p_00000000000000000003', '${T1}', '${W1}', 'loose')`)
    await t.say('中間', { at: ago(55), to: [W1, 'loose'] })
    await t.db.query(`select relay.dm_copy_batch('${U1}', 90, 500, null)`)
    await t.migrate()
    return (await bodies(t.db, ME, 'p:p_00000000000000000003')).join() !== '中間,窗一,窗二'
  }],
]
for (const [why, from, to, check] of MUTATED) {
  test(`#3069 還原驗證：拿掉「${why}」就會壞`, { skip }, async () => {
    assert.equal(await check(await open()), false, '原本是對的')
    assert.equal(sql.split(from).length, 2, why)
    assert.equal(await check(await open({ mutate: { [F]: s => s.replace(from, () => to) } })), true, '拿掉就不對')
  })
}

test('#3069 附件跟著開關走：還關著時先搬信不會讓舊畫面的附件不見', { skip }, async () => {
  const t = await open()
  const { db } = t
  const id = await t.tell('附檔', { at: ago(5) })
  const AT = randomUUID()
  await db.query(`insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status, message_id) values ($1, '${T1}', '${W1}', 'file', 'text/plain', 'a.txt', 1, 'p/a', 'ready', $2)`, [AT, id])
  const where = () => all(db, 'select message_id, room_seq::int from relay.attachments')
  await t.migrate()
  assert.equal((await t.rpc('asn_relay_attach_access', { p_node: PHN, p_id: AT })).path, 'p/a')
  assert.deepEqual(await where(), [{ message_id: id, room_seq: null }])
  await t.on(true)
  assert.equal((await t.check()).attachments_left, 1)
  await t.migrate()
  assert.deepEqual(await where(), [{ message_id: null, room_seq: 1 }])
  assert.equal((await t.check()).attachments_left, 0)
  await t.on(false)
  await t.back()
  assert.deepEqual(await where(), [{ message_id: id, room_seq: null }])
})

test('#3069 只動指定的帳號；天數可以縮短；天數不合理、沒有這個帳號都明講', { skip }, async () => {
  const t = await open()
  const { db } = t
  await t.say('很久以前', { at: ago(60 * 24 * 40) })
  await t.say('最近', { at: ago(5) })
  await db.exec(`insert into relay.messages(from_node, from_agent, to_node, to_agent, body, tenant_id) values ('${QW}', 'q09', '${QW}', 'other', '乙的信', '${T2}')`)
  const run = (user, days) => one(db, `select relay.dm_migrate_step($1, '{"stage": "copy"}', $2)`, [user, days])
  assert.equal((await run(U1, 30)).copied, 1)
  assert.deepEqual(await bodies(db, ME, AI1), ['最近'])
  assert.deepEqual(await run(U1, 0), { error: 'bad_request' })
  assert.deepEqual(await run(T1, 90), { error: 'not_found' })
  assert.deepEqual(await one(db, `select relay.dm_migrate_step('${U1}', '{"stage": "return"}')`), { error: 'bad_request' })
  await t.migrate()
  assert.deepEqual(await bodies(db, ME, AI1), ['很久以前', '最近'])
  assert.equal(await one(db, `select count(*)::int from relay.rooms where tenant_id = '${T2}'`), 0)
  assert.equal((await t.check(U2)).missing_letters, 1)
  assert.equal((await all(db, 'select * from relay.dm_migration_check()')).length, 2)
})

test('#3069 量大時分批：每一批都不超過上限，兩萬則搬得完、編號連續、筆數對得上，一封卡住也不會越搬越慢', { skip }, async () => {
  const t = await open()
  const { db } = t
  const N = 20000
  await db.exec(`
    insert into relay.messages(from_node, from_agent, to_node, to_agent, body, tenant_id, created_at, person_user, owner_signed, from_partner_id, to_partner_id, acked_at)
      select case when n % 2 = 0 then '${PHN}' else w.node end, case when n % 2 = 0 then '${t.alias}' else w.win end,
             case when n % 2 = 0 then w.node else '${PHN}' end, case when n % 2 = 0 then w.win else '手機畫面' end, '第' || n, '${T1}',
             now() - interval '80 days' + n * interval '5 minutes', '${U1}', n % 2 = 0,
             case when n % 2 = 1 then w.pid end, case when n % 2 = 0 then w.pid end, case when n not in (2, 3) then now() end
        from generate_series(1, ${N}) n cross join lateral (select case when n % 4 < 3 then '${W1}' else '${W2}' end node, case when n % 4 < 3 then 'p01' else 'p02' end win, case when n % 4 < 3 then '${P1}' else '${P2}' end pid) w;
    analyze relay.messages;`)
  let last = Date.now()
  const spent = []
  const steps = await t.migrate({ limit: 1000, each: () => { spent.push(Date.now() - last); last = Date.now() } })
  const copies = steps.filter(s => s.stage === 'copy')
  assert.equal(sum(copies, 'copied'), N)
  assert.ok(copies.every(s => s.copied <= 1000 && s.scanned <= 1000))
  assert.ok(copies.length >= 20)
  assert.ok(Math.max(...spent) < 15_000, `最久的一批 ${Math.max(...spent)} 毫秒`)
  for (const r of await all(db, `select r.last_seq::int n, count(*)::int c, max(m.seq)::int s, bool_and(m.ok) ok from relay.rooms r join (select room_id, seq, at >= coalesce(lag(at) over (partition by room_id order by seq), at) ok from relay.room_messages) m on m.room_id = r.id group by r.id`)) {
    assert.deepEqual([r.c, r.s, r.ok], [r.n, r.n, true])
  }
  assert.deepEqual(await waiting(db, ME, AI1, AI1, W1), ['第2'])
  const c = await t.check()
  assert.deepEqual([c.missing_letters, c.moved_letters, c.old_pending, c.new_pending], [0, N, 2, 2])
  assert.equal(sum(await t.migrate({ limit: 1000 }), 'copied'), 0)
})

test('#3069 一般角色叫不動任何一支；後台角色只叫得動搬、退、核對三支', { skip }, async () => {
  const { db } = await open()
  const fns = await all(db, `select p.oid::regprocedure::text f, p.proname n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'relay' and p.proname = any($1)`,
    [[...sql.matchAll(/create or replace function relay\.(\w+)\(/g)].map(m => m[1])])
  assert.ok(fns.length >= 20, String(fns.length))
  const can = (role, f) => one(db, `select has_function_privilege($1, $2, 'execute')`, [role, f])
  for (const { f, n } of fns) {
    for (const role of ['anon', 'authenticated']) assert.equal(await can(role, f), false, `${role} ${f}`)
    assert.equal(await can('service_role', f), ['dm_migrate_step', 'dm_rollback_step', 'dm_migration_check'].includes(n), f)
  }
  await db.exec('grant usage on schema relay to authenticated; set role authenticated')
  try { await assert.rejects(db.query(`select relay.dm_migrate_step('${U1}')`), /permission denied/) } finally { await db.exec('reset role') }
})

test('#3069 回復檔：函式全部拿掉，搬過去的資料與開關都不動', { skip }, async () => {
  const snapshot = fs.readFileSync(SNAPSHOT_SQL, 'utf8')
  const before = await openRaw({ upto: F })
  const old = await one(before.db, snapshot)
  const t = await open(UP_TO_HERE)
  await t.say('一封', { at: ago(5) })
  await t.migrate()
  const data = await picture(t.db)
  await t.db.exec(readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`))
  assert.deepEqual(await one(t.db, snapshot), old)
  assert.deepEqual(await picture(t.db), data)
})
