import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261221930000_room_member_perm_read.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).map(l => l.replace(/\s+--.*$/, '')).join('\n')
const fnOf = (sql, name) => {
  const i = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(i >= 0, name)
  const open = sql.indexOf('$function$', i)
  return code(sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length))
}
const lastDefiner = name => files.filter(f => f < F && new RegExp(`create or replace function\\s+${name.replace('.', '\\.')}\\s*\\(`, 'i').test(readMigration(f))).at(-1)

test('#4399 靜態：四個函式都以最後一版為底，只換這張的幾段；回復檔換回同一份', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  const edits = {
    'relay.room_append': ['20261023170000_groups_p1a_schema.sql', [
      ['is_seed, suppressed)\n', 'is_seed, suppressed, from_perm)\n'],
      ["coalesce(p_suppressed, '{}'));", "coalesce(p_suppressed, '{}'),\n            case when p_kind is distinct from 'system' then (select rm.perm from relay.room_members rm where rm.room_id = p_room and rm.member = p_from) end);"]]],
    'public.asn_relay_room_post': ['20261213010000_room_no_post_limits.sql', [
      ["  if not p_owner and p_agent is not null and btrim(p_agent) <> ''\n",
        "  if exists (select 1 from relay.room_members rm where rm.room_id = p_room and rm.member = v_key and rm.perm = 'view') then\n    return jsonb_build_object('error', 'view_only');\n  end if;\n  if not p_owner and p_agent is not null and btrim(p_agent) <> ''\n"]]],
    'public.asn_relay_group_read': ['20261024210000_group_read_wakes.sql', [
      ['  v_wakes jsonb;\n', '  v_wakes jsonb;\n  v_ai boolean;\n'],
      ['  v_mem := relay.receipt_members(p_room, v_reader, v_rt);\n',
        "  v_mem := relay.receipt_members(p_room, v_reader, v_rt);\n  v_ai := not coalesce(p_owner, false) and v_key <> '~owner' and v_key not like '~u:%';\n"],
      ["              else '{}'::jsonb end\n      order by s.seq)",
        "              else '{}'::jsonb end\n         || case when v_ai and s.from_kind is distinct from 'system' then relay.room_reader_perm(p_room, s.from_member, s.from_perm, p_node) else '{}'::jsonb end\n      order by s.seq)"],
      ["'reads', v_reads, 'wakes', v_wakes);",
        "'reads', v_reads, 'wakes', v_wakes)\n    || case when v_ai then jsonb_build_object('room_perm', relay.node_cap_fresh(p_node, 'room_perm')) else '{}'::jsonb end;"]]],
    'public.asn_relay_set_node_caps': ['20261221510000_node_caps_cloud_presence.sql', [
      ["'ask_show', 'cloud_presence')", "'ask_show', 'cloud_presence', 'room_perm')"]]],
  }
  for (const [name, [prev, reps]] of Object.entries(edits)) {
    assert.equal(lastDefiner(name), prev, name)
    const before = fnOf(readMigration(prev), name)
    let want = before
    for (const [a, b] of reps) { assert.equal(want.split(a).length, 2, `${name} 底稿只出現一次：${a}`); want = want.replace(a, b) }
    assert.equal(fnOf(mig, name), want, `${name} 除了這幾段，其餘與上一版逐字相同`)
    assert.equal(fnOf(down, name), before, `${name} 回復檔換回上一版`)
  }
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  assert.ok(mig.includes('revoke all on function relay.room_reader_perm(text, text, text, text) from public, anon, authenticated;'))
  assert.ok(down.includes('drop function if exists relay.room_reader_perm(text, text, text, text);'))
  assert.ok(down.includes('alter table relay.room_messages drop column if exists from_perm;'))
  assert.doesNotMatch(mig, /--/, '不留註釋')
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const PHN = 'phn7a1', W1 = 'wrk9b2', Q2 = 'oth3c4', Q3 = 'thr5d6', R1 = 'rol8e7'
const hash = s => createHash('sha256').update(s).digest('hex')

async function boot({ apply = true } = {}) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
  if (apply) await db.exec(mig)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '邀請人'), ('${T2}', '${U2}', '案主'), ('${T3}', '${U3}', '同事');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${Q2}', '案主的手機', 'k3', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('${Q3}', '同事的電腦', 'k4', 'bell-q3', 'member', '${T3}', '${U3}', 'active', '電腦'),
      ('${R1}', '租戶角色節點', 'k5', 'bell-r1', 'member', '${T1}', null, 'active', '角色');
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', 'p01', 'claude', now()), ('${Q3}', 'p03', 'claude', now()), ('${R1}', 'r01', 'claude', now());`)
  return db
}
const rpc = async (db, fn, args) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}

