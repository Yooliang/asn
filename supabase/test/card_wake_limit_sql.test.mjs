import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222600000_card_wake_limit.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const fnOf = (sql, head) => {
  const i = sql.toLowerCase().indexOf(`create or replace function ${head}(`)
  assert.ok(i >= 0, head)
  const open = sql.indexOf('$function$', i)
  return sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length)
}

test('#5926 靜態：發言與回覆版只多帶預設張數參數、叫醒判斷多知道發言者；回復檔換回上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.ok(F > '20261222410000_attach_reject.sql')
  const prevPost = fnOf(readMigration('20261222140000_view_can_post.sql'), 'public.asn_relay_room_post')
  const wantPost = prevPost
    .replace('p_signed_user uuid DEFAULT NULL::uuid)', 'p_signed_user uuid DEFAULT NULL::uuid, p_ask_default integer DEFAULT NULL::integer, p_exec_default integer DEFAULT NULL::integer)')
    .replace('relay.room_wake_filter(p_room, v_st, v_rt, v_mentions)', 'relay.room_wake_filter(p_room, v_st, v_rt, v_mentions, v_key, p_ask_default, p_exec_default)')
  assert.notEqual(wantPost, prevPost)
  assert.equal(fnOf(mig, 'public.asn_relay_room_post'), wantPost)
  assert.equal(fnOf(down, 'public.asn_relay_room_post'), prevPost)
  const prevReply = fnOf(readMigration('20261024140000_reply_quote.sql'), 'public.asn_relay_room_post_reply')
    .split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
  const wantReply = prevReply
    .replace('p_reply_to_seq bigint DEFAULT NULL::bigint)', 'p_reply_to_seq bigint DEFAULT NULL::bigint, p_ask_default integer DEFAULT NULL::integer, p_exec_default integer DEFAULT NULL::integer)')
    .replace('public.asn_relay_room_post(p_node, p_agent, p_room, p_body, v_mentions, p_owner, p_signed_user)',
      'public.asn_relay_room_post(p_node, p_agent, p_room, p_body, v_mentions, p_owner, p_signed_user, p_ask_default, p_exec_default)')
  assert.notEqual(wantReply, prevReply)
  assert.equal(fnOf(mig, 'public.asn_relay_room_post_reply'), wantReply)
  assert.equal(fnOf(down, 'public.asn_relay_room_post_reply'), prevReply)
  const prevWake = fnOf(readMigration('20261025030000_always_mentionable.sql'), 'relay.room_wake_filter')
  assert.equal(fnOf(down, 'relay.room_wake_filter'), prevWake)
  assert.match(mig, /drop function if exists relay\.room_wake_filter\(text, uuid, uuid, text\[\]\);/)
  assert.match(mig, /revoke all on function relay\.room_wake_filter\(text, uuid, uuid, text\[\], text, integer, integer\) from public, anon, authenticated;/)
  assert.match(mig, /grant execute on function public\.asn_relay_room_post\(text, text, text, text, text\[\], boolean, uuid, integer, integer\) to service_role;/)
  assert.match(mig, /grant execute on function public\.asn_relay_room_post_reply\(text, text, text, text, text\[\], boolean, uuid, bigint, integer, integer\) to service_role;/)
  assert.match(down, /drop function if exists relay\.room_wake_filter\(text, uuid, uuid, text\[\], text, integer, integer\);/)
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const P1 = 'phn7a1', W1 = 'wrk9b2', WEB = 'webu2a', WEB3 = 'webu3c', R3 = 'thr5d6'
const hash = s => createHash('sha256').update(s).digest('hex')
const INVITEE = `~u:${U2}`
const PID = 'p_' + '1'.repeat(20), PID2 = 'p_' + '2'.repeat(20), PID3 = 'p_' + '3'.repeat(20)
const AI = `${W1}~網站夥伴`, AI2 = `${W1}~另一位`, AI3 = `${R3}~路人AI`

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
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: [AI, AI2] })
  assert.ok(g.id, JSON.stringify(g))
  const invite = c => rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
    p_invitee: 'line', p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: 10, p_exec_cards: 3,
  })
  await invite('c1')
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash('c1') })).room_id, g.id)
  await invite('c3')
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U3, p_node: WEB3, p_code_hash: hash('c3') })).room_id, g.id)
  await db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [g.id, AI3])
  const post = (mentions, body = '問一下') => rpc('asn_relay_room_post', {
    p_node: WEB, p_agent: null, p_room: g.id, p_body: body, p_mentions: mentions, p_owner: false, p_signed_user: U2,
    p_ask_default: 10, p_exec_default: 3,
  })
  const setCards = (ask, exec, partner = PID, user = U2, node = W1) => db.query(`insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, $4, $5)
    on conflict (ai_partner, user_id) do update set ask_cards = excluded.ask_cards, exec_cards = excluded.exec_cards`, [partner, user, node, ask, exec])
  const seedHourly = async (n, target = AI) => {
    for (let i = 0; i < n; i++) await db.query('insert into relay.room_wakes (room_id, target, from_tenant) values ($1, $2, $3)', [g.id, target, T2])
  }
  const wakes = async () => (await db.query('select target, from_member, card, partner_id from relay.room_wakes order by id')).rows
  return { db, g, rpc, post, setCards, seedHourly, wakes }
}

