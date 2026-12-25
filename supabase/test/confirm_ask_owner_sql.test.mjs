import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224475300_confirm_ask_owner.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const REQ = 'public.asn_relay_group_confirm_request'
const DEC = 'public.asn_relay_group_confirm_decide'
const fnOf = (sql, head) => {
  const i = sql.indexOf(`create or replace function ${head}(`)
  assert.ok(i >= 0, head)
  const open = sql.indexOf('$function$', i)
  return sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length)
}
const lastDefiner = head => files.filter(f => f < F && readMigration(f).includes(`create or replace function ${head}(`)).at(-1)
const once = (s, a, b) => { assert.equal(s.split(a).length, 2, a); return s.replace(a, b) }

test('#6853 靜態：請求只換「點名誰、記誰能按」與小字，決定只換小字；只給 service_role；回復檔換回上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(lastDefiner(REQ), '20261102150000_confirm_install_software.sql')
  assert.equal(lastDefiner(DEC), '20261023170200_groups_p1a_actions.sql')
  const req = fnOf(readMigration(lastDefiner(REQ)), REQ)
  const dec = fnOf(readMigration(lastDefiner(DEC)), DEC)
  let want = once(req, '  v_host uuid;\n', '')
  want = once(want, `  v_host := relay.room_host(p_room);
  v_hk := case when v_host is null then null else relay.room_human_member(p_room, v_host) end;
  if v_hk is null then return jsonb_build_object('error', 'no_host'); end if;
  select tenant_id into v_rt from relay.rooms where id = p_room;
  v_ru := (select t.owner_user from relay.tenants t where t.id = relay.member_tenant(v_key, v_rt));
`, `  select tenant_id into v_rt from relay.rooms where id = p_room;
  v_ru := (select t.owner_user from relay.tenants t where t.id = relay.member_tenant(v_key, v_rt));
  if v_ru is null then return jsonb_build_object('error', 'no_owner'); end if;
  v_hk := relay.room_human_member(p_room, v_ru);
  if v_hk is null then return jsonb_build_object('error', 'owner_not_member'); end if;
`)
  want = once(want, 'values (p_room, v_key, v_ru, v_host, p_kind, v_sum)', 'values (p_room, v_key, v_ru, v_ru, p_kind, v_sum)')
  want = once(want, "'【待主持人確認 #'", "'【待主人確認 #'")
  want = once(want, '。請主持人在群組回覆確認；', '。請主人在群組回覆確認；')
  assert.equal(fnOf(mig, REQ), want)
  assert.equal(fnOf(mig, DEC), once(once(dec, "'【主持人已確認 #'", "'【主人已確認 #'"), "'【主持人已拒絕 #'", "'【主人已拒絕 #'"))
  assert.equal(fnOf(down, REQ), req)
  assert.equal(fnOf(down, DEC), dec)
  for (const sig of ['public.asn_relay_group_confirm_request(text, text, text, text, text)', 'public.asn_relay_group_confirm_decide(uuid, text, text, uuid, boolean)']) {
    for (const sql of [mig, down]) {
      assert.ok(sql.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
      assert.ok(sql.includes(`grant execute on function ${sig} to service_role;`), sig)
    }
  }
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/)
    assert.doesNotMatch(sql, /alter table|drop |delete from|truncate/i, '不加欄位、不刪東西')
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const P1 = 'phn7a1', W1 = 'wrk9b2', R3 = 'thr5d6', WEB3 = 'webu3c'
const PID1 = 'p_' + '1'.repeat(20), PID3 = 'p_' + '3'.repeat(20)
const hash = s => createHash('sha256').update(s).digest('hex')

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
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T3}', '${U3}', '阿凱');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${R3}', '阿凱的電腦', 'k4', 'bell-r3', 'member', '${T3}', '${U3}', 'active', '電腦');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via) values
      ('${WEB3}', 'LINE', 'web:y', 'bell-web3', 'web', 'member', 'LINE', 'active', '${T3}', '${U3}', 'web', 'web-login');
    insert into relay.roster(node, name, engine) values ('${W1}', '網站夥伴', 'claude'), ('${R3}', '路人AI', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${PID1}', '${T1}', '${W1}', '網站夥伴'), ('${PID3}', '${T3}', '${R3}', '路人AI');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: [`${W1}~網站夥伴`] })
  await rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('c3'),
    p_invitee: 'line', p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: 10, p_exec_cards: 3,
  })
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U3, p_node: WEB3, p_code_hash: hash('c3') })).room_id, g.id)
  await db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [g.id, `${R3}~路人AI`])
  const ask = (node = R3, agent = '路人AI', kind = 'data_change') =>
    rpc('asn_relay_group_confirm_request', { p_node: node, p_agent: agent, p_room: g.id, p_kind: kind, p_summary: '把舊報表刪掉' })
  const decide = (id, user, node, approve = true) =>
    rpc('asn_relay_group_confirm_decide', { p_user: user, p_node: node, p_room: g.id, p_id: id, p_approve: approve })
  const status = (id, node = R3, agent = '路人AI') => rpc('asn_relay_group_confirm_status', { p_node: node, p_agent: agent, p_id: id })
  const msg = async seq => (await db.query('select from_member, body, mentions from relay.room_messages where room_id = $1 and seq = $2', [g.id, seq])).rows[0]
  const list = async (user, node) => (await rpc('asn_relay_group_confirm_list', { p_user: user, p_node: node, p_room: g.id })).confirms
  return { db, g, rpc, ask, decide, status, msg, list }
}

