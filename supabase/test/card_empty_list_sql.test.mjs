import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222160000_card_empty_list.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const grantKey = readMigration('20261222510000_card_grant_key.sql')
const files = migrationFiles()
const LIST = 'public.asn_relay_group_card_empty_list(uuid, text)'
const FIND = 'public.asn_relay_group_card_find(uuid, text, text)'

test('#5960 靜態：清單與找人只給 service_role，內部小函式不開給外部；先認本人；回復檔五支都拿掉', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  for (const sig of [LIST, FIND]) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(mig.includes(`grant execute on function ${sig} to service_role;`), sig)
  }
  for (const sig of ['relay.card_grant_room(uuid, uuid, text)', 'relay.person_name(uuid)', 'relay.card_member_key(text, text, uuid)']) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(!mig.includes(`grant execute on function ${sig}`), sig)
  }
  for (const sig of [LIST, FIND, 'relay.card_grant_room(uuid, uuid, text)', 'relay.person_name(uuid)', 'relay.card_member_key(text, text, uuid)']) assert.ok(down.includes(`drop function if exists ${sig};`), sig)
  for (const [fn, key] of [['asn_relay_group_card_empty_list(', "'rows'"], ['asn_relay_group_card_find(', "'people'"]]) {
    const body = mig.slice(mig.indexOf(fn), mig.indexOf('$function$;', mig.indexOf(fn)))
    const own = body.indexOf('asn_user_owns_node(p_user, p_node)')
    assert.ok(own > 0 && own < body.indexOf(key), fn + ' 先認本人才讀')
  }
  assert.equal((mig.match(/SECURITY DEFINER SET search_path to ''/g) ?? []).length, 5)
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const U3 = '33333333-3333-3333-3333-333333333333', U4 = '44444444-4444-4444-4444-444444444444'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const T3 = 'aaaaaaaa-0000-0000-0000-000000000003', T4 = 'aaaaaaaa-0000-0000-0000-000000000004'
const P1 = 'phn7a1', W1 = 'wrk9b2', R3 = 'thr5d6'
const AI = `${W1}~網站夥伴`, AI2 = `${W1}~另一位`, AI3 = `${R3}~路人AI`
const PID = 'p_' + '1'.repeat(20), PID2 = 'p_' + '2'.repeat(20), PID3 = 'p_' + '3'.repeat(20), PID4 = 'p_' + '4'.repeat(20)
const MEI = `~u:${U2}`, FRIEND = `~u:${U4}`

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
  await db.exec(grantKey)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y'), ('${U4}', 'd@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美'), ('${T3}', '${U3}', '阿凱'), ('${T4}', '${U4}', '小美的朋友 Amy');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${R3}', '阿凱的電腦', 'k4', 'bell-r3', 'member', '${T3}', '${U3}', 'active', '電腦');
    insert into relay.roster(node, name, engine) values ('${W1}', '網站夥伴', 'claude'), ('${W1}', '另一位', 'claude'), ('${R3}', '路人AI', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${PID}', '${T1}', '${W1}', '網站夥伴'), ('${PID2}', '${T1}', '${W1}', '另一位'), ('${PID3}', '${T3}', '${R3}', '路人AI'), ('${PID4}', '${T1}', '${W1}', '沒進群的AI');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const join = (room, key) => db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [room, key])
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: [AI, AI2] })
  assert.ok(g.id, JSON.stringify(g))
  for (const k of [MEI, AI3]) await join(g.id, k)
  const g2 = await rpc('asn_relay_group_create', { p_user: U3, p_node: R3, p_name: '阿凱的群', p_ai: [AI3] })
  assert.ok(g2.id, JSON.stringify(g2))
  await join(g2.id, FRIEND)
  const g3 = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '只有人的群', p_ai: [] })
  assert.ok(g3.id, JSON.stringify(g3))
  await join(g3.id, MEI)
  const say = async (who, ai, room = g.id) => (await db.query("select relay.room_append($1, $2, 'member', $3, $5::text[], 'human', false, $4) s", [room, who, '幫我看一下', who.slice(3), [ai]])).rows[0].s
  const use = async (ai, node, pid, kind, who = MEI, room = g.id, exec = 1) => {
    const seq = await say(who, ai, room)
    return rpc('asn_relay_room_card_use', { p_node: node, p_partner_id: pid, p_room: room, p_seq: seq, p_kind: kind, p_ask_default: 1, p_exec_default: exec })
  }
  const list = (user = U1, node = P1) => rpc('asn_relay_group_card_empty_list', { p_user: user, p_node: node })
  const find = (q, user = U1, node = P1) => rpc('asn_relay_group_card_find', { p_user: user, p_node: node, p_q: q })
  const grant = (pid, kind, count, room = g.id, member = MEI) => rpc('asn_relay_group_card_grant', {
    p_user: U1, p_node: P1, p_room: room, p_member: member, p_ai_partner: pid, p_kind: kind, p_count: count, p_max: 99, p_set: false, p_ask_default: 10, p_exec_default: 3,
  })
  const brief = rows => rows.map(r => [r.member, r.name, r.ai_name, r.partner_id, r.ask, r.exec, r.empty, r.room])
  const key = async (room, member) => (await db.query("select 'x:' || member_ref::text k from relay.room_members where room_id = $1 and member = $2", [room, member])).rows[0].k
  return { db, g, g2, g3, rpc, use, list, find, grant, brief, key }
}

