import { closeAtEnd, fastPGlite, track, useThenClose } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261226230000_invite_cards_later_ai.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const W1 = 'wrk9b2', R3 = 'thr5d6', WEB = 'webu2a'
const MINE = `${W1}~網站夥伴`, MINE2 = `${W1}~另一位`, OTHERS = `${R3}~路人AI`
const PID = 'p_' + '1'.repeat(20), PID2 = 'p_' + '2'.repeat(20), PID3 = 'p_' + '3'.repeat(20)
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

async function world(sql) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (sql) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '邀請人'), ('${T2}', '${U2}', '客戶'), ('${T3}', '${U3}', '阿凱');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${R3}', '阿凱的電腦', 'k4', 'bell-r3', 'member', '${T3}', '${U3}', 'active', '電腦');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via)
      values ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login');
    insert into relay.roster(node, name, engine) values ('${W1}', '網站夥伴', 'claude'), ('${W1}', '另一位', 'claude'), ('${R3}', '路人AI', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${PID}', '${T1}', '${W1}', '網站夥伴'), ('${PID2}', '${T1}', '${W1}', '另一位'), ('${PID3}', '${T3}', '${R3}', '路人AI');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: W1, p_name: '案子', p_ai: [] })
  assert.ok(g.id, JSON.stringify(g))
  const invite = async (c, ask, exec) => {
    const r = await rpc('asn_relay_group_invite_create', {
      p_user: U1, p_node: W1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
      p_invitee: 'line', p_perm: null, p_ai_note: null, p_consent_version: null, p_ask_cards: ask, p_exec_cards: exec,
    })
    assert.ok(r.id, JSON.stringify(r))
    const a = await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash(c) })
    assert.equal(a.room_id, g.id, JSON.stringify(a))
  }
  const bring = async (key, user = U1, node = W1) => assert.equal((await rpc('asn_relay_group_ai_add', { p_user: user, p_node: node, p_room: g.id, p_keys: [key] })).added, 1)
  const take = async key => assert.ok(!(await rpc('asn_relay_group_ai_remove', { p_user: U1, p_node: W1, p_room: g.id, p_key: key })).error)
  const leave = async () => assert.ok(!(await rpc('asn_relay_group_leave', { p_user: U2, p_node: WEB, p_room: g.id })).error)
  const quota = async () => Object.fromEntries((await db.query('select ai_partner, ask_cards, exec_cards from relay.ai_cards where user_id = $1 order by ai_partner', [U2])).rows.map(r => [r.ai_partner, [r.ask_cards, r.exec_cards]]))
  const ask = async (key, pid) => {
    const seq = (await db.query("select relay.room_append($1, $2, 'member', '請問', array[$3], 'human', false, null) s", [g.id, `~u:${U2}`, key])).rows[0].s
    return rpc('asn_relay_room_card_use', { p_node: key.split('~')[0], p_room: g.id, p_seq: seq, p_partner_id: pid, p_kind: 'ask', p_ask_default: 10, p_exec_default: 3 })
  }
  return { db, g, invite, bring, take, leave, quota, ask }
}

