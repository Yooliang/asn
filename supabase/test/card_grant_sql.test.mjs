import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222130000_card_grant.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const SIG = 'public.asn_relay_group_card_grant(uuid, text, text, text, text, text, integer, integer, boolean, integer, integer)'
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')

test('#5907 靜態：版本號沒撞、排在讀張數之後；只給 service_role；回復檔拿掉函式並換回紀錄表的檢查；上限與預設由 Edge 傳進來；先鎖群組列', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.ok(F > '20261222120000_card_read.sql')
  assert.ok(mig.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function ${SIG} to service_role;`))
  assert.ok(down.includes(`drop function if exists ${SIG};`))
  assert.ok(down.includes("check (action in ('use', 'grant'))"))
  const body = code(mig)
  assert.doesNotMatch(body, /\b(10|99)\b/, '上限與預設只在 Edge 的 card_quota.ts')
  const roomLock = body.indexOf('perform 1 from relay.rooms r where r.id = p_room for update;')
  const cardLock = body.indexOf('from relay.ai_cards c where c.ai_partner = p_ai_partner and c.user_id = v_target for update;')
  assert.ok(roomLock > 0 && cardLock > roomLock, '先鎖群組列再鎖張數那一列，跟發言、退群、扣卡同方向，避免死結')
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const P1 = 'phn7a1', W1 = 'wrk9b2', WEB = 'webu2a', WEB3 = 'webu3c', R3 = 'thr5d6'
const hash = s => createHash('sha256').update(s).digest('hex')
const INVITEE = `~u:${U2}`, OTHER = `~u:${U3}`
const PID = 'p_' + '1'.repeat(20), PID2 = 'p_' + '2'.repeat(20), PID3 = 'p_' + '3'.repeat(20)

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
  const invite = (c, ask, exec) => rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
    p_invitee: 'line', p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: ask, p_exec_cards: exec,
  })
  await invite('c1', 0, 3)
  await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash('c1') })
  await invite('c3', 0, 0)
  await rpc('asn_relay_group_invite_accept', { p_user: U3, p_node: WEB3, p_code_hash: hash('c3') })
  await db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [g.id, `${R3}~路人AI`])
  await db.query('delete from relay.ai_cards where ai_partner = $1', [PID2])
  const grant = (member, kind, count, o = {}) => rpc('asn_relay_group_card_grant', {
    p_user: o.user ?? U1, p_node: o.node ?? P1, p_room: g.id, p_member: member, p_ai_partner: 'ai' in o ? o.ai : PID, p_kind: kind, p_count: count,
    p_max: 99, p_set: o.set ?? false, p_ask_default: 10, p_exec_default: 3,
  })
  const cards = async (ai = PID, user = U2) => {
    const r = (await db.query('select ask_cards, exec_cards from relay.ai_cards where ai_partner = $1 and user_id = $2', [ai, user])).rows[0]
    return r ? [r.ask_cards, r.exec_cards] : null
  }
  const log = async () => (await db.query("select card, action, amount, remaining, seq, actor, actor_user, ai_node, ai_partner from relay.room_card_log where action <> 'use' order by id")).rows
  const lastLine = async () => (await db.query('select body, from_kind from relay.room_messages where room_id = $1 order by seq desc limit 1', [g.id])).rows[0]
  return { db, g, grant, cards, log, lastLine }
}

const scenarios = {
  'AI 主人補給指定的 AI：只加那個 AI 那一份、記一筆、群組留一行': async w => {
    assert.equal((await w.grant(INVITEE, 'ask', 5)).remaining, 5)
    assert.deepEqual(await w.cards(), [5, 3])
    assert.equal(await w.cards(PID2), null, '另一個 AI 沒動')
    assert.deepEqual(await w.log(), [{ card: 'ask', action: 'grant', amount: 5, remaining: 5, seq: null, actor: `~u:${U1}`, actor_user: U1, ai_node: W1, ai_partner: PID }])
    const line = await w.lastLine()
    assert.equal(line.from_kind, 'system')
    assert.match(line.body, /^小明 幫 .+ 補了 5 張詢問卡，給 網站夥伴 用。$/)
  },
  '還沒建立的：從 AI 主人的預設算起再加；主人設過預設就用主人的': async w => {
    assert.equal((await w.grant(INVITEE, 'exec', 2, { ai: PID2 })).remaining, 5)
    assert.deepEqual(await w.cards(PID2), [10, 5])
    await w.db.query('update relay.tenants set card_ask_default = 1, card_exec_default = 0 where id = $1', [T1])
    await w.db.query('delete from relay.ai_cards where ai_partner = $1', [PID2])
    assert.equal((await w.grant(INVITEE, 'exec', 2, { ai: PID2 })).remaining, 2)
    assert.deepEqual(await w.cards(PID2), [1, 2])
  },
  '直接改成某個張數，可以改成 0（只能看）': async w => {
    assert.equal((await w.grant(INVITEE, 'exec', 0, { set: true })).remaining, 0)
    assert.deepEqual(await w.cards(), [0, 0])
    assert.deepEqual((await w.log()).map(l => [l.action, l.amount, l.remaining]), [['set', 0, 0]])
    assert.match((await w.lastLine()).body, /^小明 把 .+ 對 網站夥伴 的執行卡改成 0 張。$/)
    assert.deepEqual(await w.grant(INVITEE, 'ask', 0), { error: 'bad_request' }, '用加的至少 1 張')
    assert.deepEqual(await w.grant(INVITEE, 'ask', 100, { set: true }), { error: 'bad_request' }, '改成的張數也不能超過上限')
  },
  '補完超過上限：cards_over_max，不改張數；上限每個 AI 各算': async w => {
    assert.equal((await w.grant(INVITEE, 'exec', 96)).remaining, 99)
    assert.deepEqual(await w.grant(INVITEE, 'exec', 1), { error: 'cards_over_max', max: 99, remaining: 99 })
    assert.deepEqual(await w.cards(), [0, 99])
    assert.equal((await w.grant(INVITEE, 'exec', 1, { ai: PID2 })).remaining, 4)
  },
  '補的人要是那個 AI 的主人：受邀者自己、別人都不能補': async w => {
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5, { user: U3, node: WEB3 }), { error: 'forbidden' })
    assert.deepEqual(await w.grant(OTHER, 'ask', 5, { user: U2, node: WEB }), { error: 'forbidden' })
    assert.deepEqual(await w.cards(), [0, 3])
  },
  '別人帶進群的 AI 由它的主人補，不用是邀請人': async w => {
    assert.equal((await w.grant(INVITEE, 'ask', 2, { user: U3, node: WEB3, ai: PID3 })).remaining, 12)
    assert.deepEqual(await w.cards(PID3), [12, 3])
  },
  '只能補給群組裡的人；不能補給自己、AI、已離開的人': async w => {
    assert.deepEqual(await w.grant(`~u:${U1}`, 'ask', 5), { error: 'bad_request' })
    assert.deepEqual(await w.grant(`${W1}~網站夥伴`, 'ask', 5), { error: 'bad_request' })
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, INVITEE])
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5), { error: 'not_found' })
  },
  '只能補給還在群組裡、有夥伴編號的 AI': async w => {
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5, { ai: 'p_' + '9'.repeat(20) }), { error: 'not_found' })
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, `${W1}~另一位`])
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5, { ai: PID2 }), { error: 'not_found' })
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5, { ai: null }), { error: 'bad_request' })
    assert.equal(await w.cards(PID2), null)
  },
  '群組成員還記著已刪掉的夥伴編號：not_found，不建張數、不記帳、不留一行': async w => {
    assert.equal((await w.db.query('select count(*)::int n from relay.room_members where room_id = $1 and partner_id = $2', [w.g.id, PID])).rows[0].n, 1)
    await w.db.query('delete from relay.partners where partner_id = $1', [PID])
    const before = await w.lastLine()
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5), { error: 'not_found' })
    assert.equal(await w.cards(), null)
    assert.deepEqual(await w.log(), [])
    assert.deepEqual(await w.lastLine(), before)
  },
  '補的人已離開群組：not_member；用別人的節點：forbidden': async w => {
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5, { node: WEB }), { error: 'forbidden' })
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, `~u:${U1}`])
    assert.deepEqual(await w.grant(INVITEE, 'ask', 5), { error: 'not_member' })
  },
  '卡別、預設張數不合法：bad_request': async w => {
    assert.deepEqual(await w.grant(INVITEE, 'other', 1), { error: 'bad_request' })
    assert.deepEqual((await w.db.query("select public.asn_relay_group_card_grant($1, $2, $3, $4, $5, 'ask', 1, 99, false, null, 3) r", [U1, P1, w.g.id, INVITEE, PID])).rows[0].r, { error: 'bad_request' })
  },
}

const run = async (sql, red) => {
  for (const [name, fn] of Object.entries(scenarios)) {
    const outcome = await (await openWorld(() => world(sql)))(fn).then(() => 'green', e => {
      if (red) return 'red'
      e.message = `${name}：${e.message}`
      throw e
    })
    if (red) assert.equal(outcome, red.has(name) ? 'red' : 'green', name)
  }
}

test('#5907 實跑：AI 主人補卡或改成某個張數、上限、查不到用預設、別人不能補', { skip }, async () => {
  await run(mig)
})

test('#5907 還原驗證：拿掉「要是那個 AI 的主人」，別人不能補那條會紅', { skip }, async () => {
  const cut = mig.replace("  if relay.ai_owner(split_part(v_ai, '~', 1)) is distinct from p_user then return jsonb_build_object('error', 'forbidden'); end if;\n", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['補的人要是那個 AI 的主人：受邀者自己、別人都不能補']))
})

test('#5907 還原驗證：拿掉上限檢查，超過上限那條會紅', { skip }, async () => {
  const cut = mig.replace("  if not p_set and v_cur + p_count > p_max then\n    return jsonb_build_object('error', 'cards_over_max', 'max', p_max, 'remaining', v_cur);\n  end if;\n", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['補完超過上限：cards_over_max，不改張數；上限每個 AI 各算']))
})

test('#5907 還原驗證：不看主人帳號上的預設，主人設過預設那條會紅', { skip }, async () => {
  const cut = mig.replace('coalesce(t.card_ask_default, p_ask_default), coalesce(t.card_exec_default, p_exec_default)', 'p_ask_default, p_exec_default')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['還沒建立的：從 AI 主人的預設算起再加；主人設過預設就用主人的']))
})

test('#5907 還原驗證：「改成」當成「加上」，改成 0 那條會紅', { skip }, async () => {
  const cut = mig.replaceAll(' when p_set then p_count else ', ' when false then p_count else ')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['直接改成某個張數，可以改成 0（只能看）']))
})

test('#5907 還原驗證：拿掉「夥伴還在夥伴表」，成員記著已刪的夥伴編號時變成資料庫錯誤，那條會紅', { skip }, async () => {
  const cut = mig.replace(' or not exists (select 1 from relay.partners p where p.partner_id = p_ai_partner)', '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['群組成員還記著已刪掉的夥伴編號：not_found，不建張數、不記帳、不留一行']))
})