const scenarios = {
  '只列本人名下 AI、剩 0 的列，最近用完排前面；補完就不在清單上': async w => {
    assert.equal((await w.use(AI, W1, PID, 'ask')).remaining, 0)
    assert.equal((await w.use(AI3, R3, PID3, 'ask')).remaining, 0)
    assert.equal((await w.use(AI2, W1, PID2, 'exec')).remaining, 0)
    const rows = (await w.list()).rows
    const mk = await w.key(w.g.id, MEI)
    assert.deepEqual(w.brief(rows), [
      [mk, '小美', '另一位', PID2, 1, 0, ['exec'], w.g.id],
      [mk, '小美', '網站夥伴', PID, 0, 1, ['ask'], w.g.id],
    ])
    assert.ok(rows.every(r => typeof r.empty_at === 'string'), JSON.stringify(rows))
    assert.deepEqual(w.brief((await w.list(U3, R3)).rows), [[null, '小美', '路人AI', PID3, 0, 1, ['ask'], null]], '別人的 AI 由別人看；阿凱本人不在這個群組，沒有能補卡的群組，也就沒有成員鍵')
    assert.equal((await w.grant(PID, 'ask', 3, rows[1].room, rows[1].member)).remaining, 3, '用清單回的群組和成員鍵補卡，補卡那支會接受')
    assert.deepEqual((await w.list()).rows.map(r => r.partner_id), [PID2])
  },
  '用完時間是那一種卡變成 0 的時間，另一種卡之後的使用不算': async w => {
    assert.equal((await w.use(AI, W1, PID, 'ask', MEI, w.g.id, 2)).remaining, 0)
    const zero = (await w.db.query("select at from relay.room_card_log where ai_partner = $1 and card = 'ask' order by id desc limit 1", [PID])).rows[0].at
    await w.db.query('select pg_sleep(0.01)')
    assert.equal((await w.use(AI, W1, PID, 'exec', MEI, w.g.id, 2)).remaining, 1)
    const [row] = (await w.list()).rows
    assert.deepEqual([row.ask, row.exec, row.empty], [0, 1, ['ask']])
    assert.equal(new Date(row.empty_at).getTime(), new Date(zero).getTime())
  },
  '找人比對帳號名與群組裡的暱稱，大小寫不分': async w => {
    await w.db.query("update relay.room_members set display_name = '美美' where room_id = $1 and member = $2", [w.g.id, MEI])
    const keys = h => [...new Set(h.cards.map(c => c.member))]
    assert.deepEqual((await w.find('美美')).people.map(h => [h.name, keys(h)]), [['小美', [await w.key(w.g.id, MEI)]]])
    assert.deepEqual((await w.find('AMY', U3, R3)).people.map(h => [h.name, keys(h)]), [['小美的朋友 Amy', [await w.key(w.g2.id, FRIEND)]]])
  },
  '還有卡的不列；沒人用完時是空清單': async w => {
    assert.deepEqual(await w.list(), { rows: [] })
    await w.db.exec(`insert into relay.ai_cards(ai_partner, user_id, ai_node, ask_cards, exec_cards) values ('${PID}', '${U2}', '${W1}', 2, 1)`)
    assert.deepEqual(await w.list(), { rows: [] })
  },
  '對方離開群組後，補卡要用的群組回空': async w => {
    assert.equal((await w.use(AI, W1, PID, 'ask')).remaining, 0)
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, MEI])
    assert.deepEqual(w.brief((await w.list()).rows), [[null, '小美', '網站夥伴', PID, 0, 1, ['ask'], null]])
  },
  '拿別人的設備、找人字太長或空白：forbidden 或 bad_request': async w => {
    assert.deepEqual(await w.list(U1, R3), { error: 'forbidden' })
    assert.deepEqual(await w.find('小美', U1, R3), { error: 'forbidden' })
    for (const q of ['', '   ', null, 'a'.repeat(41)]) assert.deepEqual(await w.find(q), { error: 'bad_request' }, String(q))
  },
  '用名字找同群組的人：回他對我每個 AI 剩幾張，還沒建立的照主人帳號上的預設（沒設回空）': async w => {
    assert.equal((await w.use(AI, W1, PID, 'ask')).remaining, 0)
    const p = (await w.find('小美')).people
    const mk = await w.key(w.g.id, MEI)
    assert.deepEqual(p.map(h => h.name), ['小美'])
    assert.deepEqual(p[0].cards.map(c => [c.ai_name, c.partner_id, c.ask, c.exec, c.room, c.member]), [
      ['另一位', PID2, null, null, w.g.id, mk],
      ['網站夥伴', PID, 0, 1, w.g.id, mk],
    ])
    await w.db.exec(`update relay.tenants set card_ask_default = 4, card_exec_default = 0 where id = '${T1}'`)
    assert.deepEqual((await w.find('小美')).people[0].cards.map(c => [c.ask, c.exec]), [[4, 0], [0, 1]])
    assert.deepEqual((await w.find('沒有這個人')).people, [])
  },
  '找人只找跟自己同群組的人，自己不算': async w => {
    assert.deepEqual((await w.find('小美')).people.map(h => h.name), ['小美'])
    assert.deepEqual((await w.find('小明')).people, [], '自己不算')
    const kai = (await w.find('小美', U3, R3)).people
    assert.deepEqual(kai.map(h => h.name), ['小美的朋友 Amy'], '阿凱只有在 g2 跟小美的朋友同群；在 g 他只有 AI 在，人不在')
    assert.deepEqual(kai[0].cards.map(c => [c.partner_id, c.room, c.member]), [[PID3, w.g2.id, await w.key(w.g2.id, FRIEND)]])
  },
  '清單與找人回成員清單上那把鍵，回應裡沒有帳號編號；用回的鍵補卡成功': async w => {
    assert.equal((await w.use(AI, W1, PID, 'ask')).remaining, 0)
    const out = [await w.list(), await w.find('小美'), await w.find('AMY', U3, R3)]
    for (const o of out) for (const bad of ['~u:', U1, U2, U3, U4]) assert.ok(!JSON.stringify(o).includes(bad), `${bad} 不該出現在 ${JSON.stringify(o)}`)
    const people = (await w.db.query("select relay.room_members_view($1, $2) v", [w.g.id, T1])).rows[0].v.filter(m => m.member_kind === 'human' && !m.mine)
    assert.equal(people.length, 1, JSON.stringify(people))
    const shown = people[0].key
    const [row] = out[0].rows
    assert.match(row.member, /^x:/)
    assert.equal(row.member, shown, '跟成員清單上小美（群組裡唯一不是我的真人）那把鍵相同')
    assert.deepEqual([...new Set(out[1].people[0].cards.map(c => c.member))], [shown])
    assert.equal((await w.grant(PID, 'ask', 2, row.room, row.member)).remaining, 2, '用清單回的鍵補卡')
    const card = out[1].people[0].cards.find(c => c.partner_id === PID2)
    assert.equal((await w.grant(PID2, 'exec', 1, card.room, card.member)).remaining, 4, '用找人回的鍵補卡：還沒建立的照預設 3 張再加 1')
  },
}

