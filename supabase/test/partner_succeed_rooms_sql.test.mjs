import { track, closeAtEnd, fastPGlite, useThenClose } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224460000_partner_succeed_rooms.sql'
const PREV = '20261211150000_usage_archive.sql'
const DOWN = `../rollback/${F.replace('.sql', '_down.sql')}`
const mig = readMigration(F)
const files = migrationFiles()
const SIG = 'public.asn_relay_partner_succeed(uuid, text, text, text, text)'
const fnOf = sql => sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION public.asn_relay_partner_succeed'), sql.indexOf('$function$;', sql.indexOf('CREATE OR REPLACE FUNCTION public.asn_relay_partner_succeed')))
const MOVE_FROM = '  perform 1 from relay.rooms r where r.id in ('
const MOVE_TO = '  update relay.room_wakes set partner_id = v_p.partner_id where partner_id = v_n.partner_id;\n'
const withoutMove = sql => sql.slice(0, sql.indexOf(MOVE_FROM)) + sql.slice(sql.indexOf(MOVE_TO) + MOVE_TO.length)

test('#6855 靜態：沒有註解、begin／commit、回復檔換回前一版；簽名與權限照舊；搬移在刪掉舊夥伴之前；先鎖群組列再鎖張數', () => {
  assert.ok(fs.existsSync(new URL(DOWN, new URL('../migrations/', import.meta.url))), '回復檔存在')
  const down = readMigration(DOWN)
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1, '版本號沒撞')
  const defs = files.filter(f => f <= F && /function public\.asn_relay_partner_succeed\(/i.test(readMigration(f)))
  assert.deepEqual(defs.slice(-2), [PREV, F], '疊在主線最後一版之上')
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.match(sql, /^set local lock_timeout = '5s';$/m)
    assert.doesNotMatch(sql, /--/)
    assert.ok(sql.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
    assert.ok(sql.includes(`grant execute on function ${SIG} to service_role;`))
    assert.match(fnOf(sql), /SECURITY DEFINER\n SET search_path TO ''/)
  }
  assert.equal(fnOf(down), fnOf(readMigration(PREV)), '回復檔的函式就是前一版')
  assert.equal(fnOf(withoutMove(mig)), fnOf(readMigration(PREV)), '只多加搬移段，其餘照前一版')
  const body = fnOf(mig)
  const roomLock = body.indexOf(MOVE_FROM), cardLock = body.indexOf('  perform 1 from relay.ai_cards c')
  const firstWrite = body.indexOf('  with kept_prev as (')
  assert.ok(roomLock > 0 && cardLock > roomLock && firstWrite > cardLock, '先鎖群組列再鎖張數那一列，跟扣卡同方向')
  assert.ok(body.indexOf(MOVE_TO) < body.indexOf('  delete from relay.partners where partner_id = v_n.partner_id;'), '搬完才刪舊夥伴列（ai_cards 跟著刪會清掉張數）')
  for (const t of ['room_members', 'ai_cards', 'room_card_log', 'room_card_requests', 'room_wakes']) assert.match(body, new RegExp(`update relay\\.${t}\\b`), t)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const P1 = 'phn7a1', OLD = 'old9b2', NEW = 'new3c4', WEB = 'webu2a'
const hash = s => createHash('sha256').update(s).digest('hex')
const INVITEE = `~u:${U2}`
const KEY_OLD = `${OLD}~網站夥伴`, KEY_NEW = `${NEW}~網站夥伴二號`
const KEPT = 'p_' + '1'.repeat(20), GONE = 'p_' + '2'.repeat(20)

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world(sql, { both = false } = {}) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (sql) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${OLD}', '舊電腦', 'k2', 'bell-o', 'member', '${T1}', '${U1}', 'active', '舊電腦'),
      ('${NEW}', '新電腦', 'k3', 'bell-n', 'member', '${T1}', '${U1}', 'active', '新電腦');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via)
      values ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login');
    insert into relay.roster(node, name, engine) values ('${NEW}', '網站夥伴二號', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${KEPT}', '${T1}', '${OLD}', '網站夥伴'), ('${GONE}', '${T1}', '${NEW}', '網站夥伴二號');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: both ? [KEY_NEW, KEY_OLD] : [KEY_NEW] })
  assert.ok(g.id, JSON.stringify(g))
  await rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('c1'),
    p_invitee: 'line', p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: 2, p_exec_cards: 1,
  })
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash('c1') })).room_id, g.id)
  const say = async (body, mentions = [KEY_NEW]) => (await db.query(`select relay.room_append($1, $2, 'member', $3, $4::text[], 'human', false, $5) s`, [g.id, INVITEE, body, mentions, U2])).rows[0].s
  const use = (seq, kind, pid = KEPT) =>
    rpc('asn_relay_room_card_use', { p_node: NEW, p_partner_id: pid, p_room: g.id, p_seq: seq, p_kind: kind, p_ask_default: 10, p_exec_default: 3 })
  const ask = (seq, pid = KEPT) => rpc('asn_relay_room_card_request', { p_node: NEW, p_partner_id: pid, p_room: g.id, p_seq: seq, p_summary: '換主視覺', p_exec_default: 3 })
  const submit = id => rpc('asn_relay_group_card_submit', { p_user: U2, p_node: WEB, p_room: g.id, p_id: id, p_submit: true, p_exec_default: 3 })
  const succeed = () => rpc('asn_relay_partner_succeed', { p_user: U1, p_caller: P1, p_predecessor: KEPT, p_node: NEW, p_name: '網站夥伴二號' })
  const cards = async (pid = KEPT) => {
    const r = (await db.query('select ask_cards, exec_cards from relay.ai_cards where ai_partner = $1 and user_id = $2', [pid, U2])).rows[0]
    return r ? [r.ask_cards, r.exec_cards] : null
  }
  const aiRows = async () => (await db.query("select member, partner_id, left_at is null as active, perm from relay.room_members where room_id = $1 and member like '%~%' and member not like '~%' order by member", [g.id])).rows
  const count = async (sql, args) => (await db.query(sql, args)).rows[0].n
  return { db, g, say, use, ask, submit, succeed, cards, aiRows, count }
}

