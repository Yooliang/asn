import { track, closeAtEnd, fastPGlite, useThenClose } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224480000_card_ledger.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const fnOf = (sql, name) => {
  const i = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(i >= 0, name)
  return sql.slice(i, sql.indexOf('$function$;', sql.indexOf('$function$', i) + 10) + '$function$;'.length)
}
const lastDefiner = name => files.filter(f => f < F && readMigration(f).toLowerCase().includes(`create or replace function ${name}(`)).at(-1)

test('#5980 靜態：扣卡與讀群組以最後一版為底，只多帳本那幾段；回復檔換回上一版；內部函式不開給外部', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  for (const name of ['public.asn_relay_room_card_use', 'public.asn_relay_group_read']) {
    const prev = fnOf(readMigration(lastDefiner(name)), name)
    assert.equal(fnOf(down, name), prev, name + ' 回復檔換回上一版')
    const now = fnOf(mig, name)
    assert.ok(now.length > prev.length, name)
    const added = now.split('\n').filter(l => !prev.split('\n').includes(l))
    assert.ok(added.every(l => /room_card_log|short|refund|card_empty|ai_cards|ask_cards|values|return jsonb|end if|card_state|where c\.|l\.room_id|p_kind = 'exec'|and (not )?exists/.test(l)), added.join('\n'))
  }
  for (const sig of ['relay.card_system_default(text)', 'relay.card_ledger_on_post()', 'relay.card_state(text, bigint, text)']) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(!mig.includes(`grant execute on function ${sig}`), sig)
    assert.ok(down.includes(`drop function if exists ${sig};`), sig)
  }
  assert.match(mig, /create trigger room_messages_card_ledger after insert on relay\.room_messages\s+for each row execute function relay\.card_ledger_on_post\(\);/)
  assert.match(mig, /v_row := to_jsonb\(new\);\n  if v_row->>'from_kind' is distinct from 'human'/, '條件寫在函式裡、欄位從整列讀，觸發器不綁欄位，舊的回復腳本拿掉欄位後發言也不會壞')
  assert.ok(down.includes('drop trigger if exists room_messages_card_ledger on relay.room_messages;'))
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const P1 = 'phn7a1', W1 = 'wrk9b2', R3 = 'thr5d6', M2 = 'mei4e5'
const AI = `${W1}~網站夥伴`, AI2 = `${W1}~另一位`, AI3 = `${R3}~路人AI`
const PID = 'p_' + '1'.repeat(20), PID2 = 'p_' + '2'.repeat(20), PID3 = 'p_' + '3'.repeat(20)
const MEI = `~u:${U2}`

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
      ('${M2}', '小美的手機', 'k5', 'bell-m2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('${R3}', '阿凱的電腦', 'k4', 'bell-r3', 'member', '${T3}', '${U3}', 'active', '電腦');
    insert into relay.roster(node, name, engine) values ('${W1}', '網站夥伴', 'claude'), ('${W1}', '另一位', 'claude'), ('${R3}', '路人AI', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${PID}', '${T1}', '${W1}', '網站夥伴'), ('${PID2}', '${T1}', '${W1}', '另一位'), ('${PID3}', '${T3}', '${R3}', '路人AI');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: [AI, AI2] })
  assert.ok(g.id, JSON.stringify(g))
  for (const k of [MEI, AI3, `~u:${U3}`]) await db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [g.id, k])
  const post = async (user, node, body, mentions) => {
    const r = await rpc('asn_relay_room_post', { p_node: node, p_agent: null, p_room: g.id, p_body: body, p_mentions: mentions, p_owner: false, p_signed_user: user })
    assert.ok(Number(r.seq) > 0, JSON.stringify(r))
    return Number(r.seq)
  }
  const say = (body, mentions = [AI]) => post(U2, M2, body, mentions)
  const use = (seq, kind, node = W1, partner = PID) =>
    rpc('asn_relay_room_card_use', { p_node: node, p_partner_id: partner, p_room: g.id, p_seq: seq, p_kind: kind, p_ask_default: 10, p_exec_default: 3 })
  const cards = async (partner = PID, user = U2) => {
    const r = (await db.query('select ask_cards, exec_cards from relay.ai_cards where ai_partner = $1 and user_id = $2', [partner, user])).rows[0]
    return r ? [r.ask_cards, r.exec_cards] : null
  }
  const setCards = (ask, exec, partner = PID) => db.query(`insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, $4, $5)
    on conflict (ai_partner, user_id) do update set ask_cards = excluded.ask_cards, exec_cards = excluded.exec_cards`, [partner, U2, ({ [PID3]: R3 })[partner] ?? W1, ask, exec])
  const log = async (seq = null) => (await db.query(`select card, action, amount, remaining, ai_partner, member from relay.room_card_log
    where $1::bigint is null or seq = $1 order by id`, [seq])).rows
  const read = async (node, agent, signed = null) => (await rpc('asn_relay_group_read', {
    p_node: node, p_agent: agent, p_room: g.id, p_since: 0, p_limit: 50, p_owner: false, p_tail: false, p_mark: false, p_signed_user: signed,
  })).messages
  const ask = async (body) => (await rpc('asn_relay_room_post', {
    p_node: M2, p_agent: null, p_room: g.id, p_body: body, p_mentions: [AI], p_owner: false, p_signed_user: U2, p_ask_default: 10, p_exec_default: 3,
  })).suppressed
  return { db, g, rpc, post, say, use, cards, setCards, log, read, ask }
}

