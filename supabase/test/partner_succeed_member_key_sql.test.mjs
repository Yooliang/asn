import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224470000_partner_succeed_member_key.sql'
const PREV = '20261224460000_partner_succeed_rooms.sql'
const PREV_RENAME = '20261025020000_wake_info_follow_rename.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const SIGS = {
  'relay.room_member_key_move': 'text, text, text', 'relay.partner_rooms_rekey': 'text',
  'relay.window_rename_members': 'text, text, text', 'public.asn_relay_partner_succeed': 'uuid, text, text, text, text',
}
const BACKFILL = `  update relay.room_members m set partner_id = relay.room_member_partner(m.member)
   where m.partner_id is null and position('~' in m.member) > 1
     and relay.room_member_partner(m.member) in (v_p.partner_id, v_n.partner_id);
`
const fnOf = (sql, name) => { const a = sql.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`); return sql.slice(a, sql.indexOf('$function$;', a)) }

test('#6922 靜態：交易與等鎖、權限只給後台、換鍵在刪舊夥伴與更新現用電腦之後、回復檔換回前一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1, '版本號沒撞')
  assert.deepEqual(files.filter(f => f <= F && /function public\.asn_relay_partner_succeed\(/i.test(readMigration(f))).slice(-2), [PREV, F], '疊在前一版之上')
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.match(sql, /^set local lock_timeout = '5s';$/m)
  }
  for (const [name, args] of Object.entries(SIGS)) {
    assert.ok(mig.includes(`revoke all on function ${name}(${args}) from public, anon, authenticated;`), name)
    assert.equal(mig.includes(`grant execute on function ${name}(${args}) to service_role;`), name.startsWith('public.'), name)
    assert.match(fnOf(mig, name), /SECURITY DEFINER\n SET search_path TO ''/)
  }
  assert.equal(fnOf(down, 'public.asn_relay_partner_succeed'), fnOf(readMigration(PREV), 'public.asn_relay_partner_succeed'))
  assert.equal(fnOf(down, 'relay.window_rename_members'), fnOf(readMigration(PREV_RENAME), 'relay.window_rename_members'))
  const body = fnOf(mig, 'public.asn_relay_partner_succeed')
  const at = s => { assert.equal(body.split(s).length, 2, s); return body.indexOf(s) }
  const order = [at('perform relay.pair_reident('), at('  perform 1 from relay.rooms r'), at(BACKFILL), at('  perform 1 from relay.ai_cards c'), at('  delete from relay.partners where'), at('    set node = p_node'), at('  perform relay.partner_rooms_rekey(v_p.partner_id);')]
  assert.deepEqual(order, [...order].sort((a, b) => a - b))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const P1 = 'phn7a1', OLD = 'old9b2', NEW = 'new3c4', WEB = 'webu2a'
const INVITEE = `~u:${U2}`
const KEY_OLD = `${OLD}~網站夥伴`, KEY_NEW = `${NEW}~網站夥伴二號`, OTHER = `${P1}~旁人`
const KEPT = 'p_' + '1'.repeat(20), GONE = 'p_' + '2'.repeat(20), STALE = 'p_' + '3'.repeat(20)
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

async function world(sql, ai = [KEY_OLD]) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (sql === mig) for (const f of files.filter(f => f >= F)) await db.exec(runnable(readMigration(f)))
  else if (sql) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${OLD}', '舊電腦', 'k2', 'bell-o', 'member', '${T1}', '${U1}', 'active', '舊電腦'),
      ('${NEW}', '新電腦', 'k3', 'bell-n', 'member', '${T1}', '${U1}', 'active', '新電腦');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via)
      values ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login');
    insert into relay.roster(node, name, engine) values ('${NEW}', '網站夥伴二號', 'claude'), ('${P1}', '旁人', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${KEPT}', '${T1}', '${OLD}', '網站夥伴'), ('${GONE}', '${T1}', '${NEW}', '網站夥伴二號'), ('${STALE}', '${T1}', '${P1}', '別人');`)
  const q = async (s, args = []) => (await db.query(s, args)).rows
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await q(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k])))[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: ai })
  assert.ok(g.id, JSON.stringify(g))
  await rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('c1'),
    p_invitee: 'line', p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: 2, p_exec_cards: 1,
  })
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash('c1') })).room_id, g.id)
  const append = async (from, body, mentions, kind, user = null) =>
    Number((await q(`select relay.room_append($1, $2, 'member', $3, $4::text[], $5, false, $6) s`, [g.id, from, body, mentions, kind, user]))[0].s)
  return {
    db, q, rpc, room: g.id, append,
    say: (body, mentions = [KEY_NEW]) => append(INVITEE, body, mentions, 'human', U2),
    use: (seq, kind, node = NEW) => rpc('asn_relay_room_card_use', { p_node: node, p_partner_id: KEPT, p_room: g.id, p_seq: seq, p_kind: kind, p_ask_default: 10, p_exec_default: 3 }),
    ask: (seq, node = NEW) => rpc('asn_relay_room_card_request', { p_node: node, p_partner_id: KEPT, p_room: g.id, p_seq: seq, p_summary: '換主視覺', p_exec_default: 3 }),
    submit: id => rpc('asn_relay_group_card_submit', { p_user: U2, p_node: WEB, p_room: g.id, p_id: id, p_submit: true, p_exec_default: 3 }),
    succeed: () => rpc('asn_relay_partner_succeed', { p_user: U1, p_caller: P1, p_predecessor: KEPT, p_node: NEW, p_name: '網站夥伴二號' }),
    read: (node, agent, since = 0) => rpc('asn_relay_group_read', { p_node: node, p_agent: agent, p_room: g.id, p_since: since, p_limit: 200, p_owner: false, p_tail: false, p_mark: true, p_signed_user: null }),
    post: (node, agent) => rpc('asn_relay_room_post', { p_node: node, p_agent: agent, p_room: g.id, p_body: '我來了', p_mentions: [], p_owner: false }),
    confirm: (node, agent) => rpc('asn_relay_group_confirm_request', { p_node: node, p_agent: agent, p_room: g.id, p_kind: 'deploy', p_summary: '要不要部署' }),
    status: (node, agent, id) => rpc('asn_relay_group_confirm_status', { p_node: node, p_agent: agent, p_id: id, p_consume: false }),
    members: () => q("select member, partner_id, left_at is null as active from relay.room_members where room_id = $1 and position('~' in member) > 1 order by member", [g.id]),
  }
}
const succeeded = async w => assert.deepEqual(await w.succeed(), { ok: true, partner_id: KEPT })
const NEW_AI = ['網站夥伴二號'], OLD_AI = ['網站夥伴']

