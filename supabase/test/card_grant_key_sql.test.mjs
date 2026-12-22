import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222510000_card_grant_key.sql'
const PREV = '20261222130000_card_grant.sql'
const FN = 'public.asn_relay_group_card_grant'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const fnOf = sql => {
  const i = sql.indexOf(`create or replace function ${FN}(`)
  assert.ok(i >= 0, FN)
  return sql.slice(i, sql.indexOf('$function$;', sql.indexOf('$function$', i) + 10) + '$function$;'.length)
}

test('#5992 靜態：以補卡那一版為底，成員鍵先還原再檢查；回復檔換回上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(files.filter(f => f < F && /create or replace function\s+public\.asn_relay_group_card_grant\s*\(/i.test(readMigration(f))).at(-1), PREV)
  assert.equal(fnOf(down), fnOf(readMigration(PREV)))
  assert.match(fnOf(mig), /v_member := relay\.room_resolve_key\(p_room, p_member\);/)
  assert.doesNotMatch(fnOf(mig).slice(fnOf(mig).indexOf('\n', fnOf(mig).indexOf('v_member := '))), /\bp_member\b/, '還原之後只用還原出來的真實鍵')
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--/)
    assert.doesNotMatch(sql, /\bgrant execute\b|\brevoke\b|drop |truncate|alter table|create table|delete from/i)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const P1 = 'phn7a1', W1 = 'wrk9b2', WEB = 'webu2a', R3 = 'thr5d6'
const PID = 'p_' + '1'.repeat(20), PID3 = 'p_' + '3'.repeat(20)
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
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美'), ('${T3}', '${U3}', '阿凱');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${R3}', '阿凱的電腦', 'k4', 'bell-r3', 'member', '${T3}', '${U3}', 'active', '電腦');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via) values
      ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login');
    insert into relay.roster(node, name, engine) values ('${W1}', '網站夥伴', 'claude'), ('${R3}', '路人AI', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${PID}', '${T1}', '${W1}', '網站夥伴'), ('${PID3}', '${T3}', '${R3}', '路人AI');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: [`${W1}~網站夥伴`] })
  await rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('c1'),
    p_invitee: 'line', p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: 0, p_exec_cards: 3,
  })
  await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash('c1') })
  await db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [g.id, `${R3}~路人AI`])
  const keyOf = async member => (await db.query("select 'x:' || member_ref::text k from relay.room_members where room_id = $1 and member = $2", [g.id, member])).rows[0].k
  const viewKeys = async () => (await db.query('select relay.room_members_view($1, $2::uuid) v', [g.id, T1])).rows[0].v.map(m => m.key)
  const grant = (member, count = 5) => rpc('asn_relay_group_card_grant', {
    p_user: U1, p_node: P1, p_room: g.id, p_member: member, p_ai_partner: PID, p_kind: 'ask', p_count: count,
    p_max: 99, p_set: false, p_ask_default: 10, p_exec_default: 3,
  })
  const cards = async () => (await db.query('select ask_cards, exec_cards from relay.ai_cards where ai_partner = $1 and user_id = $2', [PID, U2])).rows.map(r => [r.ask_cards, r.exec_cards])[0] ?? null
  const logMember = async () => (await db.query("select member from relay.room_card_log where action = 'grant' order by id")).rows.map(r => r.member)
  const lastLine = async () => (await db.query('select body from relay.room_messages where room_id = $1 order by seq desc limit 1', [g.id])).rows[0].body
  return { db, g, keyOf, viewKeys, grant, cards, logMember, lastLine }
}

test('#5992 實跑：用成員清單上的鍵 x:<代號> 補卡，跟用真實鍵補的一樣，紀錄記真實鍵', { skip }, async () => {
  const w = await world()
  const key = await w.keyOf(`~u:${U2}`)
  assert.ok((await w.viewKeys()).includes(key), '補卡收的鍵就是成員清單上給的那一把')
  assert.equal((await w.grant(key)).remaining, 5)
  assert.deepEqual(await w.cards(), [5, 3])
  assert.equal(await w.lastLine(), '小明 幫 小美 補了 5 張詢問卡，給 網站夥伴 用。')
  assert.equal((await w.grant(`~u:${U2}`, 1)).remaining, 6, '舊的真實鍵照樣能用')
  assert.deepEqual(await w.logMember(), [`~u:${U2}`, `~u:${U2}`])
})

test('#5992 實跑：鍵還原不出群組裡的真人就 not_found，張數不動', { skip }, async () => {
  const w = await world()
  assert.deepEqual(await w.grant('x:99999999-9999-9999-9999-999999999999'), { error: 'not_found' })
  assert.deepEqual(await w.grant(await w.keyOf(`${R3}~路人AI`)), { error: 'not_found' }, '別人的 AI 的代號還原出來不是真人')
  await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, `~u:${U2}`])
  assert.deepEqual(await w.grant(await w.keyOf(`~u:${U2}`)), { error: 'not_found' }, '已離開的人')
  assert.deepEqual(await w.cards(), [0, 3], '接受邀請帶的張數沒動')
})

test('#5992 實跑：自己的鍵照樣擋', { skip }, async () => {
  const w = await world()
  assert.deepEqual(await w.grant(`~u:${U1}`), { error: 'bad_request' })
})

test('#5992 還原驗證：沒套本 migration 時 x: 的鍵被當成不合法（拿掉修正會紅）', { skip }, async () => {
  const w = await world(null)
  assert.deepEqual(await w.grant(await w.keyOf(`~u:${U2}`)), { error: 'bad_request' })
})

test('#5992 回復檔：套完再回復，x: 的鍵又不收', { skip }, async () => {
  const w = await world()
  await w.db.exec(down)
  assert.deepEqual(await w.grant(await w.keyOf(`~u:${U2}`)), { error: 'bad_request' })
  assert.equal((await w.grant(`~u:${U2}`)).remaining, 5)
})