const succeeded = async w => assert.deepEqual(await w.succeed(), { ok: true, partner_id: KEPT })

const scenarios = {
  '接手後用留下的編號扣卡、開執行卡請求、受邀者送出都成功': async w => {
    await succeeded(w)
    const s = await w.say('首頁主視覺是哪一張？')
    assert.deepEqual(await w.use(s, 'ask'), { remaining: 1 })
    const t = await w.say('換成春天那張吧。')
    const q = await w.ask(t)
    assert.equal(q.status, 'pending', JSON.stringify(q))
    assert.equal((await w.submit(q.id)).status, 'submitted')
    assert.deepEqual(await w.use(t, 'exec'), { remaining: 0 })
    assert.deepEqual(await w.use(s, 'ask', GONE), { error: 'not_member' }, '被換掉的編號已不在群組')
  },
  '受邀者張數不變：邀請給的張數跟著換到留下的編號，被換掉的編號不留': async w => {
    assert.deepEqual(await w.cards(GONE), [2, 1])
    assert.equal(await w.cards(), null)
    await succeeded(w)
    assert.deepEqual(await w.cards(), [2, 1])
    assert.equal(await w.cards(GONE), null)
  },
  '舊的「扣過一次」跟著搬：接手前扣過的那則，接手後重扣回上次結果、不再少一張': async w => {
    const s = await w.say('問一下')
    assert.deepEqual(await w.use(s, 'ask', GONE), { remaining: 1 })
    await succeeded(w)
    assert.deepEqual(await w.use(s, 'ask'), { remaining: 1, repeat: true })
    assert.deepEqual(await w.cards(), [1, 1])
    assert.equal(await w.count("select count(*)::int n from relay.room_card_log where ai_partner = $1 and action = 'use'", [KEPT]), 1)
  },
  '接手前開的執行卡請求跟著搬：受邀者照樣能送出': async w => {
    const t = await w.say('換成春天那張吧。')
    const q = await w.ask(t, GONE)
    assert.equal(q.status, 'pending', JSON.stringify(q))
    await succeeded(w)
    assert.equal((await w.submit(q.id)).status, 'submitted')
    assert.deepEqual(await w.use(t, 'exec'), { remaining: 0 })
    assert.equal(await w.count('select count(*)::int n from relay.room_card_requests where ai_partner = $1', [GONE]), 0)
  },
  '叫醒紀錄跟著搬到留下的編號': async w => {
    await w.db.query("insert into relay.room_wakes(room_id, target, from_tenant, from_member, card) values ($1, $2, $3, $4, true), ($1, $2, $3, $4, false)", [w.g.id, KEY_NEW, T2, INVITEE])
    assert.equal(await w.count('select count(*)::int n from relay.room_wakes where partner_id = $1', [GONE]), 2)
    await succeeded(w)
    assert.equal(await w.count('select count(*)::int n from relay.room_wakes where partner_id = $1', [GONE]), 0)
    assert.equal(await w.count('select count(*)::int n from relay.room_wakes where partner_id = $1', [KEPT]), 2)
  },
}