const scenarios = {
  '前任在、新電腦不在：接手後新電腦扣卡、開執行卡請求、受邀者送出都成功': [[KEY_OLD], async w => {
    await succeeded(w)
    assert.deepEqual(await w.members(), [{ member: KEY_NEW, partner_id: KEPT, active: true }])
    const s = await w.say('首頁主視覺是哪一張？')
    assert.equal((await w.use(s, 'ask')).remaining, 1)
    const t = await w.say('換成春天那張吧。')
    const q = await w.ask(t)
    assert.equal(q.status, 'pending', JSON.stringify(q))
    const sent = await w.submit(q.id)
    assert.equal(sent.status, 'submitted', JSON.stringify(sent))
    const seen = (await w.read(NEW, ...NEW_AI)).messages.find(m => m.seq === sent.seq)
    assert.equal(seen.card_request.id, q.id, '新電腦讀得到已送出的執行卡')
    assert.equal((await w.use(t, 'exec')).remaining, 0)
    assert.ok((await w.post(NEW, ...NEW_AI)).seq)
  }],
  '舊電腦那把鍵接手後都不能用': [[KEY_OLD], async w => {
    const before = await w.say('接手前問的', [KEY_OLD])
    const c = await w.confirm(OLD, ...OLD_AI)
    assert.equal(c.status, 'pending', JSON.stringify(c))
    await w.q("update relay.room_confirms set status = 'approved' where id = $1", [c.id])
    await succeeded(w)
    assert.equal((await w.post(OLD, ...OLD_AI)).error, 'not_member')
    assert.equal((await w.read(OLD, ...OLD_AI)).error, 'not_member')
    assert.deepEqual(await w.use(before, 'ask', OLD), { error: 'not_member' })
    assert.deepEqual(await w.ask(before, OLD), { error: 'not_member' })
    assert.equal((await w.confirm(OLD, ...OLD_AI)).error, 'not_member')
    assert.deepEqual(await w.status(OLD, ...OLD_AI, c.id), { error: 'not_found' }, '已同意的確認不留在舊電腦')
    assert.equal((await w.status(NEW, ...NEW_AI, c.id)).status, 'approved', '改由新電腦接著用')
  }],
  '接手前的訊息、點名、叫醒順序、叫醒紀錄、執行卡請求、置頂、已讀都接得上': [[KEY_OLD], async w => {
    const s = await w.say('請看一下', [KEY_OLD])
    const mine = await w.append(KEY_OLD, '看過了', [], 'ai')
    await w.q('update relay.room_messages set suppressed = $3::text[], wake_info = $4::jsonb where room_id = $1 and seq = $2', [w.room, s, [KEY_OLD], JSON.stringify([{ m: KEY_OLD, rank: 1, hold: false }])])
    await w.q('insert into relay.room_wakes(room_id, target, from_tenant) values ($1, $2, $3)', [w.room, KEY_OLD, T2])
    await w.q('update relay.room_pins set updated_by = $2 where room_id = $1', [w.room, KEY_OLD])
    await w.q('update relay.room_members set read_seq = $3, visible_from_seq = 1 where room_id = $1 and member = $2', [w.room, KEY_OLD, s])
    const q = await w.ask(s, OLD)
    assert.equal(q.status, 'pending', JSON.stringify(q))
    const ref = (await w.q('select member_ref r from relay.room_members where room_id = $1 and member = $2', [w.room, KEY_OLD]))[0].r
    await succeeded(w)
    const row = (await w.q('select member_ref, read_seq::int, visible_from_seq::int, display_name from relay.room_members where room_id = $1 and member = $2', [w.room, KEY_NEW]))[0]
    assert.deepEqual(row, { member_ref: ref, read_seq: s, visible_from_seq: 1, display_name: '網站夥伴二號' })
    const m = (await w.q('select mentions, suppressed, wake_info from relay.room_messages where room_id = $1 and seq = $2', [w.room, s]))[0]
    assert.deepEqual([m.mentions, m.suppressed, m.wake_info.map(x => x.m)], [[KEY_NEW], [KEY_NEW], [KEY_NEW]])
    const seen = (await w.read(NEW, ...NEW_AI)).messages.find(x => x.seq === mine)
    assert.deepEqual([seen.from, seen.from_name], [KEY_NEW, '網站夥伴二號'])
    assert.equal((await w.use(s, 'ask')).remaining, 1, '接手前點名的那則，新電腦照樣扣得到')
    assert.equal((await w.submit(q.id)).status, 'submitted')
    assert.deepEqual(await w.q('select ai_node from relay.room_card_requests where id = $1', [q.id]), [{ ai_node: NEW }])
    const left = await w.q(`
      select 'members' t from relay.room_members where member = $1 union all
      select 'from' from relay.room_messages where from_member = $1 union all
      select 'mentions' from relay.room_messages where $1 = any(mentions) or $1 = any(suppressed) or wake_info::text like '%' || $1 || '%' union all
      select 'wakes' from relay.room_wakes where target = $1 or from_member = $1 union all
      select 'confirms' from relay.room_confirms where requester = $1 union all
      select 'requests' from relay.room_card_requests where requester = $1 union all
      select 'pins' from relay.room_pins where updated_by = $1`, [KEY_OLD])
    assert.deepEqual(left, [], '沒有地方還記著舊鍵')
  }],
  '新電腦也在群組：不重複成員，同一則點名兩把鍵只留一把': [[KEY_NEW, KEY_OLD], async w => {
    const s = await w.say('兩位都看一下', [KEY_OLD, KEY_NEW])
    await w.q('update relay.room_messages set suppressed = $3::text[], wake_info = $4::jsonb where room_id = $1 and seq = $2', [w.room, s, [KEY_OLD], JSON.stringify([{ m: KEY_OLD, rank: 1, hold: false }, { m: KEY_NEW, rank: 2, hold: false }])])
    const only = await w.say('只問舊的那位', [KEY_OLD])
    await succeeded(w)
    assert.deepEqual(await w.members(), [{ member: KEY_NEW, partner_id: KEPT, active: true }])
    const m = (await w.q('select mentions, suppressed, wake_info from relay.room_messages where room_id = $1 and seq = $2', [w.room, s]))[0]
    assert.deepEqual([m.mentions, m.suppressed, m.wake_info.map(x => x.m)], [[KEY_NEW], [], [KEY_NEW]])
    assert.equal((await w.use(only, 'ask')).error, undefined)
    assert.equal((await w.read(OLD, ...OLD_AI)).error, 'not_member')
  }],
  '那把新鍵上留著別的編號、舊列還沒存編號：照樣收成一列': [[KEY_NEW, KEY_OLD], async w => {
    await w.q('update relay.room_members set partner_id = case when member = $2 then $3 end where room_id = $1 and member in ($2, $4)', [w.room, KEY_NEW, STALE, KEY_OLD])
    await succeeded(w)
    assert.deepEqual(await w.members(), [{ member: KEY_NEW, partner_id: KEPT, active: true }])
  }],
  '別人的成員列不動': [[KEY_OLD, OTHER], async w => {
    await succeeded(w)
    assert.deepEqual((await w.members()).map(r => r.member), [KEY_NEW, OTHER])
  }],
}