const scenarios = {
  '主人不是主持人：點名主人，主人按得了、主持人按不了': async w => {
    const r = await w.ask()
    assert.equal(r.status, 'pending')
    const m = await w.msg(r.seq)
    assert.deepEqual(m.mentions, [`~u:${U3}`], '點名提出請求的 AI 的主人')
    assert.equal(m.body, `【待主人確認 #${r.short}】路人AI（阿凱）要做危險操作（修改或刪除既有資料）：把舊報表刪掉。請主人在群組回覆確認；確認前不會執行。`)
    assert.deepEqual((await w.list(U3, WEB3)).map(c => c.is_host), [true], '舊版畫面看 is_host 出按鈕：主人看得到')
    assert.deepEqual((await w.list(U1, P1)).map(c => c.is_host), [false], '主持人不出按鈕')
    assert.deepEqual(await w.decide(r.id, U1, P1), { error: 'forbidden' })
    assert.equal((await w.status(r.id)).status, 'pending')
    const d = await w.decide(r.id, U3, WEB3)
    assert.equal(d.status, 'approved')
    const ok = await w.msg(d.seq)
    assert.deepEqual([ok.from_member, ok.body, ok.mentions], [`~u:${U3}`, `【主人已確認 #${r.short}】可以執行：把舊報表刪掉`, [`${R3}~路人AI`]])
  },
  '主人拒絕：小字寫主人已拒絕，AI 拿到 denied': async w => {
    const r = await w.ask()
    const d = await w.decide(r.id, U3, WEB3, false)
    assert.equal(d.status, 'denied')
    assert.equal((await w.msg(d.seq)).body, `【主人已拒絕 #${r.short}】不要執行：把舊報表刪掉`)
    assert.deepEqual(await w.status(r.id), { status: 'denied' })
  },
  '主人不在群組：回 owner_not_member，不記請求也不發訊息': async w => {
    await w.db.query("update relay.room_members set left_at = now() where room_id = $1 and member = $2", [w.g.id, `~u:${U3}`])
    const before = (await w.db.query('select count(*)::int n from relay.room_messages where room_id = $1', [w.g.id])).rows[0].n
    assert.deepEqual(await w.ask(), { error: 'owner_not_member' })
    assert.equal((await w.db.query('select count(*)::int n from relay.room_confirms')).rows[0].n, 0)
    assert.equal((await w.db.query('select count(*)::int n from relay.room_messages where room_id = $1', [w.g.id])).rows[0].n, before)
  },
  '查不到主人：回 no_owner（不是 owner_not_member），不記請求也不發訊息': async w => {
    await w.db.query('update relay.tenants set owner_user = null where id = $1', [T3])
    const before = (await w.db.query('select count(*)::int n from relay.room_messages where room_id = $1', [w.g.id])).rows[0].n
    assert.deepEqual(await w.ask(), { error: 'no_owner' })
    assert.equal((await w.db.query('select count(*)::int n from relay.room_confirms')).rows[0].n, 0)
    assert.equal((await w.db.query('select count(*)::int n from relay.room_messages where room_id = $1', [w.g.id])).rows[0].n, before)
  },
  '撤銷的設備發請求：forbidden，不記請求': async w => {
    await w.db.query("update relay.nodes set status = 'revoked' where id = $1", [R3])
    assert.deepEqual(await w.ask(), { error: 'forbidden' })
    assert.equal((await w.db.query('select count(*)::int n from relay.room_confirms')).rows[0].n, 0)
  },
  '主人用撤銷的設備按：forbidden，請求維持 pending': async w => {
    const r = await w.ask()
    await w.db.query("update relay.nodes set status = 'revoked' where id = $1", [WEB3])
    assert.deepEqual(await w.decide(r.id, U3, WEB3), { error: 'forbidden' })
    assert.deepEqual(await w.decide(r.id, U3, WEB3, false), { error: 'forbidden' })
    assert.deepEqual(await w.status(r.id), { status: 'pending' })
  },
  '送出請求後主人才離開群組：主人按回 not_member，主持人仍按不了，請求維持 pending 到過期': async w => {
    const r = await w.ask()
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, `~u:${U3}`])
    assert.deepEqual(await w.decide(r.id, U3, WEB3), { error: 'not_member' })
    assert.deepEqual(await w.decide(r.id, U3, WEB3, false), { error: 'not_member' })
    assert.deepEqual(await w.decide(r.id, U1, P1), { error: 'forbidden' })
    assert.deepEqual((await w.list(U1, P1)).map(c => c.is_host), [false])
    assert.deepEqual(await w.status(r.id), { status: 'pending' })
    await w.db.query("update relay.room_confirms set expires_at = now() - interval '1 second' where id = $1", [r.id])
    assert.deepEqual(await w.status(r.id), { status: 'expired' })
    assert.deepEqual(await w.decide(r.id, U1, P1), { error: 'forbidden' })
    assert.equal((await w.db.query('select status from relay.room_confirms where id = $1', [r.id])).rows[0].status, 'pending')
  },
  '主人就是主持人：照舊點名主持人本人，主持人按得了': async w => {
    const r = await w.ask(W1, '網站夥伴')
    assert.deepEqual((await w.msg(r.seq)).mentions, [`~u:${U1}`])
    assert.deepEqual(await w.decide(r.id, U3, WEB3), { error: 'forbidden' }, '別人不能替主人按')
    assert.equal((await w.decide(r.id, U1, P1)).status, 'approved')
    assert.deepEqual(await w.status(r.id, W1, '網站夥伴'), { status: 'approved', consumed: true })
  },
  '放行只能用一次、24 小時過期不變': async w => {
    const r = await w.ask()
    const life = (await w.db.query('select extract(epoch from (expires_at - created_at))::int s from relay.room_confirms where id = $1', [r.id])).rows[0].s
    assert.equal(life, 24 * 3600)
    await w.decide(r.id, U3, WEB3)
    assert.deepEqual(await w.status(r.id), { status: 'approved', consumed: true })
    assert.deepEqual(await w.status(r.id), { status: 'used' })
    assert.deepEqual(await w.decide(r.id, U3, WEB3), { error: 'already_decided' })
    const late = await w.ask()
    await w.db.query("update relay.room_confirms set expires_at = now() - interval '1 second' where id = $1", [late.id])
    assert.deepEqual(await w.decide(late.id, U3, WEB3), { error: 'expired' })
    assert.deepEqual(await w.status(late.id), { status: 'expired' })
  },
  '同意那則是主人說的，不扣詢問卡': async w => {
    const r = await w.ask()
    const d = await w.decide(r.id, U3, WEB3)
    assert.deepEqual(await w.rpc('asn_relay_room_card_use', { p_node: R3, p_partner_id: PID3, p_room: w.g.id, p_seq: d.seq, p_kind: 'ask', p_ask_default: 10, p_exec_default: 3 }), { free: true })
    assert.equal((await w.db.query('select count(*)::int n from relay.room_card_log')).rows[0].n, 0)
  },
}

