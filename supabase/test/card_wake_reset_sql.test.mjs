import { track, closeAtEnd, fastPGlite, useThenClose } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261223520000_card_wake_reset.sql'
const PREV = '20261222600000_card_wake_limit.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const fnOf = (sql, head) => {
  const i = sql.toLowerCase().indexOf(`create or replace function ${head}(`)
  assert.ok(i >= 0, head)
  const open = sql.indexOf('$function$', i)
  return sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length)
}
const OLD_SINCE = "l.action = 'use';"
const NEW_SINCE = "l.action in ('use', 'grant', 'set');"

test('#6334 靜態：叫醒判斷只改安全網的歸零點，補卡與改張數也算；回復檔換回上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.ok(F > PREV)
  const prev = fnOf(readMigration(PREV), 'relay.room_wake_filter')
  assert.equal(fnOf(mig, 'relay.room_wake_filter'), prev.replace(OLD_SINCE, NEW_SINCE))
  assert.notEqual(prev.replace(OLD_SINCE, NEW_SINCE), prev)
  assert.equal(fnOf(down, 'relay.room_wake_filter'), prev)
  for (const sql of [mig, down]) {
    assert.match(sql, /revoke all on function relay\.room_wake_filter\(text, uuid, uuid, text\[\], text, integer, integer\) from public, anon, authenticated;/)
    assert.doesNotMatch(sql, /grant execute/)
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--/)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const P1 = 'phn7a1', W1 = 'wrk9b2', WEB = 'webu2a', WEB3 = 'webu3c'
const hash = s => createHash('sha256').update(s).digest('hex')
const PID = 'p_' + '1'.repeat(20), PID2 = 'p_' + '2'.repeat(20)
const AI = `${W1}~網站夥伴`, AI2 = `${W1}~另一位`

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
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美'), ('${T3}', '${U3}', '阿凱');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via) values
      ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login'),
      ('${WEB3}', 'LINE', 'web:y', 'bell-web3', 'web', 'member', 'LINE', 'active', '${T3}', '${U3}', 'web', 'web-login');
    insert into relay.roster(node, name, engine) values ('${W1}', '網站夥伴', 'claude'), ('${W1}', '另一位', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${PID}', '${T1}', '${W1}', '網站夥伴'), ('${PID2}', '${T1}', '${W1}', '另一位');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: [AI, AI2] })
  assert.ok(g.id, JSON.stringify(g))
  for (const [code, user, node] of [['c2', U2, WEB], ['c3', U3, WEB3]]) {
    await rpc('asn_relay_group_invite_create', {
      p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(code),
      p_invitee: 'line', p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: 10, p_exec_cards: 3,
    })
    assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: user, p_node: node, p_code_hash: hash(code) })).room_id, g.id)
  }
  const post = async (mentions, user = U2) => (await rpc('asn_relay_room_post', {
    p_node: user === U2 ? WEB : WEB3, p_agent: null, p_room: g.id, p_body: '問一下', p_mentions: mentions, p_owner: false, p_signed_user: user,
    p_ask_default: 10, p_exec_default: 3,
  })).suppressed
  const setCards = (ask, exec, partner = PID, user = U2) => db.query(`insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, $4, $5)
    on conflict (ai_partner, user_id) do update set ask_cards = excluded.ask_cards, exec_cards = excluded.exec_cards`, [partner, user, W1, ask, exec])
  const ownerCards = async (count, set) => {
    const r = await rpc('asn_relay_group_card_grant', {
      p_user: U1, p_node: P1, p_room: g.id, p_member: `~u:${U2}`, p_ai_partner: PID, p_kind: 'ask',
      p_count: count, p_max: 50, p_set: set, p_ask_default: 10, p_exec_default: 3,
    })
    assert.ok(!r.error, JSON.stringify(r))
    if (set) assert.equal(r.remaining, count)
  }
  return { db, post, setCards, ownerCards }
}