const scenarios = {
  '跟點名叫醒合在一起：發言當下扣過的那一則，叫醒判斷不再算一次；兩張用完的下一則才不叫醒': async w => {
    await w.setCards(2, 0)
    assert.deepEqual(await w.ask('第一問'), [])
    assert.deepEqual(await w.ask('第二問'), [])
    assert.deepEqual(await w.cards(), [0, 0])
    assert.deepEqual(await w.ask('第三問'), [AI])
    assert.deepEqual((await w.log()).map(r => r.action), ['use', 'use'])
  },
  '受邀者點名別人的 AI：發言當下就扣 1 張詢問卡、記一筆；查不到張數照預設 10／3 建': async w => {
    const s = await w.say('首頁主視覺是哪一張？')
    assert.deepEqual(await w.cards(), [9, 3])
    assert.deepEqual(await w.log(s), [{ card: 'ask', action: 'use', amount: 1, remaining: 9, ai_partner: PID, member: MEI }])
    assert.deepEqual(await w.use(s, 'ask'), { remaining: 9, repeat: true }, 'AI 再叫扣詢問卡只回已扣過')
    assert.deepEqual(await w.cards(), [9, 3])
  },
  '主人帳號上設了預設就用主人的': async w => {
    await w.db.exec(`update relay.tenants set card_ask_default = 4, card_exec_default = 0 where id = '${T1}'`)
    await w.say('問一下')
    assert.deepEqual(await w.cards(), [3, 0])
  },
  '不扣的情況：主人自己點名自己的 AI、AI 發言、沒點名、點名的不是 AI': async w => {
    await w.post(U1, P1, '我是主人', [AI])
    await w.say('大家好', [])
    await w.say('叫小明', [`~u:${U1}`])
    await w.db.query("select relay.room_append($1, $2, 'member', '我是 AI', array[$3]::text[], 'ai', false, null)", [w.g.id, AI3, AI])
    assert.equal(await w.cards(), null)
    assert.deepEqual(await w.log(), [])
  },
  '一則點名兩個 AI：各扣自己那一份；點名別人帶進群的 AI 也扣': async w => {
    const s = await w.say('三位都看一下', [AI, AI2, AI3])
    assert.deepEqual([await w.cards(), await w.cards(PID2), await w.cards(PID3)], [[9, 3], [9, 3], [9, 3]])
    assert.deepEqual((await w.log(s)).map(r => r.ai_partner).sort(), [PID, PID2, PID3].sort())
  },
  '詢問卡用完：記「不足」不扣成負數；AI 叫扣詢問卡或執行卡都回 card_empty': async w => {
    await w.setCards(0, 3)
    const s = await w.say('還能問嗎')
    assert.deepEqual(await w.cards(), [0, 3])
    assert.deepEqual(await w.log(s), [{ card: 'ask', action: 'short', amount: 0, remaining: 0, ai_partner: PID, member: MEI }])
    assert.deepEqual(await w.use(s, 'ask'), { error: 'card_empty' })
    assert.deepEqual(await w.use(s, 'exec'), { error: 'card_empty' })
    assert.deepEqual(await w.cards(), [0, 3])
  },
  '改執行：扣 1 張執行卡、退回那張詢問卡、補記；再叫一次只回已扣過': async w => {
    const s = await w.say('首頁換成春天那張吧')
    assert.deepEqual(await w.cards(), [9, 3])
    assert.deepEqual(await w.use(s, 'exec'), { remaining: 2, refunded: true })
    assert.deepEqual(await w.cards(), [10, 2])
    assert.deepEqual((await w.log(s)).map(r => [r.card, r.action, r.remaining]), [['ask', 'use', 9], ['exec', 'use', 2], ['ask', 'refund', 10]])
    assert.deepEqual(await w.use(s, 'exec'), { remaining: 2, repeat: true })
    assert.deepEqual(await w.cards(), [10, 2])
  },
  '執行卡不夠：回 card_empty，詢問卡不退，AI 只回答不執行': async w => {
    await w.setCards(5, 0)
    const s = await w.say('幫我部署')
    assert.deepEqual(await w.use(s, 'exec'), { error: 'card_empty' })
    assert.deepEqual(await w.cards(), [4, 0])
    assert.deepEqual((await w.log(s)).map(r => r.action), ['use'])
  },
  '舊式 ~owner 發言、被擋下不叫醒的點名、主持人確認那則：都不扣': async w => {
    await w.db.query("select relay.room_append($1, '~owner', 'owner', '我是群主', array[$2]::text[], 'human', false, $3)", [w.g.id, AI3, U1])
    await w.db.query("select relay.room_append($1, $2, 'member', '這則不叫醒', array[$3]::text[], 'human', false, $4, now(), array[$3]::text[])", [w.g.id, MEI, AI3, U2])
    await w.db.exec(`insert into relay.room_confirms(room_id, requester, requester_user, host_user, kind, summary, status, decided_by_user)
      values ('${w.g.id}', '${AI3}', '${U3}', '${U2}', 'deploy', '部署', 'approved', '${U2}')`)
    await w.db.query("select relay.room_append($1, $2, 'owner', '【主持人已確認 #x】可以執行：部署', array[$3]::text[], 'human', false, $4)", [w.g.id, MEI, AI3, U2])
    assert.equal(await w.cards(PID3), null)
    assert.equal(await w.cards(PID3, U1), null)
    assert.deepEqual(await w.log(), [])
    await w.db.exec("update relay.room_confirms set decision_seq = 1")
    await w.say('確認完之後再問', [AI3])
    assert.deepEqual(await w.cards(PID3), [9, 3], '確認那一步結束後，一般發問照扣')
  },
  '同一個夥伴在群組裡掛兩個成員鍵、一則都點到：只扣一張': async w => {
    await w.db.query("insert into relay.room_members(room_id, member, role, joined_via, partner_id) values ($1, $2, 'member', 'manual', $3)", [w.g.id, `${W1}~網站夥伴舊名`, PID])
    const s = await w.say('兩個都點', [AI, `${W1}~網站夥伴舊名`])
    assert.deepEqual(await w.cards(), [9, 3])
    assert.equal((await w.log(s)).length, 1)
  },
  '從提問、開執行卡請求、受邀者送出到 AI 執行：整件事只用掉 1 張執行卡': async w => {
    const s = await w.say('首頁換成春天那張吧')
    assert.deepEqual(await w.cards(), [9, 3])
    const q = await w.rpc('asn_relay_room_card_request', { p_node: W1, p_partner_id: PID, p_room: w.g.id, p_seq: s, p_summary: '首頁換圖', p_exec_default: 3 })
    assert.ok(q.id, JSON.stringify(q))
    const sub = await w.rpc('asn_relay_group_card_submit', { p_user: U2, p_node: M2, p_room: w.g.id, p_id: q.id, p_submit: true, p_exec_default: 3 })
    assert.equal(sub.status, 'submitted', JSON.stringify(sub))
    assert.deepEqual(await w.cards(), [9, 3], '送出那則不扣詢問卡')
    assert.deepEqual(await w.log(Number(sub.seq)), [])
    const read = (await w.read(W1, '網站夥伴')).find(m => Number(m.seq) === Number(sub.seq))
    assert.equal(Number(read.card_request.seq), s, 'AI 從送出那則讀到原本那則問題的序號')
    assert.deepEqual(await w.use(Number(read.card_request.seq), 'exec'), { remaining: 2, refunded: true })
    assert.deepEqual(await w.cards(), [10, 2])
  },
  '群組成員還記著已刪掉的夥伴編號：發言照常、不扣不記；AI 拿舊編號叫扣回 not_member': async w => {
    assert.equal((await w.db.query('select count(*)::int n from relay.room_members where room_id = $1 and partner_id = $2', [w.g.id, PID])).rows[0].n, 1)
    await w.db.query('delete from relay.partners where partner_id = $1', [PID])
    const s = await w.say('首頁主視覺是哪一張？', [AI, AI2])
    assert.equal(await w.cards(), null)
    assert.deepEqual((await w.log(s)).map(r => r.ai_partner), [PID2])
    assert.deepEqual(await w.use(s, 'exec'), { error: 'not_member' })
    assert.equal(await w.cards(), null)
  },
  'AI 讀群組看得到那則的結果，人讀不到；只看自己那一份': async w => {
    await w.setCards(0, 3, PID2)
    const s = await w.say('兩位都看一下', [AI, AI2])
    const t = await w.say('網站夥伴幫我改', [AI])
    await w.use(t, 'exec')
    const state = msgs => Object.fromEntries(msgs.filter(m => [s, t].includes(Number(m.seq))).map(m => [m.seq, m.card_state ?? null]))
    assert.deepEqual(state(await w.read(W1, '網站夥伴')), { [s]: 'ask', [t]: 'exec' })
    assert.deepEqual(state(await w.read(W1, '另一位')), { [s]: 'short', [t]: null })
    const human = await w.read(M2, null, U2)
    assert.ok(human.every(m => !('card_state' in m)), '人讀不到這段記錄')
  },
}