const bothScenarios = {
  '同群組兩個編號都是成員：只剩一列（新電腦那把鍵、留下的編號），張數各取較大': async w => {
    assert.deepEqual((await w.aiRows()).map(r => [r.member, r.partner_id]), [[KEY_NEW, GONE], [KEY_OLD, KEPT]])
    assert.deepEqual([await w.cards(), await w.cards(GONE)], [[2, 1], [2, 1]])
    await w.db.query('update relay.ai_cards set ask_cards = 1, exec_cards = 3 where ai_partner = $1 and user_id = $2', [GONE, U2])
    await succeeded(w)
    assert.deepEqual(await w.aiRows(), [{ member: KEY_NEW, partner_id: KEPT, active: true, perm: null }])
    assert.deepEqual([await w.cards(), await w.cards(GONE)], [[2, 3], null], '合併規則：兩邊都有時詢問卡、執行卡各自取較大，換一次電腦不多拿一份')
    const s = await w.say('問一下')
    assert.deepEqual(await w.use(s, 'ask'), { remaining: 1 })
  },
  '合併時舊那列待確認的確認請求改指留下那把鍵，已決定的不動': async w => {
    const ins = status => w.db.query("insert into relay.room_confirms(room_id, requester, requester_user, host_user, kind, summary, status) values ($1, $2, $3, $3, 'other', '要不要部署', $4) returning id", [w.g.id, KEY_OLD, U1, status])
    const pending = (await ins('pending')).rows[0].id, done = (await ins('approved')).rows[0].id
    await succeeded(w)
    const who = async id => (await w.db.query('select requester from relay.room_confirms where id = $1', [id])).rows[0].requester
    assert.deepEqual([await who(pending), await who(done)], [KEY_NEW, KEY_OLD])
  },
  '合併時舊那列的待處理請求改指留下那把鍵；同一則兩邊都扣過，留下的編號那筆擋重扣': async w => {
    const s = await w.say('兩位都看一下', [KEY_NEW, KEY_OLD])
    assert.deepEqual(await w.use(s, 'ask', GONE), { remaining: 1 })
    const old = await w.db.query(`select public.asn_relay_room_card_request(p_node => $1, p_partner_id => $2, p_room => $3, p_seq => $4, p_summary => '舊那位做', p_exec_default => 3) r`, [OLD, KEPT, w.g.id, s])
    assert.equal(old.rows[0].r.status, 'pending', JSON.stringify(old.rows[0].r))
    assert.equal((await w.db.query(`select (public.asn_relay_room_card_use(p_node => $1, p_partner_id => $2, p_room => $3, p_seq => $4, p_kind => 'ask', p_ask_default => 10, p_exec_default => 3))->>'remaining' r`, [OLD, KEPT, w.g.id, s])).rows[0].r, '1')
    await succeeded(w)
    assert.deepEqual(await w.use(s, 'ask'), { remaining: 1, repeat: true })
    assert.deepEqual(await w.cards(), [1, 1])
    assert.equal((await w.submit(old.rows[0].r.id)).status, 'submitted', '請求的發起鍵換成留下那列，送出不會回 ai_left')
  },
}

const run = async (sql, red) => {
  for (const [list, opt] of [[scenarios, {}], [bothScenarios, { both: true }]]) {
    for (const [name, fn] of Object.entries(list)) {
      const outcome = await useThenClose(await world(sql, opt), fn).then(() => 'green', e => {
        if (red) return 'red'
        e.message = `${name}：${e.message}`
        throw e
      })
      if (red) assert.equal(outcome, red.has(name) ? 'red' : 'green', name)
    }
  }
}

test('#6855 實跑：接手後群組成員、張數、扣卡與請求紀錄、叫醒紀錄都換到留下的編號', { skip }, async () => {
  await run(mig)
})

test('#6855 還原驗證：拿掉搬移段，每一條都紅（含扣卡與請求、張數、重扣三條）', { skip }, async () => {
  const cut = withoutMove(mig)
  assert.notEqual(cut, mig)
  await run(cut, new Set([...Object.keys(scenarios), ...Object.keys(bothScenarios)]))
})

test('#6855 還原驗證：張數改成相加或直接丟掉被換掉那份，兩邊都有張數那條都紅', { skip }, async () => {
  const max = '     set ask_cards = greatest(c.ask_cards, o.ask_cards), exec_cards = greatest(c.exec_cards, o.exec_cards), updated_at = now()\n'
  assert.equal(mig.split(max).length, 2)
  const both = '同群組兩個編號都是成員：只剩一列（新電腦那把鍵、留下的編號），張數各取較大'
  await run(mig.replace(max, '     set ask_cards = c.ask_cards + o.ask_cards, exec_cards = c.exec_cards + o.exec_cards, updated_at = now()\n'), new Set([both, '合併時舊那列的待處理請求改指留下那把鍵；同一則兩邊都扣過，留下的編號那筆擋重扣']))
  await run(mig.replace(max, '     set updated_at = now()\n'), new Set([both]))
})
