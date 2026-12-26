import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261223100000_line_push.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()

test('#4408 靜態：兩支函式只給 service_role，兩張表開 RLS、不給外部；回復檔全拿掉；沒有註釋', () => {
  for (const fn of ['asn_relay_line_push_claim(text, bigint, integer)', 'asn_relay_line_push_result(bigint, text, text)']) {
    assert.ok(mig.includes(`revoke all on function public.${fn} from public, anon, authenticated;`), fn)
    assert.ok(mig.includes(`grant execute on function public.${fn} to service_role;`), fn)
    assert.ok(down.includes(`drop function if exists public.${fn};`), fn)
  }
  for (const t of ['relay.line_push_state', 'relay.line_push_log']) {
    assert.ok(mig.includes(`alter table ${t} enable row level security;`), t)
    assert.ok(mig.includes(`revoke all on ${t} from public, anon, authenticated;`), t)
    assert.ok(down.includes(`drop table if exists ${t};`), t)
  }
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222', U3 = '33333333-3333-4333-8333-333333333333'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001', T2 = 'aaaaaaaa-0000-4000-8000-000000000002', T3 = 'aaaaaaaa-0000-4000-8000-000000000003'
const PHN = 'phn7a1', W1 = 'wrk9b2', Q2 = 'oth3c4', Q3 = 'oth5d6'
const L2 = 'U' + '2'.repeat(32), L3 = 'U' + '3'.repeat(32)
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
  if (sql) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '邀請人'), ('${T2}', '${U2}', '受邀者一'), ('${T3}', '${U3}', '受邀者二');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${Q2}', 'LINE 一', 'k3', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('${Q3}', 'LINE 二', 'k4', 'bell-q3', 'member', '${T3}', '${U3}', 'active', '手機');
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', 'p01', 'claude', now());
    insert into relay.line_identities(line_user_id, user_id, auth_email) values ('${L2}', '${U2}', 'line-2@x.y'), ('${L3}', '${U3}', 'line-3@x.y');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  assert.ok(g.id, JSON.stringify(g))
  for (const [u, n, code] of [[U2, Q2, 'one'], [U3, Q3, 'two']]) {
    await rpc('asn_relay_group_invite_create', {
      p_user: U1, p_node: PHN, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(code),
      p_invitee: null, p_perm: 'view', p_ai_note: null, p_consent_version: null,
    })
    assert.ok((await rpc('asn_relay_group_invite_accept', { p_user: u, p_node: n, p_code_hash: hash(code) })).room_id)
  }
  const ai = async body => Number((await rpc('asn_relay_room_post', { p_node: W1, p_agent: 'p01', p_room: g.id, p_body: body, p_mentions: [], p_owner: false, p_signed_user: null })).seq)
  const say = async (u, n, body) => Number((await rpc('asn_relay_room_post', { p_node: n, p_agent: null, p_room: g.id, p_body: body, p_mentions: [], p_owner: false, p_signed_user: u })).seq)
  const read = (u, n) => rpc('asn_relay_group_read', { p_node: n, p_agent: null, p_room: g.id, p_since: 0, p_limit: 50, p_owner: false, p_tail: true, p_mark: true, p_signed_user: u })
  const claim = async (seq, max = 5) => rpc('asn_relay_line_push_claim', { p_room: g.id, p_seq: seq, p_day_max: max })
  const to = async (seq, max) => ((await claim(seq, max)).targets ?? []).map(t => t.to).sort()
  return { db, g, rpc, ai, say, read, claim, to }
}

test('#4408 實跑：AI 發言推給還在群組、有綁 LINE 的人；受邀者自己說的不推給自己', { skip }, async () => {
  const w = await world()
  assert.deepEqual(await w.to(await w.ai('有新進度')), [L2, L3])
  await w.read(U2, Q2)
  await w.read(U3, Q3)
  assert.deepEqual(await w.to(await w.say(U2, Q2, '我看到了')), [L3])
})

test('#4408 實跑：未讀期間只推一則，讀過之後才會再推；同一則不推兩次', { skip }, async () => {
  const w = await world()
  const s1 = await w.ai('第一則')
  assert.deepEqual(await w.to(s1), [L2, L3])
  assert.deepEqual(await w.to(s1), [], '同一則再問一次不再推')
  assert.deepEqual(await w.to(await w.ai('第二則')), [], '兩人都還沒讀')
  await w.read(U2, Q2)
  assert.deepEqual(await w.to(await w.ai('第三則')), [L2], '只有讀過的人會再收到')
})