const run = async (sql, red) => {
  const reds = []
  for (const [name, fn] of Object.entries(scenarios)) {
    const outcome = await useThenClose(await world(sql), fn).then(() => 'green', e => {
      if (red) return 'red'
      e.message = `${name}：${e.message}`
      throw e
    })
    if (outcome === 'red') reds.push(name)
  }
  if (red) assert.deepEqual(reds.sort(), [...red].sort())
}

test('#5980 情境：發言當下扣詢問卡並記在那一則、改執行換扣執行卡、AI 讀得到人讀不到', { skip }, async () => run(mig))

test('#5980 還原驗證：主人自己問也扣，主人那條會紅', { skip }, async () => {
  const cut = mig.replace('    continue when v_owner is null or v_owner = v_user;\n', '    continue when v_owner is null;\n')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['不扣的情況：主人自己點名自己的 AI、AI 發言、沒點名、點名的不是 AI']))
})

test('#5980 還原驗證：改執行不退詢問卡，改執行那條會紅', { skip }, async () => {
  const cut = mig.replace("  if p_kind = 'exec'\n     and exists", "  if false\n     and exists")
  assert.notEqual(cut, mig)
  await run(cut, new Set(['改執行：扣 1 張執行卡、退回那張詢問卡、補記；再叫一次只回已扣過', '從提問、開執行卡請求、受邀者送出到 AI 執行：整件事只用掉 1 張執行卡']))
})