for (const [name, run] of Object.entries(scenarios)) test(`#6853 實跑：${name}`, { skip }, async () => run(await world()))

test('#6853 還原：換回舊函式（不套這支 migration），主人不是主持人的情境要紅', { skip }, async () => {
  for (const name of ['主人不是主持人：點名主人，主人按得了、主持人按不了', '主人不在群組：回 owner_not_member，不記請求也不發訊息', '查不到主人：回 no_owner（不是 owner_not_member），不記請求也不發訊息', '同意那則是主人說的，不扣詢問卡']) {
    await assert.rejects(scenarios[name](await world(null)), name)
  }
  await scenarios['主人就是主持人：照舊點名主持人本人，主持人按得了'](await world(null))
})

test('#6853 還原：查不到主人併回 owner_not_member 時，no_owner 情境要紅', { skip }, async () => {
  const merged = once(mig, "  if v_ru is null then return jsonb_build_object('error', 'no_owner'); end if;\n  v_hk := relay.room_human_member(p_room, v_ru);\n",
    '  v_hk := case when v_ru is null then null else relay.room_human_member(p_room, v_ru) end;\n')
  await assert.rejects(scenarios['查不到主人：回 no_owner（不是 owner_not_member），不記請求也不發訊息'](await world(merged)))
  await scenarios['主人不在群組：回 owner_not_member，不記請求也不發訊息'](await world(merged))
})

test('#6853 回復檔套上去就回到舊行為：點名主持人', { skip }, async () => {
  const w = await world()
  await w.db.exec(down)
  const r = await w.ask()
  assert.deepEqual((await w.msg(r.seq)).mentions, [`~u:${U1}`])
  assert.match((await w.msg(r.seq)).body, /^【待主持人確認 #/)
})
