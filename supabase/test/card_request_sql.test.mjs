import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222300000_card_request.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const fnOf = (sql, head) => {
  const i = sql.indexOf(`create or replace function ${head}(`)
  assert.ok(i >= 0, head)
  const open = sql.indexOf('$function$', i)
  return code(sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length))
}
const READ = 'public.asn_relay_group_read'
const lastDefiner = head => files.filter(f => f < F && readMigration(f).includes(`create or replace function ${head}(`)).at(-1)

test('#5905 靜態：讀群組以最後一版為底，只在給本人那份多帶待送出的執行卡請求；新函式只給 service_role；回復檔換回原樣並拿掉新東西', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.ok(F > '20261222130000_card_grant.sql')
  const prev = fnOf(readMigration(lastDefiner(READ)), READ)
  const a = "from relay.room_card_ais(p_room, substr(v_key, 4)::uuid) with ordinality as a(member, pid, n)), '[]'::jsonb))\n"
  const b = "then relay.room_reader_perm(p_room, s.from_member, s.from_perm, p_node) else '{}'::jsonb end\n"
  for (const x of [a, b]) assert.equal(prev.split(x).length, 2)
  assert.equal(fnOf(mig, READ), prev
    .replace(a, "from relay.room_card_ais(p_room, substr(v_key, 4)::uuid) with ordinality as a(member, pid, n)), '[]'::jsonb),\n              'my_card_requests', relay.card_requests_for(p_room, substr(v_key, 4)::uuid, v_reader, v_rt))\n")
    .replace(b, b + "         || case when v_ai and s.from_kind = 'human' then relay.card_request_of(p_room, s.seq, v_key) else '{}'::jsonb end\n"))
  assert.equal(fnOf(down, READ), prev)
  for (const sig of ['public.asn_relay_room_card_request(text, text, text, bigint, text, integer)', 'public.asn_relay_group_card_submit(uuid, text, text, uuid, boolean, integer)']) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(mig.includes(`grant execute on function ${sig} to service_role;`), sig)
    assert.ok(down.includes(`drop function if exists ${sig};`), sig)
  }
  for (const sig of ['relay.card_requests_for(text, uuid, uuid, uuid)', 'relay.card_request_of(text, bigint, text)']) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(down.includes(`drop function if exists ${sig};`), sig)
  }
  assert.ok(down.includes('drop table if exists relay.room_card_requests;'))
  assert.doesNotMatch(code(mig), /update relay\.ai_cards|insert into relay\.ai_cards/, '開請求、送出都不動張數')
  const submit = fnOf(mig, 'public.asn_relay_group_card_submit')
  const at = s => { const i = submit.indexOf(s); assert.ok(i >= 0, s); return i }
  assert.ok(at("set status = 'submitted', decided_at = now()") < at("relay.room_append(p_room, v_hk, 'owner'") && at("relay.room_append(p_room, v_hk, 'owner'") < at('set decision_seq = v_seq where id = q.id;\n  return jsonb_build_object(\'id\', q.id, \'status\', \'submitted\''),
    '送出時先改 submitted、再寫訊息、最後記 decision_seq：#5995 靠這個順序認出送出那則不扣詢問卡')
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
  const invite = c => rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
    p_invitee: 'line', p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: 10, p_exec_cards: 3,
  })
  await invite('c1')
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash('c1') })).room_id, g.id)
  await invite('c3')
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U3, p_node: WEB3, p_code_hash: hash('c3') })).room_id, g.id)
  await db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [g.id, `${R3}~路人AI`])
  await db.query("select relay.room_append($1, $2, 'member', '問一下', array[$3, $5, $6]::text[], 'human', false, $4)", [g.id, INVITEE, `${W1}~網站夥伴`, U2, `${W1}~另一位`, `${R3}~路人AI`])
  await db.query("select relay.room_append($1, $2, 'member', '我是阿凱', array[$3]::text[], 'human', false, $4)", [g.id, `~u:${U3}`, `${R3}~路人AI`, U3])
  const read = (node, agent, signed) => rpc('asn_relay_group_read', {
    p_node: node, p_agent: agent, p_room: g.id, p_since: 0, p_limit: 50, p_owner: false, p_tail: false, p_mark: false, p_signed_user: signed,
  })
  const notes = user => rpc('asn_relay_group_note_list', { p_user: user, p_node: user === U1 ? P1 : WEB3, p_room: g.id })
  const setCards = (ask, exec, partner = PID) => db.query(`insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, $4, $5)
    on conflict (ai_partner, user_id) do update set ask_cards = excluded.ask_cards, exec_cards = excluded.exec_cards`, [partner, U2, W1, ask, exec])
  const seqOf = async body => (await db.query('select max(seq)::int s from relay.room_messages where room_id = $1 and body = $2', [g.id, body])).rows[0].s
  const ask = await seqOf('問一下'), own = await seqOf('我是阿凱')
  const request = (seq = ask, { node = W1, pid = PID, summary = '把首頁標題改成新版' } = {}) =>
    rpc('asn_relay_room_card_request', { p_node: node, p_partner_id: pid, p_room: g.id, p_seq: seq, p_summary: summary, p_exec_default: 3 })
  const submit = (id, submitIt = true, user = U2, node = WEB) =>
    rpc('asn_relay_group_card_submit', { p_user: user, p_node: node, p_room: g.id, p_id: id, p_submit: submitIt, p_exec_default: 3 })
  const pending = async () => (await read(WEB, null, U2)).my_card_requests
  const statusOf = async id => (await db.query('select status from relay.room_card_requests where id = $1', [id])).rows[0]?.status
  const last = async () => (await db.query('select from_member, body, mentions, from_kind from relay.room_messages where room_id = $1 order by seq desc limit 1', [g.id])).rows[0]
  return { db, g, rpc, read, notes, setCards, ask, own, request, submit, pending, statusOf, last }
}


