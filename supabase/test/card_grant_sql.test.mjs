import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222130000_card_grant.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const SIG = 'public.asn_relay_group_card_grant(uuid, text, text, text, text, text, integer, integer)'

test('#5907 靜態：版本號沒撞、排在扣卡之後；只給 service_role；回復檔拿掉函式；上限由 Edge 傳進來', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.ok(F > '20261222120000_card_read.sql')
  assert.ok(mig.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function ${SIG} to service_role;`))
  assert.ok(down.includes(`drop function if exists ${SIG};`))
  assert.doesNotMatch(mig, /\b99\b/, '上限只在 Edge 的 CARDS_MAX')
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const P1 = 'phn7a1', W1 = 'wrk9b2', WEB = 'webu2a', WEB3 = 'webu3c'
const hash = s => createHash('sha256').update(s).digest('hex')
const INVITEE = `~u:${U2}`, VIEWER = `~u:${U3}`
const PID = 'p_' + '1'.repeat(20), PID2 = 'p_' + '2'.repeat(20), PID3 = 'p_' + '3'.repeat(20)
const R3 = 'thr5d6'

async function world(sql = mig) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
  if (sql) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美'), ('${T3}', '${U3}', '阿凱');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${R3}', '阿凱的電腦', 'k4', 'bell-r3', 'member', '${T3}', '${U3}', 'active', '電腦');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via) values
      ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login'),
      ('${WEB3}', 'LINE', 'web:y', 'bell-web3', 'web', 'member', 'LINE', 'active', '${T3}', '${U3}', 'web', 'web-login');
    insert into relay.roster(node, name, engine) values ('${W1}', '網站夥伴', 'claude'), ('${W1}', '另一位', 'claude'), ('${R3}', '路人AI', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${PID}', '${T1}', '${W1}', '網站夥伴'), ('${PID2}', '${T1}', '${W1}', '另一位'), ('${PID3}', '${T3}', '${R3}', '路人AI');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: [`${W1}~網站夥伴`, `${W1}~另一位`] })
  const invite = (c, perm) => rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
    p_invitee: 'line', p_perm: perm, p_ai_note: null, p_consent_version: perm === 'view' ? null : '2993-v9', p_ask_cards: 0, p_exec_cards: 3,
  })
  await invite('c1', 'ask')
  await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash('c1') })
  await invite('c3', 'view')
  await rpc('asn_relay_group_invite_accept', { p_user: U3, p_node: WEB3, p_code_hash: hash('c3') })
  const grant = (member, kind, count, user = U1, node = P1, max = 99, ai = PID) => rpc('asn_relay_group_card_grant', { p_user: user, p_node: node, p_room: g.id, p_member: member, p_ai_partner: ai, p_kind: kind, p_count: count, p_max: max })
  const cards = async (ai = PID) => (await db.query('select ask_cards, exec_cards from relay.room_cards where room_id = $1 and member = $2 and ai_partner = $3', [g.id, INVITEE, ai])).rows[0] ?? null
  const start = async () => (await db.query('select ask_cards, exec_cards from relay.room_members where room_id = $1 and member = $2', [g.id, INVITEE])).rows[0]
  const log = async () => (await db.query("select card, action, amount, remaining, seq, actor, actor_user, ai_node, ai_partner from relay.room_card_log where action = 'grant' order by id")).rows
  const lastLine = async () => (await db.query('select body, from_kind from relay.room_messages where room_id = $1 order by seq desc limit 1', [g.id])).rows[0]
  return { db, g, grant, cards, start, log, lastLine }
}

const scenarios = {
  '邀請人補給指定的 AI：只加那個 AI 那一份、記一筆、群組留一行': async w => {
    assert.equal((await w.grant(INVITEE, 'ask', 5)).remaining, 5)
    assert.deepEqual(await w.cards(), { ask_cards: 5, exec_cards: 3 })
    assert.equal(await w.cards(PID2), null, '另一個 AI 沒動')
    assert.deepEqual(await w.start(), { ask_cards: 0, exec_cards: 3 }, '起始張數不動')
    assert.deepEqual(await w.log(), [{ card: 'ask', action: 'grant', amount: 5, remaining: 5, seq: null, actor: `~u:${U1}`, actor_user: U1, ai_node: W1, ai_partner: PID }])
    const line = await w.lastLine()
    assert.equal(line.from_kind, 'system')
    assert.match(line.body, /^小明 幫 .+ 補了 5 張詢問卡，給 網站夥伴 用。$/)
  },
  '用過的 AI 從剩下的張數往上加': async w => {
    await w.db.query('insert into relay.room_cards (room_id, member, ai_node, ai_partner, ask_cards, exec_cards) values ($1, $2, $3, $4, 0, 1)', [w.g.id, INVITEE, W1, PID2])
    await w.db.query('insert into relay.room_cards (room_id, member, ai_node, ai_partner, ask_cards, exec_cards) values ($1, $2, $3, $4, 6, 1)', [w.g.id, INVITEE, W1, PID])
    assert.equal((await w.grant(INVITEE, 'exec', 2, U1, P1, 99, PID2)).remaining, 3)
    assert.deepEqual(await w.cards(PID2), { ask_cards: 0, exec_cards: 3 })
    assert.deepEqual(await w.cards(), { ask_cards: 6, exec_cards: 1 }, '另一個 AI 已有的那一列不變')
  },
  '補完超過上限：cards_over_max，不改張數': async w => {
    assert.equal((await w.grant(INVITEE, 'exec', 96)).remaining, 99)
    assert.equal((await w.grant(INVITEE, 'exec', 1)).error, 'cards_over_max')
    assert.deepEqual(await w.cards(), { ask_cards: 0, exec_cards: 99 })
    assert.equal((await w.grant(INVITEE, 'exec', 1, U1, P1, 99, PID2)).remaining, 4, '上限是每個 AI 各算')
  },
  '別人不能補：受邀者自己、別的成員與主持人': async w => {
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5, U2, WEB), { error: 'forbidden' })
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5, U3, WEB3), { error: 'forbidden' })
    await w.db.query("update relay.room_members set role = 'admin' where room_id = $1 and member = $2", [w.g.id, VIEWER])
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5, U3, WEB3), { error: 'forbidden' }, '別的主持人也不能補')
    assert.equal(await w.cards(), null)
  },
  '只能補真人受邀者；AI、沒有卡片制度的人不行': async w => {
    assert.deepEqual(await w.grant(`${W1}~網站夥伴`, 'ask', 5), { error: 'forbidden' })
    assert.deepEqual(await w.grant(VIEWER, 'ask', 5), { error: 'no_cards' })
  },
  '只能補給邀請人自己、還在群組裡的 AI': async w => {
    await w.db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [w.g.id, `${R3}~路人AI`])
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5, U1, P1, 99, PID3), { error: 'not_found' }, '別人的 AI')
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5, U1, P1, 99, 'p_' + '9'.repeat(20)), { error: 'not_found' }, '不在群組的編號')
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, `${W1}~另一位`])
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5, U1, P1, 99, PID2), { error: 'not_found' }, '已離開的 AI')
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5, U1, P1, 99, null), { error: 'bad_request' })
    assert.equal((await w.db.query('select count(*)::int n from relay.room_cards')).rows[0].n, 0)
  },
  '受邀者離開後不能補': async w => {
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, INVITEE])
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5), { error: 'forbidden' })
  },
  '用別人的節點不能補；張數不合法 bad_request': async w => {
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5, U1, WEB), { error: 'forbidden' })
    assert.deepEqual(await w.grant(INVITEE, 'ask', 0), { error: 'bad_request' })
    assert.deepEqual(await w.grant(INVITEE, 'other', 1), { error: 'bad_request' })
  },
}

const run = async (sql, red) => {
  for (const [name, fn] of Object.entries(scenarios)) {
    const outcome = await fn(await world(sql)).then(() => 'green', e => {
      if (red) return 'red'
      e.message = `${name}：${e.message}`
      throw e
    })
    if (red) assert.equal(outcome, red.has(name) ? 'red' : 'green', name)
  }
}

test('#5907 實跑：邀請人補卡、上限、別人不能補、AI 與只看的人不能補、離開後不能補', { skip }, async () => {
  await run(mig)
})

test('#5907 還原驗證：拿掉「只有邀請人」的檢查，別人不能補與 AI 那兩條會紅', { skip }, async () => {
  const cut = mig.replace(' and rm.invited_by = p_user', '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['別人不能補：受邀者自己、別的成員與主持人', '只能補真人受邀者；AI、沒有卡片制度的人不行']))
})

test('#5907 還原驗證：拿掉上限檢查，超過上限那條會紅', { skip }, async () => {
  const cut = mig.replace("  if v_cur + p_count > p_max then return jsonb_build_object('error', 'cards_over_max', 'max', p_max, 'remaining', v_cur); end if;\n", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['補完超過上限：cards_over_max，不改張數']))
})

test('#5907 還原驗證：拿掉「只補邀請人自己的 AI」，別人的 AI 那條會紅', { skip }, async () => {
  const cut = mig.replace("\n     and public.asn_user_owns_node(p_user, split_part(a.member, '~', 1))", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['只能補給邀請人自己、還在群組裡的 AI']))
})

test('#5907 還原驗證：補卡不分 AI（同一台電腦的列一起加），用過的 AI 與上限各算那兩條會紅', { skip }, async () => {
  const cut = mig.replace("   where c.room_id = p_room and c.member = p_member and c.ai_node = split_part(v_ai, '~', 1) and c.ai_partner = p_ai_partner\n  returning", "   where c.room_id = p_room and c.member = p_member and c.ai_node = split_part(v_ai, '~', 1)\n  returning")
  assert.notEqual(cut, mig)
  await run(cut, new Set(['用過的 AI 從剩下的張數往上加', '補完超過上限：cards_over_max，不改張數']))
})