const run = async (sql, red) => {
  const reds = []
  for (const [name, fn] of Object.entries(scenarios)) {
    const outcome = await (await openWorld(() => world(sql)))(fn).then(() => 'green', e => {
      if (red) return 'red'
      e.message = `${name}：${e.message}`
      throw e
    })
    if (outcome === 'red') reds.push(name)
  }
  if (red) assert.deepEqual(reds.sort(), [...red].sort())
}

test('#5960 情境：用完清單、補完消失、找人只找同群組', { skip }, async () => run(mig))

test('#5960 還原驗證：清單不限本人名下的 AI，第一條會紅', { skip }, async () => {
  const cut = mig.replace('join relay.tenants o on o.id = p.tenant_id and o.owner_user = p_user\n         where c.user_id', 'join relay.tenants o on o.id = p.tenant_id\n         where c.user_id')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['只列本人名下 AI、剩 0 的列，最近用完排前面；補完就不在清單上']))
})

test('#5960 還原驗證：清單不看剩 0，補完還在、還有卡的也列', { skip }, async () => {
  const cut = mig.replace(' and (c.ask_cards = 0 or c.exec_cards = 0)\n', '\n')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['只列本人名下 AI、剩 0 的列，最近用完排前面；補完就不在清單上', '還有卡的不列；沒人用完時是空清單']))
})