const scenarios = {
  '有卡的受邀者點名邀請人的 AI：第 11 次以後照樣叫醒': async w => {
    await w.setCards(5, 0)
    await w.seedHourly(10)
    const r = await w.post([AI])
    assert.deepEqual(r.suppressed, [])
    const card = (await w.wakes()).filter(x => x.card)
    assert.equal(card.length, 1)
    assert.equal(card[0].from_member, INVITEE)
    assert.equal(card[0].partner_id, PID)
  },
  '兩種卡都是 0：不叫醒，被點名的 AI 讀到 wake_ok=false，也不記叫醒紀錄': async w => {
    await w.setCards(0, 0)
    const before = (await w.wakes()).length
    const r = await w.post([AI], '卡用完了')
    assert.deepEqual(r.suppressed, [AI])
    assert.equal((await w.wakes()).length, before)
    const read = await w.rpc('asn_relay_group_read', {
      p_node: W1, p_agent: '網站夥伴', p_room: w.g.id, p_since: 0, p_limit: 50, p_owner: false, p_tail: false, p_mark: false, p_signed_user: null,
    })
    assert.equal(read.messages.find(m => m.body === '卡用完了').wake_ok, false)
  },
  'AI 一直不扣卡：叫醒次數到剩下張數就停；扣一張後又能叫': async w => {
    await w.setCards(2, 0)
    const first = await w.post([AI], '第一問')
    assert.deepEqual(first.suppressed, [])
    assert.deepEqual((await w.post([AI], '第二問')).suppressed, [])
    assert.deepEqual((await w.post([AI], '第三問')).suppressed, [AI])
    const used = await w.rpc('asn_relay_room_card_use', {
      p_node: W1, p_partner_id: PID, p_room: w.g.id, p_seq: first.seq, p_kind: 'ask', p_ask_default: 10, p_exec_default: 3,
    })
    assert.equal(used.remaining, 1, JSON.stringify(used))
    await w.db.query("update relay.room_card_log set at = at - interval '1 second'")
    assert.deepEqual((await w.post([AI], '扣卡後再問')).suppressed, [])
    assert.deepEqual((await w.post([AI], '再問就停')).suppressed, [AI])
  },
  '還沒建立可用額度算有預設張數；主人預設設成 0 就不叫醒': async w => {
    await w.db.query('delete from relay.ai_cards where ai_partner = $1 and user_id = $2', [PID, U2])
    await w.seedHourly(10)
    assert.deepEqual((await w.post([AI])).suppressed, [])
    await w.db.query("delete from relay.room_wakes where card")
    await w.db.query('update relay.tenants set card_ask_default = 0, card_exec_default = 0 where id = $1', [T1])
    assert.deepEqual((await w.post([AI], '預設是零')).suppressed, [AI])
  },
  '受邀者點名別人帶來的 AI 也看可用額度': async w => {
    await w.setCards(0, 0, PID3, U2, R3)
    assert.deepEqual((await w.post([AI3])).suppressed, [AI3])
    await w.setCards(1, 0, PID3, U2, R3)
    await w.seedHourly(10, AI3)
    assert.deepEqual((await w.post([AI3], '有卡再問')).suppressed, [])
  },
  'AI 叫 AI、沒有夥伴編號的 AI：照舊每小時上限': async w => {
    await w.seedHourly(10)
    const byAi = await w.rpc('asn_relay_room_post', {
      p_node: R3, p_agent: '路人AI', p_room: w.g.id, p_body: 'AI 問 AI', p_mentions: [AI], p_owner: false, p_signed_user: null,
      p_ask_default: 10, p_exec_default: 3,
    })
    assert.deepEqual(byAi.suppressed, [AI])
    await w.db.query('delete from relay.partners where partner_id = $1', [PID2])
    await w.db.query('update relay.room_members set partner_id = null where room_id = $1 and member = $2', [w.g.id, AI2])
    await w.seedHourly(10, AI2)
    assert.deepEqual((await w.post([AI2])).suppressed, [AI2])
  },
  '照卡片放行的叫醒不佔別人每小時的額度': async w => {
    await w.setCards(20, 0)
    for (let i = 0; i < 11; i++) assert.deepEqual((await w.post([AI], '第' + i + '問')).suppressed, [])
    const byAi = await w.rpc('asn_relay_room_post', {
      p_node: R3, p_agent: '路人AI', p_room: w.g.id, p_body: 'AI 問 AI', p_mentions: [AI], p_owner: false, p_signed_user: null,
      p_ask_default: 10, p_exec_default: 3,
    })
    assert.deepEqual(byAi.suppressed, [])
  },
  '主人問自己的 AI 不受影響': async w => {
    await w.seedHourly(10)
    const r = await w.rpc('asn_relay_room_post', {
      p_node: P1, p_agent: null, p_room: w.g.id, p_body: '主人問', p_mentions: [AI], p_owner: false, p_signed_user: U1,
      p_ask_default: 10, p_exec_default: 3,
    })
    assert.deepEqual(r.suppressed, [])
  },
  '舊 Edge 沒傳預設張數：照每小時上限，不放寬': async w => {
    await w.setCards(5, 0)
    await w.seedHourly(10)
    const r = await w.rpc('asn_relay_room_post', {
      p_node: WEB, p_agent: null, p_room: w.g.id, p_body: '舊版發言', p_mentions: [AI], p_owner: false, p_signed_user: U2,
    })
    assert.deepEqual(r.suppressed, [AI])
  },
  '回覆版發言也走卡片判斷': async w => {
    const seed = await w.post([], '先說一句')
    await w.setCards(0, 0)
    const reply = () => w.rpc('asn_relay_room_post_reply', {
      p_node: WEB, p_agent: null, p_room: w.g.id, p_body: '回覆問', p_mentions: [AI], p_owner: false, p_signed_user: U2,
      p_reply_to_seq: seed.seq, p_ask_default: 10, p_exec_default: 3,
    })
    assert.deepEqual((await reply()).suppressed, [AI])
    await w.setCards(5, 0)
    await w.seedHourly(10)
    assert.deepEqual((await reply()).suppressed, [])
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

test('#5926 實跑：有卡不受每小時上限、卡用完不叫醒、安全網擋住不扣卡的叫醒', { skip }, async () => {
  await run(mig)
})

test('#5926 還原驗證：拿掉卡片放行，有卡的情境會紅、照舊上限的情境不紅', { skip }, async () => {
  const cut = mig.replace('if v_total is not null then', 'if false then')
  assert.notEqual(cut, mig)
  await run(cut, new Set([
    '有卡的受邀者點名邀請人的 AI：第 11 次以後照樣叫醒',
    '兩種卡都是 0：不叫醒，被點名的 AI 讀到 wake_ok=false，也不記叫醒紀錄',
    'AI 一直不扣卡：叫醒次數到剩下張數就停；扣一張後又能叫',
    '還沒建立可用額度算有預設張數；主人預設設成 0 就不叫醒',
    '受邀者點名別人帶來的 AI 也看可用額度',
    '照卡片放行的叫醒不佔別人每小時的額度',
    '回覆版發言也走卡片判斷',
  ]))
})

test('#5926 還原驗證：拿掉安全網，不扣卡那條會紅', { skip }, async () => {
  const cut = mig.replace('if v_used >= v_total then', 'if false then')
  assert.notEqual(cut, mig)
  await run(cut, new Set([
    '兩種卡都是 0：不叫醒，被點名的 AI 讀到 wake_ok=false，也不記叫醒紀錄',
    'AI 一直不扣卡：叫醒次數到剩下張數就停；扣一張後又能叫',
    '還沒建立可用額度算有預設張數；主人預設設成 0 就不叫醒',
    '受邀者點名別人帶來的 AI 也看可用額度',
    '回覆版發言也走卡片判斷',
  ]))
})

test('#5926 還原驗證：卡片叫醒也算進每小時額度，不佔別人額度那條會紅', { skip }, async () => {
  const cut = mig.replaceAll('and not w.card', '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['照卡片放行的叫醒不佔別人每小時的額度']))
})

test('#5926 還原驗證：沒套本 migration 時，帶預設張數的發言都叫不動', { skip }, async () => {
  await run('', new Set(Object.keys(scenarios)))
})

test('#5926 回復檔實跑：套上這張再套回復檔，有卡也照每小時上限', { skip }, async () => {
  const w = await world(mig + '\n' + down)
  await w.setCards(5, 0)
  await w.seedHourly(10)
  const r = await w.rpc('asn_relay_room_post', {
    p_node: WEB, p_agent: null, p_room: w.g.id, p_body: '回復後問', p_mentions: [AI], p_owner: false, p_signed_user: U2,
  })
  assert.deepEqual(r.suppressed, [AI])
})
