import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222110000_room_card_use.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const SIG = 'public.asn_relay_room_card_use(text, text, text, bigint, text, integer, integer)'
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')

test('#5897 靜態：版本號沒撞；紀錄表收回權限、開 RLS；函式只給 service_role；回復檔拿掉函式與表；鎖的順序', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.ok(files.includes('20261222100000_invite_cards.sql'), '疊在 #5896 的「AI × 人」張數表上')
  assert.ok(F > '20261222100000_invite_cards.sql')
  assert.match(mig, /alter table relay\.room_card_log enable row level security;/)
  assert.match(mig, /revoke all on relay\.room_card_log from public, anon, authenticated;/)
  assert.ok(mig.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function ${SIG} to service_role;`))
  assert.ok(down.includes(`drop function if exists ${SIG};`))
  assert.ok(down.includes('drop table if exists relay.room_card_log;'))
  const body = code(mig)
  assert.doesNotMatch(body, /p_agent|room_caller_key/, '用夥伴編號認 AI，不用視窗名（#2479）')
  assert.doesNotMatch(body, /\b(10|99)\b/, '預設張數由 Edge 傳進來')
  const roomLock = body.indexOf('perform 1 from relay.rooms r where r.id = p_room for update;')
  const cardLock = body.indexOf('perform 1 from relay.ai_cards c where c.ai_partner = p_partner_id and c.user_id = v_user for update;')
  const ledger = body.indexOf('select l.remaining into v_done from relay.room_card_log l')
  const stillIn = body.indexOf('rm.member = v_from and rm.left_at is null')
  const create = body.indexOf('insert into relay.ai_cards')
  assert.ok(roomLock > 0 && cardLock > roomLock, '先鎖群組列再鎖張數那一列，跟發言、退群、接受邀請同方向，避免死結')
  assert.ok(ledger > roomLock, '鎖住群組列之後才查帳：同一群組的扣卡排隊，同一則不會扣兩次')
  assert.ok(stillIn > ledger && create > stillIn && cardLock > create, '先查帳、再查人還在、才建張數列並鎖它：離開的人不會先被建一份預設')
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const P1 = 'phn7a1', W1 = 'wrk9b2', WEB = 'webu2a', R3 = 'thr5d6', M2 = 'mei4e5'
const hash = s => createHash('sha256').update(s).digest('hex')
const INVITEE = `~u:${U2}`
const AI = `${W1}~網站夥伴`, AI2 = `${W1}~另一位`, AI3 = `${R3}~路人AI`, AI4 = `${M2}~小美的AI`
const PID = 'p_' + '1'.repeat(20), PID2 = 'p_' + '2'.repeat(20), PID3 = 'p_' + '3'.repeat(20), PID4 = 'p_' + '4'.repeat(20)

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
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: [AI, AI2] })
  assert.ok(g.id, JSON.stringify(g))
  await rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('c1'),
    p_invitee: 'line', p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: 2, p_exec_cards: 1,
  })
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash('c1') })).room_id, g.id)
  for (const k of [AI3, AI4]) await db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [g.id, k])
  const say = async (who, body, mentions = [AI], room = g.id) => (await db.query(`select relay.room_append($1, $2, 'member', $3, $5::text[], 'human', false, $4) s`, [room, who, body, who.startsWith('~u:') ? who.slice(3) : null, mentions])).rows[0].s
  const use = (seq, kind, node = W1, partner = PID, room = g.id, ask = 10, exec = 3) =>
    rpc('asn_relay_room_card_use', { p_node: node, p_partner_id: partner, p_room: room, p_seq: seq, p_kind: kind, p_ask_default: ask, p_exec_default: exec })
  const cards = async (partner = PID, user = U2) => {
    const r = (await db.query('select ask_cards, exec_cards from relay.ai_cards where ai_partner = $1 and user_id = $2', [partner, user])).rows[0]
    return r ? [r.ask_cards, r.exec_cards] : null
  }
  const log = async () => (await db.query('select room_id, card, action, amount, remaining, seq::int as seq, actor, ai_node, ai_partner, actor_user from relay.room_card_log order by id')).rows
  const lastLine = async () => (await db.query('select body, from_kind from relay.room_messages where room_id = $1 order by seq desc limit 1', [g.id])).rows[0]
  return { db, g, rpc, say, use, cards, log, lastLine }
}

const scenarios = {
  '邀請人的 AI 從邀請給的張數扣：少一張、回剩幾張、記一筆；群組不留小字、不敲門鈴': async w => {
    const s = await w.say(INVITEE, '首頁主視覺是哪一張？')
    const before = await w.lastLine()
    const r = await w.use(s, 'ask')
    assert.deepEqual(r, { remaining: 1 })
    assert.deepEqual(await w.cards(), [1, 1])
    assert.deepEqual(await w.cards(PID2), [2, 1], '別的 AI 不受影響')
    assert.deepEqual(await w.log(), [{ room_id: w.g.id, card: 'ask', action: 'use', amount: 1, remaining: 1, seq: Number(s), actor: AI, ai_node: W1, ai_partner: PID, actor_user: U1 }])
    assert.deepEqual(await w.lastLine(), before, '扣卡紀錄只給 AI 看，群組畫面上不多一行')
  },
  '執行卡分開算': async w => {
    const s = await w.say(INVITEE, '首頁主視覺換成春天那張吧。')
    assert.equal((await w.use(s, 'exec')).remaining, 0)
    assert.deepEqual(await w.cards(), [2, 0])
    assert.equal((await w.log())[0].card, 'exec')
  },
  '用完回 card_empty，不變成負數、不記帳、不留小字；另一個 AI 還有自己的': async w => {
    const a = await w.say(INVITEE, '一'), b = await w.say(INVITEE, '二')
    assert.equal((await w.use(a, 'exec')).remaining, 0)
    const before = await w.lastLine()
    assert.deepEqual(await w.use(b, 'exec'), { error: 'card_empty' })
    assert.deepEqual(await w.cards(), [2, 0])
    assert.equal((await w.log()).length, 1)
    assert.deepEqual(await w.lastLine(), before)
    const c = await w.say(INVITEE, '三', [AI2])
    assert.equal((await w.use(c, 'exec', W1, PID2)).remaining, 0)
  },
  '同一則重扣只扣一次，回上次的結果': async w => {
    const s = await w.say(INVITEE, '問一下')
    assert.equal((await w.use(s, 'ask')).remaining, 1)
    assert.deepEqual(await w.use(s, 'ask'), { remaining: 1, repeat: true })
    assert.deepEqual(await w.cards(), [1, 1])
    assert.equal((await w.log()).length, 1)
  },
  '別人帶進群的 AI：查不到就用預設建一份再扣': async w => {
    const s = await w.say(INVITEE, '路人幫我看一下', [AI3])
    assert.equal(await w.cards(PID3), null)
    assert.equal((await w.use(s, 'ask', R3, PID3)).remaining, 9)
    assert.deepEqual(await w.cards(PID3), [9, 3])
  },
  'AI 主人帳號上設了預設，就用主人的，不用 Edge 傳的': async w => {
    await w.db.query('update relay.tenants set card_ask_default = 4, card_exec_default = 0 where id = $1', [T3])
    const s = await w.say(INVITEE, '路人幫我看一下', [AI3])
    assert.deepEqual(await w.use(s, 'exec', R3, PID3), { error: 'card_empty' })
    assert.equal((await w.use(s, 'ask', R3, PID3)).remaining, 3)
    assert.deepEqual(await w.cards(PID3), [3, 0])
  },
  '同一個人跟同一個 AI 在兩個群組用同一份': async w => {
    const s = await w.say(INVITEE, '問一下')
    assert.equal((await w.use(s, 'ask')).remaining, 1)
    const g2 = await w.rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '第二個群', p_ai: [AI] })
    await w.db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [g2.id, INVITEE])
    const t = await w.say(INVITEE, '這邊也問一下', [AI], g2.id)
    assert.equal((await w.use(t, 'ask', W1, PID, g2.id)).remaining, 0)
    assert.deepEqual(await w.cards(), [0, 1])
  },
  '問的人是 AI 的主人：免扣，不建張數、不記帳': async w => {
    const own = await w.say(`~u:${U1}`, '我是主人')
    assert.deepEqual(await w.use(own, 'ask'), { free: true })
    const mine = await w.say(INVITEE, '我自己的 AI', [AI4])
    assert.deepEqual(await w.use(mine, 'ask', M2, PID4), { free: true })
    assert.equal(await w.cards(PID4), null)
    assert.deepEqual(await w.cards(), [2, 1])
    assert.equal((await w.log()).length, 0)
  },
  '不在群組的 AI、編號不是這台電腦的：not_member': async w => {
    const s = await w.say(INVITEE, '問一下')
    assert.deepEqual(await w.use(s, 'ask', W1, 'p_' + '9'.repeat(20)), { error: 'not_member' })
    assert.deepEqual(await w.use(s, 'ask', R3, PID), { error: 'not_member' }, '別台電腦拿別人的編號也認不到')
    assert.deepEqual(await w.use(s, 'ask', W1, null), { error: 'bad_request' })
  },
  '群組成員還記著已刪掉的夥伴編號：回 not_member，不建張數、不記帳': async w => {
    assert.equal((await w.db.query('select count(*)::int n from relay.room_members where room_id = $1 and partner_id = $2', [w.g.id, PID])).rows[0].n, 1)
    const s = await w.say(INVITEE, '問一下')
    await w.db.query('delete from relay.partners where partner_id = $1', [PID])
    assert.deepEqual(await w.use(s, 'ask'), { error: 'not_member' })
    assert.equal(await w.cards(), null)
    assert.equal((await w.log()).length, 0)
  },
  '扣誰由那則訊息決定：AI 發的、沒點名這個 AI 的、找不到的都不能扣': async w => {
    const ai = await w.say(AI, '我是 AI')
    assert.deepEqual(await w.use(ai, 'ask'), { error: 'not_found' })
    assert.deepEqual(await w.use(9999, 'ask'), { error: 'not_found' })
    const none = await w.say(INVITEE, '大家好', [])
    assert.deepEqual(await w.use(none, 'ask'), { error: 'not_found' })
    const other = await w.say(INVITEE, '問另一位', [AI2])
    assert.deepEqual(await w.use(other, 'ask'), { error: 'not_found' })
    assert.deepEqual(await w.cards(), [2, 1])
  },
  '一則點名兩個 AI：各扣自己那一份，同一個 AI 重扣仍只算一次': async w => {
    const s = await w.say(INVITEE, '兩位都看一下', [AI, AI2])
    assert.equal((await w.use(s, 'ask')).remaining, 1)
    assert.equal((await w.use(s, 'ask', W1, PID2)).remaining, 1)
    assert.deepEqual(await w.use(s, 'ask'), { remaining: 1, repeat: true })
    assert.deepEqual([await w.cards(), await w.cards(PID2)], [[1, 1], [1, 1]])
  },
  '扣過之後問的人離開，AI 重試回上次的結果；離開的人新的問題不能扣': async w => {
    const s = await w.say(INVITEE, '問一下'), t = await w.say(INVITEE, '再問一下')
    assert.equal((await w.use(s, 'ask')).remaining, 1)
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, INVITEE])
    assert.deepEqual(await w.use(s, 'ask'), { remaining: 1, repeat: true })
    assert.deepEqual(await w.use(t, 'ask'), { error: 'forbidden' })
    assert.deepEqual(await w.cards(), [1, 1])
  },
  '離開的人第一次被扣：回 forbidden，不建張數、不記帳': async w => {
    const s = await w.say(INVITEE, '路人幫我看一下', [AI3])
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, INVITEE])
    assert.deepEqual(await w.use(s, 'ask', R3, PID3), { error: 'forbidden' })
    assert.equal(await w.cards(PID3), null)
    assert.equal((await w.log()).length, 0)
  },
  '卡別、序號、預設張數不合法：bad_request': async w => {
    const s = await w.say(INVITEE, '問一下')
    assert.deepEqual(await w.use(s, 'other'), { error: 'bad_request' })
    assert.deepEqual(await w.use(0, 'ask'), { error: 'bad_request' })
    assert.deepEqual(await w.use(s, 'ask', W1, PID, w.g.id, null, 3), { error: 'bad_request' })
    assert.deepEqual(await w.use(s, 'ask', W1, PID, w.g.id, 10, -1), { error: 'bad_request' })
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

test('#5897 實跑：人對 AI 一份張數，查不到用預設建；用完不扣；同一則只扣一次；主人免扣；跨群組共用', { skip }, async () => {
  await run(mig)
})

test('#5897 還原驗證：拿掉「主人免扣」，主人那條會紅', { skip }, async () => {
  const cut = mig.replace("  if v_owner = v_user then return jsonb_build_object('free', true); end if;\n", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['問的人是 AI 的主人：免扣，不建張數、不記帳']))
})

test('#5897 還原驗證：不看主人帳號上的預設，主人設過預設那條會紅', { skip }, async () => {
  const cut = mig.replace('coalesce(t.card_ask_default, p_ask_default), coalesce(t.card_exec_default, p_exec_default)', 'p_ask_default, p_exec_default')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['AI 主人帳號上設了預設，就用主人的，不用 Edge 傳的']))
})

test('#5897 還原驗證：拿掉「同一則只扣一次」的查帳，重扣的三條會紅（唯一鍵讓第二次整筆失敗）', { skip }, async () => {
  const cut = mig.replace("  if found then return jsonb_build_object('remaining', v_done, 'repeat', true); end if;\n", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['同一則重扣只扣一次，回上次的結果', '一則點名兩個 AI：各扣自己那一份，同一個 AI 重扣仍只算一次', '扣過之後問的人離開，AI 重試回上次的結果；離開的人新的問題不能扣']))
})

test('#5897 還原驗證：拿掉「剩 0 不扣」，用完那兩條會紅', { skip }, async () => {
  const cut = mig.replace("     and (case when p_kind = 'ask' then c.ask_cards else c.exec_cards end) > 0\n", '\n')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['用完回 card_empty，不變成負數、不記帳、不留小字；另一個 AI 還有自己的', 'AI 主人帳號上設了預設，就用主人的，不用 Edge 傳的']))
})

test('#5897 還原驗證：拿掉「問的人還在群組」，離開的人那條會紅', { skip }, async () => {
  const cut = mig.replace(" and rm.member = v_from and rm.left_at is null) then", " and rm.member = v_from) then")
  assert.notEqual(cut, mig)
  await run(cut, new Set(['扣過之後問的人離開，AI 重試回上次的結果；離開的人新的問題不能扣', '離開的人第一次被扣：回 forbidden，不建張數、不記帳']))
})

test('#5897 還原驗證：先建張數列才查人還在，離開的人第一次那條會紅', { skip }, async () => {
  const check = "  if not exists (select 1 from relay.room_members rm where rm.room_id = p_room and rm.member = v_from and rm.left_at is null) then\n    return jsonb_build_object('error', 'forbidden');\n  end if;\n"
  const lock = '  perform 1 from relay.ai_cards c where c.ai_partner = p_partner_id and c.user_id = v_user for update;\n'
  assert.equal(mig.split(check).length, 2)
  const cut = mig.replace(check, '').replace(lock, lock + check)
  await run(cut, new Set(['離開的人第一次被扣：回 forbidden，不建張數、不記帳']))
})

test('#5897 還原驗證：拿掉「夥伴還在夥伴表」，成員記著已刪的夥伴編號時變成資料庫錯誤，那條會紅', { skip }, async () => {
  const cut = mig.replace("  if not exists (select 1 from relay.partners p where p.partner_id = p_partner_id) then return jsonb_build_object('error', 'not_member'); end if;\n", '')
  assert.equal(cut.split('\n').length, mig.split('\n').length - 1)
  await run(cut, new Set(['群組成員還記著已刪掉的夥伴編號：回 not_member，不建張數、不記帳']))
})
