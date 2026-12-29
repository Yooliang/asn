import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261229150000_card_use_after_submit.sql'
const FN = 'public.asn_relay_room_card_use'
const SIG = `${FN}(text, text, text, bigint, text, integer, integer)`
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const before = files.filter(f => f < F)
const defOf = sql => {
  const i = sql.indexOf(`create or replace function ${FN}(`)
  assert.ok(i >= 0)
  return sql.slice(i, sql.indexOf('$function$;', i) + '$function$;'.length)
}
const prev = defOf(readMigration(before.filter(f => readMigration(f).includes(`create or replace function ${FN}(`)).at(-1)))
const LET = `
     and not (p_kind = 'exec' and exists (select 1 from relay.room_card_requests q
              where q.room_id = p_room and q.seq = p_seq and q.ai_partner = p_partner_id and q.user_id = v_user and q.status = 'submitted'))`
const ONCE = ` or p_kind = 'exec' and exists (select 1 from relay.room_card_requests q
          where q.room_id = p_room and q.ai_partner = p_partner_id and q.user_id = v_user and q.status = 'submitted'
            and p_seq in (q.seq, q.decision_seq) and l.seq in (q.seq, q.decision_seq))`
const cutOut = (sql, part) => { assert.equal(sql.split(part).length, 2, part); return sql.replace(part, '') }

test('#8702 靜態：版本號沒撞；以最後一版為底，只多「送出過執行卡就放行」和「同一張請求只扣一次」；回復檔換回原樣；只給 service_role', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(cutOut(cutOut(defOf(mig), LET), ONCE).replace(/\s+/g, ' '),
    prev.replace("and l.seq = p_seq and l.card = p_kind and l.action = 'use' and l.ai_partner = p_partner_id;", "and l.card = p_kind and l.action = 'use' and l.ai_partner = p_partner_id and (l.seq = p_seq) order by l.seq = p_seq desc limit 1;").replace(/\s+/g, ' '))
  assert.equal(defOf(down), prev)
  for (const sql of [mig, down]) {
    assert.ok(sql.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
    assert.ok(sql.includes(`grant execute on function ${SIG} to service_role;`))
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const NODE = 'wrk9b2', PHONE = 'mei4e5', AI = `${NODE}~網站夥伴`, AI2 = `${NODE}~另一位`, PID = 'p_' + '1'.repeat(20), PID2 = 'p_' + '2'.repeat(20)

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of before) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world(sql) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (sql) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${NODE}', '工作機', 'k1', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${PHONE}', '小美的手機', 'k2', 'bell-m2', 'member', '${T2}', '${U2}', 'active', '手機');
    insert into relay.roster(node, name, engine) values ('${NODE}', '網站夥伴', 'claude'), ('${NODE}', '另一位', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${PID}', '${T1}', '${NODE}', '網站夥伴'), ('${PID2}', '${T1}', '${NODE}', '另一位');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const room = (await rpc('asn_relay_group_create', { p_user: U1, p_node: NODE, p_name: '網站改版', p_ai: [AI, AI2] })).id
  await db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [room, `~u:${U2}`])
  const set = (ask, exec, partner = PID) => db.query(`insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, $4, $5)
    on conflict (ai_partner, user_id) do update set ask_cards = excluded.ask_cards, exec_cards = excluded.exec_cards`, [partner, U2, NODE, ask, exec])
  await set(0, 3)
  const say = async (mentions = [AI]) => {
    const r = await rpc('asn_relay_room_post', { p_node: PHONE, p_agent: null, p_room: room, p_body: '首頁換成春天那張', p_mentions: mentions, p_owner: false, p_signed_user: U2 })
    assert.ok(Number(r.seq) > 0, JSON.stringify(r))
    return Number(r.seq)
  }
  const request = async seq => {
    const q = await rpc('asn_relay_room_card_request', { p_node: NODE, p_partner_id: PID, p_room: room, p_seq: seq, p_summary: '首頁換圖', p_exec_default: 3 })
    assert.ok(q.id, JSON.stringify(q))
    return q.id
  }
  const decide = async (id, yes = true) => {
    const r = await rpc('asn_relay_group_card_submit', { p_user: U2, p_node: PHONE, p_room: room, p_id: id, p_submit: yes, p_exec_default: 3 })
    assert.equal(r.status, yes ? 'submitted' : 'cancelled', JSON.stringify(r))
    return Number(r.seq)
  }
  const use = (seq, kind = 'exec', partner = PID) => rpc('asn_relay_room_card_use', { p_node: NODE, p_partner_id: partner, p_room: room, p_seq: seq, p_kind: kind, p_ask_default: 10, p_exec_default: 3 })
  const cards = async (partner = PID) => {
    const r = (await db.query('select ask_cards, exec_cards from relay.ai_cards where ai_partner = $1 and user_id = $2', [partner, U2])).rows[0]
    return [r.ask_cards, r.exec_cards]
  }
  const log = async seq => (await db.query('select card, action from relay.room_card_log where seq = $1 order by id', [seq])).rows.map(r => `${r.card} ${r.action}`)
  return { set, say, request, decide, use, cards, log }
}

