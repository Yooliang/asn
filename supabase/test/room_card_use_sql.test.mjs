import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222110000_room_card_use.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const SIG = 'public.asn_relay_room_card_use(text, text, text, bigint, text)'
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')

test('#5897 靜態：版本號沒撞；新表收回權限、開 RLS；函式只給 service_role；回復檔拿掉函式與表', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.ok(files.includes('20261222100000_invite_cards.sql'), '疊在 #5896 的張數欄位上')
  assert.ok(F > '20261222100000_invite_cards.sql')
  assert.match(mig, /alter table relay\.room_card_log enable row level security;/)
  assert.match(mig, /revoke all on relay\.room_card_log from public, anon, authenticated;/)
  assert.ok(mig.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function ${SIG} to service_role;`))
  assert.ok(down.includes(`drop function if exists ${SIG};`))
  assert.ok(down.includes('drop table if exists relay.room_card_log;'))
  assert.doesNotMatch(code(mig), /p_agent|room_caller_key/, '用夥伴編號認 AI，不用視窗名（#2479）')
  const body = code(mig)
  const roomLock = body.indexOf('perform 1 from relay.rooms r where r.id = p_room for update;')
  const memberLock = body.indexOf('perform 1 from relay.room_members rm where rm.room_id = p_room and rm.member = v_from for update;')
  const ledger = body.indexOf('select l.remaining into v_done from relay.room_card_log l')
  assert.ok(roomLock > 0 && memberLock > roomLock, '先鎖群組列再鎖受邀者那一列，跟發言、退群同方向，避免死結')
  assert.ok(ledger > memberLock, '鎖住受邀者那一列之後才查帳，同時兩次才不會都扣')
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const P1 = 'phn7a1', W1 = 'wrk9b2', WEB = 'webu2a', R3 = 'thr5d6', M2 = 'mei4e5'
const hash = s => createHash('sha256').update(s).digest('hex')
const INVITEE = `~u:${U2}`
const AI = `${W1}~網站夥伴`, AI2 = `${W1}~另一位`
const PID = 'p_' + '1'.repeat(20), PID2 = 'p_' + '2'.repeat(20), PID3 = 'p_' + '3'.repeat(20), PID4 = 'p_' + '4'.repeat(20)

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
      ('${R3}', '阿凱的電腦', 'k4', 'bell-r3', 'member', '${T3}', '${U3}', 'active', '電腦'),
      ('${M2}', '小美的電腦', 'k5', 'bell-m2', 'member', '${T2}', '${U2}', 'active', '電腦');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via)
      values ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login');
    insert into relay.roster(node, name, engine) values ('${W1}', '網站夥伴', 'claude'), ('${W1}', '另一位', 'claude'), ('${R3}', '路人AI', 'claude'), ('${M2}', '小美的AI', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${PID}', '${T1}', '${W1}', '網站夥伴'), ('${PID2}', '${T1}', '${W1}', '另一位'), ('${PID3}', '${T3}', '${R3}', '路人AI'), ('${PID4}', '${T2}', '${M2}', '小美的AI');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: [`${W1}~網站夥伴`, `${W1}~另一位`] })
  assert.ok(g.id, JSON.stringify(g))
  await rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('c1'),
    p_invitee: 'line', p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: 2, p_exec_cards: 1,
  })
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash('c1') })).room_id, g.id)
  const say = async (who, body, mentions = [AI]) => (await db.query(`select relay.room_append($1, $2, 'member', $3, $5::text[], 'human', false, $4) s`, [g.id, who, body, who.startsWith('~u:') ? who.slice(3) : null, mentions])).rows[0].s
  const use = (seq, kind, node = W1, partner = PID) => rpc('asn_relay_room_card_use', { p_node: node, p_partner_id: partner, p_room: g.id, p_seq: seq, p_kind: kind })
  const cards = async (partner = PID) => (await db.query('select ask_cards, exec_cards from relay.room_cards where room_id = $1 and member = $2 and ai_node = $3 and ai_partner = $4', [g.id, INVITEE, W1, partner])).rows[0] ?? null
  const start = async () => (await db.query('select ask_cards, exec_cards from relay.room_members where room_id = $1 and member = $2', [g.id, INVITEE])).rows[0]
  const log = async () => (await db.query('select card, action, amount, remaining, seq::int as seq, actor, ai_node, ai_partner from relay.room_card_log order by id')).rows
  const lastLine = async () => (await db.query("select body, from_kind from relay.room_messages where room_id = $1 order by seq desc limit 1", [g.id])).rows[0]
  return { db, g, say, use, cards, start, log, lastLine }
}

const scenarios = {
  '邀請人的 AI 扣得到：從起始張數建它自己那一列再少一張、回剩幾張、記一筆、群組留一行小字': async w => {
    const s = await w.say(INVITEE, '首頁主視覺是哪一張？')
    assert.equal(await w.cards(), null, '還沒用過就沒有列')
    const r = await w.use(s, 'ask')
    assert.equal(r.remaining, 1, JSON.stringify(r))
    assert.ok(Array.isArray(r.bell_topics))
    assert.deepEqual(await w.cards(), { ask_cards: 1, exec_cards: 1 })
    assert.deepEqual(await w.start(), { ask_cards: 2, exec_cards: 1 }, '起始張數不動')
    assert.equal(await w.cards(PID2), null, '別的 AI 不受影響')
    assert.deepEqual(await w.log(), [{ card: 'ask', action: 'use', amount: 1, remaining: 1, seq: Number(s), actor: AI, ai_node: W1, ai_partner: PID }])
    const line = await w.lastLine()
    assert.equal(line.from_kind, 'system')
    assert.match(line.body, /^網站夥伴 用了 .+ 1 張詢問卡。$/)
    assert.doesNotMatch(line.body, /剩/)
  },
  '執行卡分開算': async w => {
    const s = await w.say(INVITEE, '首頁主視覺換成春天那張吧。')
    assert.equal((await w.use(s, 'exec')).remaining, 0)
    assert.deepEqual(await w.cards(), { ask_cards: 2, exec_cards: 0 })
    assert.match((await w.lastLine()).body, /1 張執行卡。$/)
  },
  '用完回 card_empty，不變成負數、不記帳、不留小字': async w => {
    const a = await w.say(INVITEE, '一'), b = await w.say(INVITEE, '二')
    assert.equal((await w.use(a, 'exec')).remaining, 0)
    const before = await w.lastLine()
    assert.deepEqual(await w.use(b, 'exec'), { error: 'card_empty' })
    assert.deepEqual(await w.cards(), { ask_cards: 2, exec_cards: 0 })
    assert.equal((await w.log()).length, 1)
    assert.deepEqual(await w.lastLine(), before)
    const c = await w.say(INVITEE, '三', [AI2])
    assert.equal((await w.use(c, 'exec', W1, PID2)).remaining, 0, '這個 AI 用完，另一個 AI 還有自己的')
  },
  '同一則重扣只扣一次，回上次的結果': async w => {
    const s = await w.say(INVITEE, '問一下')
    assert.equal((await w.use(s, 'ask')).remaining, 1)
    assert.deepEqual(await w.use(s, 'ask'), { remaining: 1, repeat: true })
    assert.deepEqual(await w.cards(), { ask_cards: 1, exec_cards: 1 })
    assert.equal((await w.log()).length, 1)
  },
  '不是邀請人的 AI：forbidden，一張都不扣': async w => {
    const s = await w.say(INVITEE, '問一下')
    await w.db.query('update relay.room_members set invited_by = $1 where room_id = $2 and member = $3', [U3, w.g.id, INVITEE])
    assert.deepEqual(await w.use(s, 'ask'), { error: 'forbidden' })
    assert.equal(await w.cards(), null)
  },
  '不在群組的 AI、編號不是這台電腦的：not_member': async w => {
    const s = await w.say(INVITEE, '問一下')
    assert.deepEqual(await w.use(s, 'ask', R3, PID3), { error: 'not_member' })
    assert.deepEqual(await w.use(s, 'ask', W1, 'p_' + '9'.repeat(20)), { error: 'not_member' })
    assert.deepEqual(await w.use(s, 'ask', R3, PID), { error: 'not_member' }, '別台電腦拿別人的編號也認不到')
    assert.deepEqual(await w.use(s, 'ask', W1, null), { error: 'bad_request' })
  },
  '扣誰由那則訊息決定：主人自己或 AI 發的話不能扣': async w => {
    const own = await w.say(`~u:${U1}`, '我是主人')
    assert.deepEqual(await w.use(own, 'ask'), { error: 'forbidden' })
    const ai = await w.say(AI, '我是 AI')
    assert.deepEqual(await w.use(ai, 'ask'), { error: 'not_found' })
    assert.deepEqual(await w.use(9999, 'ask'), { error: 'not_found' })
    assert.equal(await w.cards(), null)
  },
  '沒點名這個 AI 的那則不能扣': async w => {
    const s = await w.say(INVITEE, '大家好', [])
    assert.deepEqual(await w.use(s, 'ask'), { error: 'not_found' })
    const other = await w.say(INVITEE, '問另一位', [AI2])
    assert.deepEqual(await w.use(other, 'ask'), { error: 'not_found' })
    assert.equal((await w.use(other, 'ask', W1, PID2)).remaining, 1)
  },
  '一則點名兩個 AI：各扣自己那一份，同一個 AI 重扣仍只算一次': async w => {
    const s = await w.say(INVITEE, '兩位都看一下', [AI, AI2])
    assert.equal((await w.use(s, 'ask')).remaining, 1)
    assert.equal((await w.use(s, 'ask', W1, PID2)).remaining, 1)
    assert.deepEqual(await w.use(s, 'ask'), { remaining: 1, repeat: true })
    assert.deepEqual(await w.cards(), { ask_cards: 1, exec_cards: 1 })
    assert.deepEqual(await w.cards(PID2), { ask_cards: 1, exec_cards: 1 })
    const t = await w.say(INVITEE, '再問一次', [AI, AI2])
    assert.equal((await w.use(t, 'ask')).remaining, 0)
    assert.equal((await w.use(t, 'ask', W1, PID2)).remaining, 0)
    assert.deepEqual(await w.log().then(l => l.map(x => [x.ai_partner, x.remaining])), [[PID, 1], [PID2, 1], [PID, 0], [PID2, 0]])
  },
  '沒有卡片制度的人：no_cards': async w => {
    const s = await w.say(INVITEE, '問一下')
    await w.db.query('update relay.room_members set ask_cards = null where room_id = $1 and member = $2', [w.g.id, INVITEE])
    assert.deepEqual(await w.use(s, 'ask'), { error: 'no_cards' })
    assert.equal((await w.use(s, 'exec')).remaining, 0)
  },
  '扣過之後受邀者離開，AI 重試回上次的結果': async w => {
    const s = await w.say(INVITEE, '問一下')
    assert.equal((await w.use(s, 'ask')).remaining, 1)
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, INVITEE])
    assert.deepEqual(await w.use(s, 'ask'), { remaining: 1, repeat: true })
  },
  '電腦沒登記主人的 AI 不能扣（跟讀張數、補卡同一個判斷）': async w => {
    const s = await w.say(INVITEE, '問一下')
    await w.db.query('update relay.nodes set owner_user = null where id = $1', [W1])
    assert.deepEqual(await w.use(s, 'ask'), { error: 'forbidden' })
    assert.equal(await w.cards(), null)
  },
  '受邀者自己的 AI 不能扣受邀者的卡': async w => {
    await w.db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [w.g.id, `${M2}~小美的AI`])
    const s = await w.say(INVITEE, '幫我看一下', [`${M2}~小美的AI`])
    assert.deepEqual(await w.use(s, 'ask', M2, PID4), { error: 'forbidden' })
    assert.equal((await w.db.query('select count(*)::int n from relay.room_cards')).rows[0].n, 0)
  },
  '已離開的人不能再扣': async w => {
    const s = await w.say(INVITEE, '問一下')
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, INVITEE])
    assert.deepEqual(await w.use(s, 'ask'), { error: 'forbidden' })
  },
  '卡別與序號不合法：bad_request': async w => {
    const s = await w.say(INVITEE, '問一下')
    assert.deepEqual(await w.use(s, 'other'), { error: 'bad_request' })
    assert.deepEqual(await w.use(0, 'ask'), { error: 'bad_request' })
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

test('#5897 實跑：邀請人的 AI 扣卡、用完不扣、同一則只扣一次、別人的 AI 與離開的人被拒', { skip }, async () => {
  await run(mig)
})

test('#5897 還原驗證：拿掉「只有邀請人」的檢查，不是邀請人、主人自己、電腦沒登記主人、受邀者自己的 AI 那四條會紅，其餘仍綠', { skip }, async () => {
  const cut = mig.replace(' and public.asn_user_owns_node(rm.invited_by, p_node)', '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['不是邀請人的 AI：forbidden，一張都不扣', '扣誰由那則訊息決定：主人自己或 AI 發的話不能扣', '電腦沒登記主人的 AI 不能扣（跟讀張數、補卡同一個判斷）', '受邀者自己的 AI 不能扣受邀者的卡']))
})

test('#5897 還原驗證：拿掉「同一則只扣一次」的查帳，重扣的三條會紅（唯一鍵讓第二次整筆失敗）', { skip }, async () => {
  const cut = mig.replace("  if found then return jsonb_build_object('remaining', v_done, 'repeat', true); end if;\n", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['同一則重扣只扣一次，回上次的結果', '一則點名兩個 AI：各扣自己那一份，同一個 AI 重扣仍只算一次', '扣過之後受邀者離開，AI 重試回上次的結果']))
})

test('#5897 還原驗證：扣卡不分 AI（同一人的列一起扣），一則點名兩個 AI 那條會紅', { skip }, async () => {
  const cut = mig.replace(' and c.ai_node = p_node and c.ai_partner = p_partner_id\n', '\n')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['一則點名兩個 AI：各扣自己那一份，同一個 AI 重扣仍只算一次']))
})

test('#5897 還原驗證：拿掉「剩 0 不扣」，用完那條會紅', { skip }, async () => {
  const cut = mig.replace("     and (case when p_kind = 'ask' then c.ask_cards else c.exec_cards end) > 0\n", '\n')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['用完回 card_empty，不變成負數、不記帳、不留小字']))
})