async function world(opts) {
  const db = await boot(opts)
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  assert.ok(g.id, JSON.stringify(g))
  const invite = async (c, extra) => rpc(db, 'asn_relay_group_invite_create', {
    p_user: U1, p_node: PHN, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
    p_invitee: null, p_perm: null, p_ai_note: null, p_consent_version: null, ...extra,
  })
  await invite('client', { p_perm: 'ask', p_ai_note: '案主', p_consent_version: '2993-v9' })
  assert.ok((await rpc(db, 'asn_relay_group_invite_accept', { p_user: U2, p_node: Q2, p_code_hash: hash('client') })).room_id)
  await invite('peer', {})
  assert.ok((await rpc(db, 'asn_relay_group_invite_accept', { p_user: U3, p_node: Q3, p_code_hash: hash('peer') })).room_id)
  await db.query(`insert into relay.room_members(room_id, member) values ($1, $2), ($1, $3)`, [g.id, `${Q3}~p03`, `${R1}~r01`])
  const post = (user, node, body, reply = null) => reply
    ? rpc(db, 'asn_relay_room_post_reply', { p_node: node, p_agent: null, p_room: g.id, p_body: body, p_mentions: [], p_owner: false, p_signed_user: user, p_reply_to_seq: reply })
    : rpc(db, 'asn_relay_room_post', { p_node: node, p_agent: null, p_room: g.id, p_body: body, p_mentions: [], p_owner: false, p_signed_user: user })
  const readAi = (node, agent) => rpc(db, 'asn_relay_room_read', { p_node: node, p_agent: agent, p_room: g.id, p_since: 0, p_limit: 50, p_owner: false, p_tail: false, p_mark: false })
  const readHuman = (user, node) => rpc(db, 'asn_relay_group_read', { p_node: node, p_agent: null, p_room: g.id, p_since: 0, p_limit: 50, p_owner: false, p_tail: false, p_mark: false, p_signed_user: user })
  const of = (r, body) => r.messages.find(m => m.body === body)
  const pick = m => ({ from_perm: m.from_perm, from_note: m.from_note })
  const setPerm = p => db.query(`update relay.room_members set perm = $2 where room_id = $1 and member = $3`, [g.id, p, '~u:' + U2])
  return { db, g, post, readAi, readHuman, of, pick, setPerm }
}