const exhaust = async (w, n) => {
  for (let i = 0; i < n; i++) assert.deepEqual(await w.post([AI]), [], `第 ${i + 1} 次`)
  assert.deepEqual(await w.post([AI]), [AI], '漏扣卡到剩下張數後被擋')
}

const scenarios = {
  '漏扣卡後主人改成 2 張：下一次點名叫得醒，再漏扣兩次後又擋': async w => {
    await w.setCards(2, 0)
    await exhaust(w, 2)
    await w.ownerCards(2, true)
    await exhaust(w, 2)
  },
  '漏扣卡後主人改成 1 張：叫得醒一次': async w => {
    await w.setCards(2, 0)
    await exhaust(w, 2)
    await w.ownerCards(1, true)
    await exhaust(w, 1)
  },
  '漏扣卡後主人補 1 張：從補卡那刻起照新張數重算': async w => {
    await w.setCards(1, 0)
    await exhaust(w, 1)
    await w.ownerCards(1, false)
    await exhaust(w, 2)
  },
  '只剩執行卡：照執行卡張數叫醒': async w => {
    await w.setCards(0, 1)
    await exhaust(w, 1)
  },
  '安全網不分 AI：對一個 AI 漏扣卡，不擋另一個 AI': async w => {
    await w.setCards(1, 0)
    await w.setCards(1, 0, PID2)
    assert.deepEqual(await w.post([AI]), [])
    assert.deepEqual(await w.post([AI2]), [])
    assert.deepEqual(await w.post([AI2]), [AI2])
  },
  '安全網不分發言人：一個人漏扣卡，不擋另一個人': async w => {
    await w.setCards(1, 0)
    await w.setCards(1, 0, PID, U3)
    assert.deepEqual(await w.post([AI]), [])
    assert.deepEqual(await w.post([AI], U3), [])
    assert.deepEqual(await w.post([AI], U3), [AI])
  },
}

const run = async (sql, red) => {
  for (const [name, fn] of Object.entries(scenarios)) {
    const outcome = await useThenClose(await world(sql), fn).then(() => 'green', e => {
      if (red) return 'red'
      e.message = `${name}：${e.message}`
      throw e
    })
    if (red) assert.equal(outcome, red.has(name) ? 'red' : 'green', name)
  }
}
const cut = (from, to) => {
  const sql = mig.replace(from, to)
  assert.notEqual(sql, mig, from)
  return sql
}

test('#6334 實跑：主人補卡或改張數後漏扣卡的受邀者叫得醒，安全網照卡別、AI、發言人分開算', { skip }, async () => {
  await run(mig)
})

test('#6334 還原驗證：沒套本 migration（只認扣卡）時，改張數與補卡的情境紅', { skip }, async () => {
  await run('', new Set([
    '漏扣卡後主人改成 2 張：下一次點名叫得醒，再漏扣兩次後又擋',
    '漏扣卡後主人改成 1 張：叫得醒一次',
    '漏扣卡後主人補 1 張：從補卡那刻起照新張數重算',
  ]))
  await run(down, new Set([
    '漏扣卡後主人改成 2 張：下一次點名叫得醒，再漏扣兩次後又擋',
    '漏扣卡後主人改成 1 張：叫得醒一次',
    '漏扣卡後主人補 1 張：從補卡那刻起照新張數重算',
  ]))
})

test('#6334 還原驗證：執行卡不計入、安全網不分 AI、不分發言人，各自那條紅', { skip }, async () => {
  await run(cut("+ coalesce((v_left->>'exec')::integer, p_exec_default)", ''), new Set(['只剩執行卡：照執行卡張數叫醒']))
  await run(cut('and w.partner_id = v_pid', ''), new Set(['安全網不分 AI：對一個 AI 漏扣卡，不擋另一個 AI']))
  await run(cut('w.card and w.from_member = p_sender and', 'w.card and'), new Set(['安全網不分發言人：一個人漏扣卡，不擋另一個人']))
})