test('#5980 還原驗證：詢問卡不足的那一則 AI 仍能扣，不足那條會紅', { skip }, async () => {
  const i = mig.indexOf("  if exists (select 1 from relay.room_card_log l\n              where l.room_id = p_room and l.seq = p_seq and l.ai_partner = p_partner_id and l.action = 'short') then")
  assert.ok(i > 0)
  const cut = mig.slice(0, i) + mig.slice(mig.indexOf('  end if;\n', i) + '  end if;\n'.length)
  await run(cut, new Set(['詢問卡用完：記「不足」不扣成負數；AI 叫扣詢問卡或執行卡都回 card_empty']))
})

test('#5980 還原驗證：讀群組不帶結果，AI 讀那條會紅', { skip }, async () => {
  const cut = mig.replace("         || case when v_ai and v_pid is not null then relay.card_state(p_room, s.seq, v_pid) else '{}'::jsonb end\n", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['AI 讀群組看得到那則的結果，人讀不到；只看自己那一份']))
})

test('#5980 還原驗證：沒套這張，發言不扣卡', { skip }, async () => {
  const w = await world('')
  await w.say('首頁主視覺是哪一張？')
  assert.equal(await w.cards(), null)
  await assert.rejects(scenarios['跟點名叫醒合在一起：發言當下扣過的那一則，叫醒判斷不再算一次；兩張用完的下一則才不叫醒'](await world('')))
})