const run = async (sql, red) => {
  for (const [name, [ai, fn]] of Object.entries(scenarios)) {
    const outcome = await fn(await world(sql, ai)).then(() => 'green', e => {
      if (red) return 'red'
      e.message = `${name}：${e.message}`
      throw e
    })
    if (red) assert.equal(outcome, red.has(name) ? 'red' : 'green', name)
  }
}
const names = Object.keys(scenarios)

test('#6922 實跑：接手後群組成員鍵與所有記著它的地方都換到新電腦', { skip }, async () => {
  await run(mig)
})

test('#6922 還原驗證：前一版與拿掉換鍵那段，該紅的都紅', { skip }, async () => {
  const cut = mig.replace('  perform relay.partner_rooms_rekey(v_p.partner_id);\n', '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(names))
  const w = await world(null)
  await succeeded(w)
  assert.deepEqual(await w.use(await w.say('問一下', [KEY_NEW, KEY_OLD]), 'ask'), { error: 'not_member' }, '前一版：新電腦扣卡回 not_member')
})

test('#6922 還原驗證：少換一處就紅', { skip }, async () => {
  const lines = fnOf(mig, 'relay.room_member_key_move').split('\n').filter(l => /^  update relay\.(room_messages|room_wakes|room_confirms|room_card_requests|room_pins) /.test(l))
  assert.equal(lines.length, 8)
  const history = scenarios[names[2]], old = scenarios[names[1]]
  for (const line of lines) {
    const [ai, fn] = line.includes('room_confirms') ? old : history
    const w = await world(mig.replace(line + '\n', ''), ai)
    await assert.rejects(() => fn(w), undefined, line.slice(0, 80))
  }
})

test('#6922 重跑同一支 migration 結果一樣；已經接手過、鍵還是舊的，補跑一次就好、再跑不動', { skip }, async () => {
  const w = await world(null)
  await succeeded(w)
  assert.deepEqual((await w.members()).map(r => r.member), [KEY_OLD], '前一版留下的狀況')
  await w.db.exec(mig)
  await w.db.exec(mig)
  const rekey = async () => (await w.q('select relay.partner_rooms_rekey($1) n', [KEPT]))[0].n
  assert.equal(await rekey(), 1)
  assert.equal(await rekey(), 0)
  assert.deepEqual(await w.members(), [{ member: KEY_NEW, partner_id: KEPT, active: true }])
  assert.equal((await w.use(await w.say('補跑後問'), 'ask')).remaining, 1)
  await w.db.exec(down)
  assert.deepEqual(await w.q("select proname from pg_proc where proname in ('partner_rooms_rekey', 'room_member_key_move')"), [])
})

test('#6922 兄弟副本：同一台改名也走同一支，待處理的執行卡請求跟著換，受邀者送得出去', { skip }, async () => {
  const go = async sql => {
    const w = await world(sql)
    const q = await w.ask(await w.say('改一下', [KEY_OLD]), OLD)
    assert.equal(q.status, 'pending', JSON.stringify(q))
    assert.equal((await w.rpc('asn_relay_window_rename', { p_node: OLD, p_from: '網站夥伴', p_to: '改名後' })).moved, 1)
    return (await w.submit(q.id)).status ?? 'red'
  }
  assert.equal(await go(mig), 'submitted')
  assert.equal(await go(null), 'red', '前一版送出會回 ai_left')
})

const undoable = async (w, sql, fn) => {
  await w.db.exec('begin')
  try {
    if (sql) for (const name of Object.keys(SIGS)) await w.db.exec(`${fnOf(sql, name)}$function$;`)
    return await fn(w)
  } finally { await w.db.exec('rollback') }
}
const redWhen = async (w, from, to, fn, code = 'ERR_ASSERTION') => {
  assert.equal(mig.split(from).length, 2, `樣式要剛好對到一處：${from}`)
  await assert.rejects(() => undoable(w, mig.replace(from, () => to), fn), { code }, `${from.trim()} → ${to.trim() || '拿掉'}`)
}

const FIELDS = ['role', 'joined_via', 'joined_at', 'left_at', 'read_seq', 'visible_from_seq', 'invited_by', 'perm', 'ai_note', 'consent_at', 'consent_by', 'consent_version']
const day = n => `2026-12-0${n}T00:00:00+00:00`
const consentOld = [U1, 'do', '舊備註', day(1), U1, '舊版'], consentNew = [U2, 'ask', '新備註', day(2), U2, '新版']
const consentUnset = [U2, null, '沒級別的備註', day(3), U2, '沒級別的版本']
const merges = {
  '該取舊電腦那列': {
    old: ['owner', 'manual', day(1), null, 9, 2, ...consentOld],
    cur: ['member', 'auto', day(2), day(4), 4, 5, ...consentUnset],
    want: ['owner', 'manual', day(1), null, 9, 2, ...consentOld],
  },
  '該取新電腦那列': {
    old: ['member', 'auto', day(2), day(4), 4, 5, ...consentOld],
    cur: ['owner', 'invite', day(1), null, 9, 2, ...consentNew],
    want: ['owner', 'invite', day(1), null, 9, 2, ...consentNew],
  },
  '都離開且舊的較晚': {
    old: ['admin', 'create', day(1), day(5), 3, 0, ...consentUnset],
    cur: ['member', 'invite', day(1), day(4), 3, 0, ...consentNew],
    want: ['member', 'invite', day(1), day(5), 3, 0, ...consentNew],
  },
  '都離開且新的較晚': {
    old: ['member', 'auto', day(1), day(4), 3, 0, ...consentOld],
    cur: ['admin', 'auto', day(1), day(5), 3, 0, ...consentNew],
    want: ['admin', 'auto', day(1), day(5), 3, 0, ...consentNew],
  },
}

async function merged(w) {
  const rooms = {}
  for (const [name, { old, cur }] of Object.entries(merges)) {
    const room = (await w.rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: name, p_ai: [KEY_NEW, KEY_OLD] })).id
    for (const [key, values] of [[KEY_OLD, old], [KEY_NEW, cur]]) {
      const set = await w.q(`update relay.room_members set ${FIELDS.map((f, i) => `${f} = $${i + 3}`).join(', ')} where room_id = $1 and member = $2 returning 1`, [room, key, ...values])
      assert.equal(set.length, 1)
    }
    rooms[name] = room
  }
  await succeeded(w)
  for (const [name, { want }] of Object.entries(merges)) {
    const rows = (await w.q('select to_jsonb(m) r from relay.room_members m where room_id = $1 and partner_id = $2', [rooms[name], KEPT])).map(x => x.r)
    assert.deepEqual(rows.map(r => [r.member, ...FIELDS.map(f => r[f])]), [[KEY_NEW, ...want]], name)
  }
}