test('#5960 還原驗證：找人不限同群組，不同群組的「小美的朋友」被找到，兩條找人情境會紅', { skip }, async () => {
  const cut = mig.replace("                 where me.left_at is null and me.member in ('~u:' || p_user::text, '~owner')\n                   and me.member = relay.room_human_member(me.room_id, p_user)\n                   and t.member", "                 where me.left_at is null\n                   and t.member")
  assert.notEqual(cut, mig)
  await run(cut, new Set(['找人只找跟自己同群組的人，自己不算', '用名字找同群組的人：回他對我每個 AI 剩幾張，還沒建立的照主人帳號上的預設（沒設回空）']))
})

test('#5960 還原驗證：沒套這張，兩支都不在', { skip }, async () => {
  const w = await world('')
  await assert.rejects(w.list(), /asn_relay_group_card_empty_list/)
  await assert.rejects(w.find('小美'), /asn_relay_group_card_find/)
})

test('#5960 回復檔：套上再跑回復檔，五支都不在', { skip }, async () => {
  const w = await world(mig + '\n' + down)
  await assert.rejects(w.list(), /asn_relay_group_card_empty_list/)
  const left = (await w.db.query("select count(*)::int n from pg_proc where proname in ('card_grant_room', 'person_name', 'card_member_key', 'asn_relay_group_card_empty_list', 'asn_relay_group_card_find')")).rows[0].n
  assert.equal(left, 0)
})

test('#5960 還原驗證：補卡要用的群組不看 AI 在不在，拿較新的「只有人的群」去補會失敗', { skip }, async () => {
  const cut = mig.replace("    join relay.room_members a on a.room_id = me.room_id and a.left_at is null and position('~' in a.member) > 1\n     and coalesce(a.partner_id, relay.room_member_partner(a.member)) = p_pid\n", '')
  assert.notEqual(cut, mig)
  await run(cut.replace('greatest(me.joined_at, t.joined_at, a.joined_at)', 'greatest(me.joined_at, t.joined_at)'), new Set(['只列本人名下 AI、剩 0 的列，最近用完排前面；補完就不在清單上', '用名字找同群組的人：回他對我每個 AI 剩幾張，還沒建立的照主人帳號上的預設（沒設回空）', '對方離開群組後，補卡要用的群組回空', '找人比對帳號名與群組裡的暱稱，大小寫不分', '清單與找人回成員清單上那把鍵，回應裡沒有帳號編號；用回的鍵補卡成功']))
})

test('#5960 還原驗證：找人不濾「有能補卡的群組」，沒進群的 AI 也被列出', { skip }, async () => {
  const cut = mig.replace('                where g.room is not null), ', '                ), ')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['用名字找同群組的人：回他對我每個 AI 剩幾張，還沒建立的照主人帳號上的預設（沒設回空）', '找人比對帳號名與群組裡的暱稱，大小寫不分', '清單與找人回成員清單上那把鍵，回應裡沒有帳號編號；用回的鍵補卡成功']))
})

test('#5960 還原驗證：用完時間不分卡別，另一種卡之後的使用會蓋過', { skip }, async () => {
  const cut = mig.replace("\n                   and ((l.card = 'ask' and c.ask_cards = 0) or (l.card = 'exec' and c.exec_cards = 0))", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['用完時間是那一種卡變成 0 的時間，另一種卡之後的使用不算']))
})

test('#5960 還原驗證：成員鍵直接回帳號（~u:），五條會紅', { skip }, async () => {
  const cut = mig.replace("  select relay.room_ext_key(r.id, '~u:' || p_who::text, relay.node_tenant(p_node), r.tenant_id)\n    from relay.rooms r where r.id = p_room;", "  select '~u:' || p_who::text from relay.rooms r where r.id = p_room;")
  assert.notEqual(cut, mig)
  await run(cut, new Set(['只列本人名下 AI、剩 0 的列，最近用完排前面；補完就不在清單上', '找人只找跟自己同群組的人，自己不算', '找人比對帳號名與群組裡的暱稱，大小寫不分', '清單與找人回成員清單上那把鍵，回應裡沒有帳號編號；用回的鍵補卡成功', '用名字找同群組的人：回他對我每個 AI 剩幾張，還沒建立的照主人帳號上的預設（沒設回空）']))
})