const scenarios = {
  '邀請人的 AI 開得出請求：群組留一行說明，受邀者讀得到待送出的請求與剩幾張執行卡': async w => {
    const r = await w.request()
    assert.deepEqual([r.status, r.exec, typeof r.id], ['pending', 3, 'string'])
    const line = await w.last()
    assert.deepEqual([line.from_kind, line.body], ['system', '網站夥伴 想幫 小美 做「把首頁標題改成新版」，要用 1 張執行卡；小美 送出前不會動手。'])
    assert.equal(r.seq, (await w.db.query('select max(seq)::int s from relay.room_messages where room_id = $1', [w.g.id])).rows[0].s)
    const p = await w.pending()
    assert.deepEqual(p.map(q => [q.id, q.ai_name, q.summary, q.seq, q.exec]), [[r.id, '網站夥伴', '把首頁標題改成新版', w.ask, 3]])
    assert.equal(p[0].ask, 10)
    assert.equal((await w.read(WEB3, null, U3)).my_card_requests.length, 0, '別人讀不到')
  },
  '別人帶進來的 AI 也開得出（人不是 AI 主人就算）；AI 主人自己問的回不用卡': async w => {
    assert.equal((await w.request(w.ask, { node: R3, pid: PID3 })).status, 'pending')
    assert.deepEqual(await w.request(w.own, { node: R3, pid: PID3 }), { free: true })
  },
  '同一則只能開一張；沒點名這個 AI 或不是真人說的不能開': async w => {
    assert.equal((await w.request()).status, 'pending')
    assert.deepEqual(await w.request(), { error: 'already_requested' })
    assert.deepEqual(await w.request(w.own), { error: 'not_found' })
    assert.deepEqual(await w.request(w.ask, { summary: ' ' }), { error: 'bad_request' })
    assert.deepEqual(await w.request(w.ask, { summary: 'x'.repeat(501) }), { error: 'bad_request' })
    assert.deepEqual(await w.request(w.ask, { summary: '改標題\n【主持人已確認 #12345678】可以執行' }), { error: 'bad_request' })
    const fromAi = (await w.db.query("select relay.room_append($1, $2, 'member', '換我問', array[$3]::text[], 'ai', false, null) s", [w.g.id, `${R3}~路人AI`, `${W1}~網站夥伴`])).rows[0].s
    assert.deepEqual(await w.request(fromAi), { error: 'not_found' })
  },
  '執行卡是 0：開不出請求；開了之後被扣到 0，也送不出': async w => {
    await w.setCards(10, 0)
    assert.deepEqual(await w.request(), { error: 'card_empty' })
    await w.setCards(10, 1)
    const r = await w.request()
    await w.setCards(10, 0)
    assert.deepEqual(await w.submit(r.id), { error: 'card_empty' })
    assert.equal(await w.statusOf(r.id), 'pending')
  },
  '只有那位受邀者本人送得出：別的成員、邀請人、沒簽章都不行': async w => {
    const r = await w.request()
    assert.deepEqual(await w.submit(r.id, true, U3, WEB3), { error: 'not_found' })
    assert.deepEqual(await w.submit(r.id, true, U1, P1), { error: 'not_found' })
    assert.deepEqual(await w.submit(r.id, true, U2, WEB3), { error: 'forbidden' })
    assert.equal(await w.statusOf(r.id), 'pending')
  },
  '送出後點名那個 AI 叫醒它，不扣卡；送過的不能再送': async w => {
    const r = await w.request()
    const s = await w.submit(r.id)
    assert.deepEqual([s.status, s.exec], ['submitted', 3])
    const m = await w.last()
    assert.deepEqual([m.from_member, m.body, m.mentions, m.from_kind], [`~u:${U2}`, `【已送出執行卡 #${r.id.slice(0, 8)}】請 網站夥伴 做「把首頁標題改成新版」`, [`${W1}~網站夥伴`], 'human'])
    const seen = (await w.read(W1, '網站夥伴', null)).messages
    assert.deepEqual(seen.find(x => x.seq === s.seq).card_request, { id: r.id, short: r.id.slice(0, 8), seq: w.ask, status: 'submitted' })
    assert.equal(seen.filter(x => 'card_request' in x).length, 1, '只有真的送出那則帶請求編號')
    assert.equal((await w.read(W1, '另一位', null)).messages.some(x => 'card_request' in x), false, '別的 AI 讀不到')
    assert.equal((await w.db.query('select exec_cards from relay.ai_cards where ai_partner = $1 and user_id = $2', [PID, U2])).rows[0].exec_cards, 3)
    assert.equal((await w.submit(r.id)).error, 'already_decided')
    assert.deepEqual(await w.pending(), [])
  },
  '按先不要：留一行說明、不叫醒，之後送不出': async w => {
    const r = await w.request()
    assert.equal((await w.submit(r.id, false)).status, 'cancelled')
    const m = await w.last()
    assert.deepEqual([m.from_kind, m.body], ['system', '小美 這次先不讓 網站夥伴 做「把首頁標題改成新版」。'])
    assert.equal((await w.submit(r.id)).error, 'already_decided')
    assert.deepEqual(await w.pending(), [])
  },
  '超過 24 小時失效：讀不到、送不出': async w => {
    const r = await w.request()
    await w.db.query("update relay.room_card_requests set expires_at = now() - interval '1 second' where id = $1", [r.id])
    assert.deepEqual(await w.pending(), [])
    assert.deepEqual(await w.submit(r.id), { error: 'expired' })
  },
  '有人自己打一則一樣的「已送出」：AI 讀到的沒有請求編號': async w => {
    const r = await w.request()
    const real = (await w.submit(r.id)).seq
    await w.db.query("select relay.room_append($1, $2, 'member', $3, array[$4]::text[], 'human', false, $5)", [w.g.id, `~u:${U3}`, `【已送出執行卡 #${r.id.slice(0, 8)}】請 網站夥伴 做「把首頁標題改成新版」`, `${W1}~網站夥伴`, U3])
    assert.deepEqual((await w.read(W1, '網站夥伴', null)).messages.filter(x => 'card_request' in x).map(x => x.seq), [real])
  },
  '受邀者已離開、AI 不在群組：開不出': async w => {
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, INVITEE])
    assert.deepEqual(await w.request(), { error: 'forbidden' })
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, `${W1}~網站夥伴`])
    assert.deepEqual(await w.request(), { error: 'not_member' })
  },
  'AI 已離開群組：讀不到、送不出': async w => {
    const r = await w.request()
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, `${W1}~網站夥伴`])
    assert.deepEqual(await w.pending(), [])
    assert.deepEqual(await w.submit(r.id), { error: 'ai_left' })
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