const ZERO = '邀請填 0、0，之後才帶進來的 AI 也是 0、0：客戶叫不動它'
const FIVE = '邀請填 5、1，之後帶進來的 AI 是 5、1；別人帶進來的照那位主人的預設'
const NULLS = '沒填張數的舊邀請照舊用預設'
const KEPT = '主人改過的張數、用剩的張數，拿掉再帶進來都不會被蓋掉'
const GONE = '客戶已經退出群組：之後帶進來的 AI 不替他建'
const TWICE = '同一位客戶退出又用新邀請進來：照最近那張邀請'
const MORE = '這個 AI 在別的群組已經給過這位客戶張數：第一次帶進來時加上去，跟接受邀請時一樣'
const MOVED = '同一個 AI 換了視窗名再進來：不算第一次，不多給'
const scenarios = {
  [ZERO]: async w => {
    await w.invite('c1', 0, 0); await w.bring(MINE)
    assert.deepEqual(await w.quota(), { [PID]: [0, 0] })
    assert.deepEqual(await w.ask(MINE, PID), { error: 'card_empty' })
  },
  [FIVE]: async w => {
    await w.invite('c1', 5, 1); await w.bring(MINE); await w.bring(MINE2)
    await w.db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [w.g.id, OTHERS])
    assert.deepEqual(await w.quota(), { [PID]: [5, 1], [PID2]: [5, 1] })
    assert.equal((await w.ask(MINE, PID)).remaining, 4)
    assert.equal((await w.ask(OTHERS, PID3)).remaining, 9)
  },
  [NULLS]: async w => {
    await w.invite('c1', null, null); await w.bring(MINE)
    assert.deepEqual(await w.quota(), {})
    assert.equal((await w.ask(MINE, PID)).remaining, 9)
  },
  [KEPT]: async w => {
    await w.invite('c1', 5, 1); await w.bring(MINE)
    await w.db.query('update relay.ai_cards set ask_cards = 2, exec_cards = 7 where ai_partner = $1', [PID])
    await w.take(MINE); await w.bring(MINE)
    assert.deepEqual(await w.quota(), { [PID]: [2, 7] })
  },
  [GONE]: async w => {
    await w.invite('c1', 5, 1); await w.leave(); await w.bring(MINE)
    assert.deepEqual(await w.quota(), {})
  },
  [TWICE]: async w => {
    await w.invite('c1', 5, 1); await w.leave(); await w.invite('c2', 0, 2); await w.bring(MINE)
    assert.deepEqual(await w.quota(), { [PID]: [0, 2] })
  },
  [MORE]: async w => {
    await w.db.query('insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, 2, 0)', [PID, U2, W1])
    await w.invite('c1', 5, 1); await w.bring(MINE)
    assert.deepEqual(await w.quota(), { [PID]: [7, 1] })
  },
  [MOVED]: async w => {
    await w.invite('c1', 5, 1); await w.bring(MINE)
    await w.db.query("insert into relay.room_members(room_id, member, partner_id, role, joined_via) values ($1, $2, $3, 'member', 'manual')", [w.g.id, `${W1}~新名字`, PID])
    assert.deepEqual(await w.quota(), { [PID]: [5, 1] })
  },
}

async function run(sql, red = []) {
  const got = []
  for (const [title, fn] of Object.entries(scenarios)) {
    const w = await world(sql)
    try { await useThenClose(w, fn) } catch (e) {
      if (!red.includes(title)) { e.message = `${title}：${e.message}`; throw e }
      got.push(title)
    }
  }
  assert.deepEqual(got, red)
}

test('#7770 實跑：邀請填的張數也管到之後帶進來的 AI，只管發邀請那個人自己的', { skip }, () => run(mig))

test('#7770 沒有這支：填 0 的照樣叫得動，八條裡有六條會紅；回復檔拿得乾淨', { skip }, async () => {
  const before = [ZERO, FIVE, KEPT, TWICE, MORE, MOVED]
  await run('', before)
  await run(mig + down, before)
})

test('#7770 還原驗證：不看是誰發的邀請、不看人還在不在、不分是不是第一次帶進來，各自會紅', { skip }, async () => {
  const cut = (a, b) => { assert.ok(mig.includes(a), a); return mig.replace(a, b) }
  await run(cut('x.created_by_user = relay.ai_owner(v_node) and ', ''), [FIVE])
  await run(cut('\n     and relay.room_human_member(new.room_id, i.used_by_user) is not null', ''), [GONE])
  await run(cut('\n    where v_first', ''), [KEPT, MOVED])
  await run(cut("tg_op = 'INSERT' and not exists (", 'not exists ('), [KEPT])
  await run(cut("v_first := tg_op = 'INSERT' and", "v_first := false and"), [MORE])
  await run(cut('x.used_at desc', 'x.used_at'), [TWICE])
})

test('#7770 換電腦接手改到成員列時不重發：本來就在群組裡的不算新帶進來', { skip }, async () => {
  const w = await world(mig)
  await w.bring(MINE); await w.invite('c1', null, null)
  await w.db.query('update relay.person_invites set ask_cards = 5, exec_cards = 1')
  await w.db.query('update relay.room_members set left_at = null where member = $1', [MINE])
  assert.deepEqual(await w.quota(), {})
  const roles = (await w.db.query("select has_function_privilege('authenticated', 'relay.room_ai_invited_cards()', 'execute') r")).rows[0].r
  assert.equal(roles, false)
})