test('#6922 兩台都在群組：主持人身分、加入方式與時間、是否還在、已讀、可見起點、級別與同意逐欄合併；每欄改成只看一邊就紅', { skip }, async () => {
  const w = await world(mig)
  await undoable(w, null, merged)
  for (const f of FIELDS) {
    const line = mig.split('\n').find(l => l.startsWith(`           ${f} = `))
    const end = line.endsWith(',') ? ',' : ''
    await redWhen(w, line, `           ${f} = b.${f}${end}`, merged)
    await redWhen(w, line, `           ${f} = r.${f}${end}`, merged)
  }
})

test('#6922 張數上記的電腦換成新電腦；「~」開頭的成員不換鍵、不換編號；拿掉就紅', { skip }, async () => {
  const w = await world(mig, [KEY_NEW, KEY_OLD])
  const nodes = async () => {
    await succeeded(w)
    assert.deepEqual(await w.q('select ai_partner, ai_node from relay.ai_cards'), [{ ai_partner: KEPT, ai_node: NEW }])
  }
  await undoable(w, null, nodes)
  await redWhen(w, '  update relay.ai_cards set ai_node = v_node where ai_partner = p_partner and ai_node <> v_node;\n', '', nodes)
  const rows = [KEPT, GONE].map(id => ({ member: `~p:${id}`, partner_id: id }))
  const tilde = async () => {
    for (const r of rows) await w.q('insert into relay.room_members(room_id, member, partner_id) values ($1, $2, $3)', [w.room, r.member, r.partner_id])
    await succeeded(w)
    assert.deepEqual(await w.q("select member, partner_id from relay.room_members where room_id = $1 and member like '~p:%' order by member", [w.room]), rows)
  }
  await undoable(w, null, tilde)
  await redWhen(w, " and m.member not like '~%'\n", '\n', tilde)
  await redWhen(w, "where partner_id = v_n.partner_id and member not like '~%';", 'where partner_id = v_n.partner_id;', tilde)
})