const scenarios = {
  '能問的成員發言：邀請人的 AI 讀到級別與身分備註': async w => {
    assert.ok((await w.post(U2, Q2, '幫我看報價')).seq)
    assert.deepEqual(w.pick(w.of(await w.readAi(W1, 'p01'), '幫我看報價')), { from_perm: 'ask', from_note: '案主' })
  },
  '別人的 AI 讀到級別，讀不到身分備註': async w => {
    await w.post(U2, Q2, '幫我看報價')
    assert.deepEqual(w.pick(w.of(await w.readAi(Q3, 'p03'), '幫我看報價')), { from_perm: 'ask', from_note: undefined })
  },
  '真人讀不到級別與身分備註，回應也沒有能力欄': async w => {
    await w.post(U2, Q2, '幫我看報價')
    const r = await w.readHuman(U1, PHN)
    assert.deepEqual(w.pick(w.of(r, '幫我看報價')), { from_perm: undefined, from_note: undefined })
    assert.equal('room_perm' in r, false)
  },
  '降級立即生效：舊訊息也照現在較低的級別': async w => {
    await w.post(U2, Q2, '降級前')
    await w.setPerm('view')
    assert.equal(w.of(await w.readAi(W1, 'p01'), '降級前').from_perm, 'view')
  },
  '只看的成員發言與回覆都被擋，不寫入': async w => {
    await w.setPerm('view')
    assert.deepEqual(await w.post(U2, Q2, '我想說話'), { error: 'view_only' })
    const s = (await w.post(U3, Q3, '同事發言')).seq
    assert.deepEqual(await w.post(U2, Q2, '回覆也不行', s), { error: 'view_only' })
    assert.equal((await w.db.query(`select count(*)::int n from relay.room_messages where room_id = $1 and body in ('我想說話', '回覆也不行')`, [w.g.id])).rows[0].n, 0)
  },
  '同租戶但不是邀請人名下的節點：讀得到級別，讀不到身分備註': async w => {
    await w.post(U2, Q2, '幫我看報價')
    assert.deepEqual(w.pick(w.of(await w.readAi(R1, 'r01'), '幫我看報價')), { from_perm: 'ask', from_note: undefined })
  },
  '系統訊息不帶級別': async w => {
    const sys = (await w.readAi(W1, 'p01')).messages.filter(m => m.from_kind === 'system')
    assert.ok(sys.length > 0)
    for (const m of sys) assert.deepEqual(w.pick(m), { from_perm: undefined, from_note: undefined })
    assert.equal((await w.db.query(`select count(*)::int n from relay.room_messages where room_id = $1 and from_kind = 'system' and from_perm is not null`, [w.g.id])).rows[0].n, 0)
  },
  '沒有級別的成員照舊，不帶級別': async w => {
    await w.post(U3, Q3, '一般成員')
    assert.deepEqual(w.pick(w.of(await w.readAi(W1, 'p01'), '一般成員')), { from_perm: undefined, from_note: undefined })
  },
  'AI 讀者回應帶這台有沒有回報 room_perm 能力': async w => {
    assert.equal((await w.readAi(W1, 'p01')).room_perm, false)
    await w.db.query(`insert into relay.asn_presence(node, window_name, version, status) values ($1, 'ASN', '0.4.1', 'online')`, [W1])
    assert.deepEqual(await rpc(w.db, 'asn_relay_set_node_caps', { p_node: W1, p_caps: JSON.stringify({ room_perm: 1 }) }), { ok: true })
    assert.equal((await w.readAi(W1, 'p01')).room_perm, true)
  },
}

test('#4399 實跑：AI 讀者看到級別與備註、只看不能發言、能力欄照實', { skip }, async () => {
  for (const [name, fn] of Object.entries(scenarios)) await (await openWorld(() => world()))(fn).catch(e => { e.message = `${name}：${e.message}`; throw e })
})

test('#4399 還原驗證：沒套本 migration 時，只有「真人」「沒有級別」兩條仍綠，其餘都紅', { skip }, async () => {
  const green = new Set(['真人讀不到級別與身分備註，回應也沒有能力欄', '沒有級別的成員照舊，不帶級別'])
  for (const [name, fn] of Object.entries(scenarios)) {
    const outcome = await (await openWorld(() => world({ apply: false })))(fn).then(() => 'green', () => 'red')
    assert.equal(outcome, green.has(name) ? 'green' : 'red', name)
  }
})

test('#4399 回復檔：套完再回復，發言照常、欄位拿掉', { skip }, async () => {
  const w = await world()
  await w.post(U2, Q2, '回復前')
  await w.db.exec(down)
  assert.ok((await w.post(U2, Q2, '回復後')).seq)
  const cols = (await w.db.query(`select column_name from information_schema.columns where table_schema = 'relay' and table_name = 'room_messages' and column_name = 'from_perm'`)).rows
  assert.deepEqual(cols, [])
  assert.equal(w.of(await w.readAi(W1, 'p01'), '回復後').from_perm, undefined)
})