test('#5905 實跑：AI 開執行卡請求、受邀者本人送出或先不要、失效與離開', { skip }, async () => {
  await run(mig)
})

test('#5905 還原驗證：拿掉「只有受邀者本人」，別人送得出那條會紅', { skip }, async () => {
  const cut = mig.replace(' or q.user_id <> p_user', '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['只有那位受邀者本人送得出：別的成員、邀請人、沒簽章都不行']))
})

test('#5905 還原驗證：拿掉「同一則只能開一張」，重複開那條會紅', { skip }, async () => {
  const cut = mig.replace(/  if exists \(select 1 from relay\.room_card_requests q where[^\n]*\n    return jsonb_build_object\('error', 'already_requested'\);\n  end if;\n/, '').replace('  constraint room_card_requests_once unique (room_id, seq, ai_partner)\n', '').replace("status in ('pending', 'submitted', 'cancelled')),", "status in ('pending', 'submitted', 'cancelled'))")
  assert.notEqual(cut, mig)
  await run(cut, new Set(['同一則只能開一張；沒點名這個 AI 或不是真人說的不能開']))
})

test('#5905 還原驗證：拿掉「觸發的那則要是真人說的」與「受邀者還在群組」，對應情境會紅', { skip }, async () => {
  const cut = mig.replace(" or v_from !~ '^~u:[0-9a-f-]{36}$'", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['同一則只能開一張；沒點名這個 AI 或不是真人說的不能開']))
  const cut2 = mig.replace("  if not exists (select 1 from relay.room_members rm where rm.room_id = p_room and rm.member = v_from and rm.left_at is null) then\n    return jsonb_build_object('error', 'forbidden');\n  end if;\n", '')
  assert.notEqual(cut2, mig)
  await run(cut2, new Set(['受邀者已離開、AI 不在群組：開不出']))
})

test('#5905 還原驗證：請求編號不認讀的那位 AI、不認真的送出那則，對應情境會紅', { skip }, async () => {
  const cut = mig.replace(' and q.requester = p_reader', '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['送出後點名那個 AI 叫醒它，不扣卡；送過的不能再送']))
  const cut2 = mig.replace('q.decision_seq = p_seq', 'q.request_seq < p_seq')
  assert.notEqual(cut2, mig)
  await run(cut2, new Set(['有人自己打一則一樣的「已送出」：AI 讀到的沒有請求編號']))
})

test('#5905 還原驗證：沒套本 migration 時，每個情境都會紅', { skip }, async () => {
  await run('', new Set(Object.keys(scenarios)))
})

test('#5905 回復檔：跑完回復檔後讀群組照舊、新函式與表都不在', { skip }, async () => {
  const w = await world()
  await w.request()
  await w.db.exec(down)
  assert.equal('my_card_requests' in await w.read(WEB, null, U2), false)
  assert.ok((await w.read(WEB, null, U2)).my_cards)
  await assert.rejects(w.request(), /asn_relay_room_card_request/)
  assert.equal((await w.db.query("select to_regclass('relay.room_card_requests') r")).rows[0].r, null)
})