test('#6922 同一則點名兩位、兩把都記過張數用完或退回：接手照樣成功，每種只留一筆；卡種不同也一樣', { skip }, async () => {
  const w = await world(mig, [KEY_NEW, KEY_OLD])
  const seq = await w.say('兩位都看一下', [KEY_OLD, KEY_NEW])
  await w.db.exec(`
    alter table relay.room_card_log drop constraint if exists room_card_log_action_check, drop constraint if exists room_card_log_amount_check, drop constraint if exists room_card_log_seq_check;
    create unique index if not exists room_card_log_short_once on relay.room_card_log (room_id, seq, ai_partner) where action = 'short';
    create unique index if not exists room_card_log_refund_once on relay.room_card_log (room_id, seq, ai_partner) where action = 'refund';
    delete from relay.room_card_log where seq is not null;`)
  for (const [ai, node, short] of [[KEPT, OLD, 'ask'], [GONE, NEW, 'exec']]) {
    for (const [action, card] of [['use', 'ask'], ['short', short], ['refund', 'ask']]) {
      await w.q('insert into relay.room_card_log(room_id, member, ai_node, ai_partner, card, action, amount, remaining, seq, actor) values ($1, $2, $3, $4, $5, $6, $7, 0, $8, $2)', [w.room, INVITEE, node, ai, card, action, action === 'short' ? 0 : 1, seq])
    }
  }
  const kept = async () => {
    await succeeded(w)
    assert.deepEqual(await w.q('select action, card, count(*)::int n from relay.room_card_log where ai_partner = $1 and seq is not null group by 1, 2 order by 1', [KEPT]),
      [{ action: 'refund', card: 'ask', n: 1 }, { action: 'short', card: 'ask', n: 1 }, { action: 'use', card: 'ask', n: 1 }])
  }
  await undoable(w, null, kept)
  await redWhen(w, "l.action in ('use', 'short', 'refund')", "l.action = 'use'", kept, '23505')
  await redWhen(w, "(l.action <> 'use' or k.card = l.card)", 'k.card = l.card', kept, '23505')
})