const EMPTY = { error: 'card_empty' }
const scenarios = {
  '送出執行卡、AI 做完：扣一張執行卡，詢問卡不動；再叫一次只回已扣過': async w => {
    const s = await w.say()
    assert.deepEqual(await w.log(s), ['ask short'])
    await w.decide(await w.request(s))
    assert.deepEqual(await w.cards(), [0, 3])
    assert.deepEqual(await w.use(s), { remaining: 2 })
    assert.deepEqual(await w.cards(), [0, 2])
    assert.deepEqual(await w.log(s), ['ask short', 'exec use'])
    assert.deepEqual(await w.use(s), { remaining: 2, repeat: true })
    assert.deepEqual(await w.cards(), [0, 2])
  },
  '同一張請求，原本那一則和送出那一則都拿來扣：不管先後只扣一張': async w => {
    for (const [sentFirst, left] of [[true, 2], [false, 1]]) {
      const s = await w.say()
      const sent = await w.decide(await w.request(s))
      const [first, second] = sentFirst ? [sent, s] : [s, sent]
      assert.deepEqual(await w.use(first), { remaining: left })
      assert.deepEqual(await w.use(second), { remaining: left, repeat: true })
      assert.deepEqual(await w.cards(), [0, left])
    }
  },
  '詢問卡還夠時也一樣：送出後兩則都拿來扣，只扣一張': async w => {
    await w.set(5, 3)
    const s = await w.say()
    const sent = await w.decide(await w.request(s))
    assert.deepEqual(await w.use(s), { remaining: 2, refunded: true })
    assert.deepEqual(await w.use(sent), { remaining: 2, repeat: true })
    assert.deepEqual(await w.cards(), [5, 2])
  },
  '沒送出、還在等他按、他按了取消：直接扣照舊回卡用完': async w => {
    const s = await w.say()
    assert.deepEqual(await w.use(s), EMPTY)
    const id = await w.request(s)
    assert.deepEqual(await w.use(s), EMPTY)
    await w.decide(id, false)
    assert.deepEqual(await w.use(s), EMPTY)
    assert.deepEqual(await w.cards(), [0, 3])
  },
  '只放行送出的那一則、那一位 AI、執行卡': async w => {
    await w.set(0, 3, PID2)
    const s = await w.say([AI, AI2]), other = await w.say()
    await w.decide(await w.request(s))
    assert.deepEqual(await w.use(s, 'ask'), EMPTY)
    assert.deepEqual(await w.use(s, 'exec', PID2), EMPTY)
    assert.deepEqual(await w.use(other), EMPTY)
    await w.set(5, 3)
    assert.deepEqual(await w.use(s, 'ask'), EMPTY, '後來補了詢問卡，也不回頭扣這一則')
    assert.deepEqual([await w.cards(), await w.cards(PID2)], [[5, 3], [0, 3]])
  },
  '送出以後執行卡被主人設成 0：回卡用完，不扣成負數': async w => {
    const s = await w.say()
    await w.decide(await w.request(s))
    await w.set(0, 0)
    assert.deepEqual(await w.use(s), EMPTY)
    assert.deepEqual(await w.cards(), [0, 0])
  },
}
const [CHARGED, ONE_CARD, ONE_CARD_ASK] = Object.keys(scenarios)

const run = async (sql, red = []) => {
  for (const [name, fn] of Object.entries(scenarios)) {
    const got = await fn(await world(sql)).then(() => 'green', e => { if (red.includes(name) && e.code === 'ERR_ASSERTION') return 'red'; e.message = `${name}：${e.message}`; throw e })
    assert.equal(got, red.includes(name) ? 'red' : 'green', name)
  }
}

test('#8702 詢問卡用完時請 AI 動手：送出過執行卡就扣得到', { skip }, async () => run(mig))

test('#8702 還原驗證：沒套這張，做完扣不到那條會紅', { skip }, async () => run('', [CHARGED, ONE_CARD, ONE_CARD_ASK]))

test('#8702 還原驗證：不管同一張請求扣過沒有，會扣兩次的兩條會紅', { skip }, async () => run(cutOut(mig, ONCE), [ONE_CARD, ONE_CARD_ASK]))

test('#8702 還原驗證：放行時不分詢問卡、執行卡，只放行那條會紅', { skip }, async () => {
  const cut = mig.replace("and not (p_kind = 'exec' and exists", 'and not (exists')
  assert.notEqual(cut, mig)
  await run(cut, ['只放行送出的那一則、那一位 AI、執行卡'])
})

test('#8702 回復檔：套用後再回復，又扣不到', { skip }, async () => run(mig + down, [CHARGED, ONE_CARD, ONE_CARD_ASK]))