test('#4408 實跑：離開群組的人不推；沒有這則或開頭紀錄回空；參數不對回 bad_request', { skip }, async () => {
  const w = await world()
  await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, `~u:${U3}`])
  assert.deepEqual(await w.to(await w.ai('有人離開了')), [L2])
  assert.deepEqual(await w.claim(9999), { targets: [] })
  const seq = await w.ai('變成開頭紀錄')
  await w.db.query('update relay.room_messages set is_seed = true where room_id = $1 and seq = $2', [w.g.id, seq])
  await w.read(U2, Q2)
  assert.deepEqual(await w.claim(seq), { targets: [] })
  assert.deepEqual(await w.rpc('asn_relay_line_push_claim', { p_room: w.g.id, p_seq: 0, p_day_max: 5 }), { error: 'bad_request' })
  assert.deepEqual(await w.rpc('asn_relay_line_push_claim', { p_room: w.g.id, p_seq: seq, p_day_max: 0 }), { error: 'bad_request' })
})

test('#4408 實跑：每人每天有上限，失敗的不算數；結果只能寫一次', { skip }, async () => {
  const w = await world()
  const first = await w.claim(await w.ai('第一則'), 1)
  assert.equal(first.targets.length, 2)
  const id2 = first.targets.find(t => t.to === L2).id, id3 = first.targets.find(t => t.to === L3).id
  assert.deepEqual(await w.rpc('asn_relay_line_push_result', { p_id: id2, p_result: 'sent', p_error: null }), { ok: true })
  assert.deepEqual(await w.rpc('asn_relay_line_push_result', { p_id: id3, p_result: 'failed', p_error: 'http_400' }), { ok: true })
  assert.deepEqual(await w.rpc('asn_relay_line_push_result', { p_id: id2, p_result: 'failed', p_error: null }), { error: 'not_found' })
  assert.deepEqual(await w.rpc('asn_relay_line_push_result', { p_id: id2, p_result: 'pending', p_error: null }), { error: 'bad_request' })
  await w.read(U2, Q2)
  await w.read(U3, Q3)
  assert.deepEqual(await w.to(await w.ai('第二則'), 1), [L3], '送出過的人今天到上限，失敗的那位不算')
  const log = (await w.db.query('select result, error from relay.line_push_log where id = $1', [id3])).rows[0]
  assert.deepEqual(log, { result: 'failed', error: 'http_400' })
})

test('#4408 實跑：邀請人有綁 LINE 時也收得到別人的話，自己說的不推給自己', { skip }, async () => {
  const w = await world()
  const L1 = 'U' + '1'.repeat(32)
  await w.db.query("insert into relay.line_identities(line_user_id, user_id, auth_email) values ($1, $2, 'line-1@x.y')", [L1, U1])
  const own = await w.say(U1, PHN, '我是邀請人')
  assert.deepEqual(await w.to(own), [L2, L3])
  await w.read(U2, Q2)
  await w.read(U3, Q3)
  assert.deepEqual(await w.to(await w.say(U2, Q2, '收到')), [L1, L3])
})

test('#4408 實跑：邀請人同時登記成 ~owner 與 ~u:，用哪一個身分說話都不推給自己；~owner 也收得到別人的話', { skip }, async () => {
  const w = await world()
  const L1 = 'U' + '1'.repeat(32)
  await w.db.query("insert into relay.line_identities(line_user_id, user_id, auth_email) values ($1, $2, 'line-1@x.y')", [L1, U1])
  await w.db.query("update relay.nodes set role = 'owner' where id = $1", [PHN])
  await w.db.query("insert into relay.room_members(room_id, member) values ($1, '~owner')", [w.g.id])
  const asOwner = await w.rpc('asn_relay_room_post', { p_node: PHN, p_agent: null, p_room: w.g.id, p_body: '舊路線', p_mentions: [], p_owner: true, p_signed_user: null })
  assert.equal(asOwner.from, '~owner')
  assert.deepEqual(await w.to(Number(asOwner.seq)), [L2, L3])
  await w.read(U2, Q2)
  await w.read(U3, Q3)
  assert.deepEqual(await w.to(await w.say(U1, PHN, '簽章路線')), [L2, L3])
  await w.db.query("delete from relay.room_members where room_id = $1 and member = $2", [w.g.id, `~u:${U1}`])
  await w.read(U2, Q2)
  await w.read(U3, Q3)
  assert.deepEqual(await w.to(await w.say(U2, Q2, '只剩 ~owner')), [L1, L3])
})

test('#4408 還原驗證：沒套這張時找不到函式；套上再套回復檔，函式與表都不在', { skip }, async () => {
  for (const sql of ['', mig + '\n' + down]) {
    const w = await world(sql)
    await assert.rejects(w.claim(1), /asn_relay_line_push_claim/)
    assert.equal((await w.db.query("select to_regclass('relay.line_push_log') r")).rows[0].r, null)
  }
})