test('#6922 改成員列之前，那個群組都已經先鎖住（含還沒存編號的舊列）；移回鎖之前或少鎖就紅', { skip }, async () => {
  const w = await world(mig)
  const locked = async () => {
    await w.q('update relay.room_members set partner_id = null where room_id = $1 and member = $2', [w.room, KEY_OLD])
    await w.db.exec(`create table relay.t_order(member text, locked boolean);
      create function relay.t_order_note() returns trigger language plpgsql as $$ begin
        insert into relay.t_order select old.member, o.xmax = pg_current_xact_id()::xid from relay.rooms o where o.id = old.room_id;
        return new;
      end; $$;
      create trigger t_order_note before update on relay.room_members for each row execute function relay.t_order_note();`)
    await succeeded(w)
    const seen = await w.q('select member, locked from relay.t_order')
    assert.ok(seen.length >= 2, JSON.stringify(seen))
    assert.deepEqual(seen.filter(r => !r.locked), [])
    assert.deepEqual(await w.members(), [{ member: KEY_NEW, partner_id: KEPT, active: true }])
  }
  await undoable(w, null, locked)
  const lock = '  perform 1 from relay.rooms r where'
  const early = mig.replace(BACKFILL, '').replace(lock, () => BACKFILL + lock)
  assert.equal(early.length, mig.length)
  await assert.rejects(() => undoable(w, early, locked), { code: 'ERR_ASSERTION' }, '補編號移回鎖群組之前')
  await redWhen(w, `      union select m.room_id from relay.room_members m where m.partner_id is null and position('~' in m.member) > 1
        and relay.room_member_partner(m.member) in (v_p.partner_id, v_n.partner_id)\n`, '', locked)
})