test('#5980 回復檔：套上再跑回復檔，發言不再扣、扣卡與讀群組換回上一版', { skip }, async () => {
  const w = await world(mig)
  const s = await w.say('先扣一張')
  await w.use(s, 'exec')
  await w.db.exec(down)
  await w.say('回復之後')
  assert.deepEqual(await w.cards(), [10, 2])
  assert.deepEqual((await w.log()).map(r => r.action), ['use', 'use'])
})

test('#5980 還原驗證：被擋下的點名、主持人確認也扣，不扣那條會紅', { skip }, async () => {
  const cut = mig.replace(" and not coalesce(v_row->'suppressed' ? k, false)", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['舊式 ~owner 發言、被擋下不叫醒的點名、主持人確認那則：都不扣', '跟點名叫醒合在一起：發言當下扣過的那一則，叫醒判斷不再算一次；兩張用完的下一則才不叫醒']))
  const cut2 = mig.replace("    continue when exists (select 1 from relay.room_confirms c", "    continue when false and exists (select 1 from relay.room_confirms c")
  assert.notEqual(cut2, mig)
  await run(cut2, new Set(['舊式 ~owner 發言、被擋下不叫醒的點名、主持人確認那則：都不扣']))
})

test('#5980 還原驗證：同一個夥伴不去重，兩個成員鍵那條會紅', { skip }, async () => {
  const cut = mig.replace('    continue when v_pid is null or v_pid = any(v_seen);\n', '    continue when v_pid is null;\n')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['同一個夥伴在群組裡掛兩個成員鍵、一則都點到：只扣一張']))
})

test('#5980 還原驗證：送出執行卡那則也扣詢問卡，整件事那條會紅', { skip }, async () => {
  const cut = mig.replace("    continue when exists (select 1 from relay.room_card_requests q", "    continue when false and exists (select 1 from relay.room_card_requests q")
  assert.notEqual(cut, mig)
  await run(cut, new Set(['從提問、開執行卡請求、受邀者送出到 AI 執行：整件事只用掉 1 張執行卡']))
})

test('#5980 還原驗證：發言扣卡不看夥伴還在不在，成員記著已刪的夥伴編號時整則發言失敗，那條會紅', { skip }, async () => {
  const cut = mig.replace('    continue when not exists (select 1 from relay.partners p where p.partner_id = v_pid);\n', '')
  assert.equal(cut.split('\n').length, mig.split('\n').length - 1)
  await run(cut, new Set(['群組成員還記著已刪掉的夥伴編號：發言照常、不扣不記；AI 拿舊編號叫扣回 not_member']))
})
