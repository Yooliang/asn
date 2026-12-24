import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { SNAPSHOT_SQL, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { dmFixture, rpcOf, one, all, U1, U2, T1, PHN, PC, W1, W2, P1, P2 } from './_dm_fixture.mjs'

closeAtEnd()
const HOOKS = '20261224020500_pair_hooks.sql'
const FIRST = '20261224020000_dm_identity.sql'
const SUCCEED = '20261224476000_pair_succeed.sql'
const STACK_END = '20261224030000'
const downOf = f => readMigration(`../rollback/${f.replace('.sql', '_down.sql')}`)
const mig = readMigration(HOOKS), down = downOf(HOOKS)
const succeed = readMigration(SUCCEED), succeedDown = downOf(SUCCEED)
const { open, skip } = await dmFixture()

const EDITS = {
  'public.asn_relay_sent_status': [
    [' || relay.pair_sent_status(p_node, p_ids)', ''],
    ['\n    and not (relay.dm_rooms_on_node(p_node) and exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = m.id))', '']],
  'public.asn_relay_attach_access': [['  if not v_ok and a.message_id is null and a.room_id is not null and a.tenant_id is not distinct from v_t then\n    v_ok := relay.pair_attach_ok(p_node, a.room_id);\n  end if;\n', '']],
  'public.asn_relay_line_push_claim': [[" and rr.kind = 'group';", ';']],
  'public.asn_relay_asn_presence_set': [[' || relay.dm_state(p_node);', ';']],
  'public.asn_relay_group_list': [["\n    || case when p_owner then '{}'::jsonb else relay.pair_list_part(p_node, v_u) end;", ';']],
  'public.asn_relay_set_node_caps': [[", 'dm_sync')", ')']],
}
const bare = sql => sql.split('\n').filter(l => !/^\s*--/.test(l)).join('\n')
const fnOf = (sql, name) => {
  const text = sql.replaceAll('as $$\n', 'as $function$\n').replaceAll('\n$$;', '\n$function$;')
  const i = text.toLowerCase().indexOf(`create or replace function ${name}(`)
  return i < 0 ? null : text.slice(i, text.indexOf('$function$;', i) + '$function$;'.length)
}
const before = migrationFiles().filter(f => f < HOOKS)
function lastBody(name) {
  for (const f of [...before].reverse()) {
    const own = fnOf(readMigration(f), name) ?? (f < '20261023040000' ? fnOf(readMigration(f), name.replace('asn_relay_', 'irori_relay_')) : null)
    if (own) return bare(own).replace('irori_relay_', 'asn_relay_')
  }
}

test('#3069 靜態：六支既有函式以最後一版為底，只多兩人對話的分支；回復檔換回上一版', () => {
  assert.equal([...mig.matchAll(/create or replace function/gi)].length, Object.keys(EDITS).length)
  for (const [name, cuts] of Object.entries(EDITS)) {
    let now = fnOf(mig, name)
    for (const [a, b] of cuts) { assert.equal(now.split(a).length, 2, `${name}：${a}`); now = now.replace(a, () => b) }
    assert.equal(now, lastBody(name), name)
    assert.equal(fnOf(down, name), lastBody(name), `${name} 回復檔`)
  }
  for (const sql of [mig, down, succeed, succeedDown]) {
    assert.deepEqual(destructiveParts(sql), [])
    assert.match(sql, /^begin;\n\nset local lock_timeout = '5s';$/m)
  }
})

const FIXED = 'dddddddd-0000-0000-0000-00000000000'
async function world(db) {
  const rpc = rpcOf(db)
  await db.exec(`
    create or replace function relay.group_new_id() returns text language sql as $$ select 'g000000000001' $$;
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('p_0000000000000000000a', '${T1}', '${W2}', '新窗');
    insert into relay.roster(node, name, seen_at) values ('${W2}', '新窗', now());
    insert into relay.messages(id, from_node, from_agent, to_node, to_agent, body, tenant_id, created_at) values
      ('${FIXED}1', '${W1}', 'p01', '${W2}', '新窗', '一', '${T1}', '2026-12-01'), ('${FIXED}2', '${W2}', '新窗', '${W1}', 'p01', '二', '${T1}', '2026-12-02');
    update relay.messages set reply_to = '${FIXED}1' where id = '${FIXED}2';
    insert into relay.line_identities(line_user_id, user_id, auth_email) values ('U00000000000000000000000000000001', '${U1}', 'a@x.y');`)
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  const out = [g]
  const add = async (fn, args) => { out.push([fn, await rpc(fn, args)]) }
  const ai = { p_node: W1, p_agent: 'p01', p_room: g.id }
  await add('asn_relay_room_post', { ...ai, p_body: '第一則', p_mentions: [] })
  await add('asn_relay_room_post_reply', { ...ai, p_body: '第二則', p_mentions: [], p_reply_to_seq: 1 })
  await add('asn_relay_room_post', { p_node: PHN, p_agent: null, p_room: g.id, p_body: '本人', p_mentions: [], p_signed_user: U1 })
  for (const u of [U1, null]) for (const n of [PHN, W1]) await add('asn_relay_group_list', { p_node: n, p_owner: false, p_signed_user: u })
  await add('asn_relay_room_read', { ...ai, p_since: 0, p_limit: 50 })
  await add('asn_relay_group_read', { ...ai, p_agent: null, p_node: PHN, p_since: 0, p_limit: 50, p_owner: false, p_tail: false, p_mark: true, p_signed_user: U1 })
  await add('asn_relay_line_push_claim', { p_room: g.id, p_seq: 1, p_day_max: 5 })
  await add('asn_relay_send', { p_from_node: PHN, p_from_agent: null, p_to_node: W1, p_to_agent: 'p01', p_body: '信', p_reply_to: null, p_expects_reply: true, p_signed_user: U1, p_as_person: true })
  await add('asn_relay_send', { p_from_node: W1, p_from_agent: 'p01', p_to_node: PC, p_to_agent: await one(db, `select public.asn_person_alias('${U1}')`), p_body: '回本人', p_reply_to: null })
  await db.query(`insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status, room_id, room_seq, message_id) values
    ('${FIXED}3', '${T1}', '${W1}', 'file', 'text/plain', 'a.txt', 1, 'p/a', 'ready', $1, 1, null), ('${FIXED}4', '${T1}', '${W1}', 'file', 'text/plain', 'b.txt', 1, 'p/b', 'ready', null, null, '${FIXED}1')`, [g.id])
  for (const n of [PHN, PC, W1, W2]) for (const i of [3, 4]) await add('asn_relay_attach_access', { p_node: n, p_id: `${FIXED}${i}` })
  await add('asn_relay_inbox', { p_node: W1 })
  await add('asn_relay_ack', { p_node: W1, p_ids: [`${FIXED}2`] })
  await add('asn_relay_sent_status', { p_node: W2, p_ids: [`${FIXED}1`, `${FIXED}2`] })
  await add('asn_relay_sent_status', { p_node: W1, p_ids: [`${FIXED}1`, `${FIXED}2`] })
  await add('asn_relay_sent_status', { p_node: W1, p_ids: null })
  await add('asn_relay_asn_presence_set', { p_node: PC, p_window: '桌機的畫面', p_version: '0.4.1', p_status: 'online', p_psm: null })
  await add('asn_relay_asn_presence_set', { p_node: PC, p_window: '桌機的畫面', p_version: '0.4.1', p_status: 'offline', p_psm: null })
  await add('asn_relay_set_node_caps', { p_node: PC, p_caps: { room_perm: 1 } })
  await add('asn_relay_set_node_caps', { p_node: PC, p_caps: { 不認得: 1 } })
  await db.exec(`update relay.roster set seen_at = now() - interval '1 day' where name = 'p01'`)
  await add('asn_relay_partner_succeed', { p_user: U1, p_caller: PHN, p_predecessor: P1, p_node: W2, p_name: '新窗' })
  await add('asn_relay_leave', { p_node: W2 })
  out.push(await all(db, 'select from_partner_id, to_partner_id, body from relay.messages order by created_at, body'))
  out.push(await all(db, 'select room_id, seq, from_member, trust, body, from_kind, reply_to_seq from relay.room_messages order by seq'))
  out.push(await all(db, 'select partner_id, node, current_name from relay.partners order by 1'))
  return JSON.stringify(out, null, 1)
    .replace(/"(at|created_at|joined_at|last_at|delivered_at|acked_at|replied_at|seen_at|last_seen_at)": "[^"]+"/g, '"$1": "時間"')
    .replace(/"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}"/g, '"編號"')
}

test('#3069 開關關著：寄讀群組、一對一、附件、送達狀態、在線回報、接班、撤銷的結果和套用前逐字相同', { skip }, async () => {
  const old = await open({ upto: FIRST }), now = await open({ upto: STACK_END })
  await now.db.exec(succeed)
  const a = await world(old.db), b = await world(now.db)
  assert.ok(a.length > 3000)
  assert.equal(b, a)
  assert.doesNotMatch(b, /dm_rooms|"pairs"/)
})

test('#3069 還原驗證：在線回報與群組列表不看開關 → 上面那項要紅', { skip }, async () => {
  const always = readMigration('20261224020400_pair_api.sql').match(/create or replace function relay\.dm_rooms_on_node[\s\S]*?\$function\$;/)[0].replace(/select coalesce[\s\S]*false\)/, 'select true')
  const { db } = await open()
  await db.exec(always)
  assert.match(await world(db), /"dm_rooms": true/)
})

test('#3069 開關打開：送達狀態新舊兩邊都查得到、同一則不重複；群組的已讀推播不管兩人對話', { skip }, async () => {
  const { db, rpc } = await open({ upto: '20261224020600' })
  await rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })
  await db.exec(`insert into relay.line_identities(line_user_id, user_id, auth_email) values ('U00000000000000000000000000000001', '${U1}', 'a@x.y')`)
  const old = await rpc('asn_relay_send', { p_from_node: W1, p_from_agent: 'p01', p_to_node: W2, p_to_agent: 'p02', p_body: '舊路徑', p_reply_to: null })
  const { room } = await rpc('asn_relay_pair_open', { p_node: W1, p_label: 'p01', p_signed_user: null, p_peer_person: true, p_peer_partner: null, p_peer_node: null, p_peer_label: null })
  const s = await rpc('asn_relay_pair_post', { p_node: W1, p_label: 'p01', p_signed_user: null, p_room: room, p_body: '新路徑' })
  const ids = async () => (await rpc('asn_relay_sent_status', { p_node: W1, p_ids: [old.id, s.id] })).map(x => x.id).sort()
  assert.deepEqual(await ids(), [old.id, s.id].sort())
  await db.query('insert into relay.dm_legacy_ids(legacy_id, room_id, seq) values ($1, $2, 1)', [old.id, room])
  assert.deepEqual(await ids(), [old.id, s.id].sort(), '搬過來的舊信只算一次')
  assert.deepEqual(await rpc('asn_relay_sent_status', { p_node: W2, p_ids: [s.id] }), [], '別台寄的查不到')
  assert.deepEqual(await rpc('asn_relay_line_push_claim', { p_room: room, p_seq: 1, p_day_max: 5 }), { targets: [] })
  assert.equal(await one(db, 'select count(*)::int from relay.line_push_state'), 0)
})

test('#3069 開關打開、全部 migration 套完：群組的已讀推播仍不管兩人對話', { skip }, async () => {
  const { db, rpc } = await open()
  await rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })
  await db.exec(`insert into relay.line_identities(line_user_id, user_id, auth_email) values ('U00000000000000000000000000000001', '${U1}', 'a@x.y')`)
  const { room } = await rpc('asn_relay_pair_open', { p_node: W1, p_label: 'p01', p_signed_user: null, p_peer_person: true, p_peer_partner: null, p_peer_node: null, p_peer_label: null })
  const s = await rpc('asn_relay_pair_post', { p_node: W1, p_label: 'p01', p_signed_user: null, p_room: room, p_body: '新路徑' })
  assert.deepEqual(await rpc('asn_relay_line_push_claim', { p_room: room, p_seq: s.seq, p_day_max: 5 }), { targets: [] })
  assert.equal(await one(db, 'select count(*)::int from relay.line_push_state'), 0)
})

test('#3069 回復檔：退回後每一支的內容和套用前相同，而且還能再套一次', { skip }, async () => {
  const snapshot = fs.readFileSync(SNAPSHOT_SQL, 'utf8')
  const { db } = await open({ upto: HOOKS })
  const funcs = async () => Object.fromEntries((await all(db, `select p.oid::regprocedure::text f, p.prosrc s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'relay')`)).map(r => [r.f, bare(r.s)]))
  const snap = await one(db, snapshot), old = await funcs()
  await db.exec(runnable(mig))
  const changed = Object.entries(await funcs()).filter(([k, v]) => old[k] !== v).map(([k]) => k.replace(/\(.*/, ''))
  assert.deepEqual(changed.sort(), Object.keys(EDITS).map(n => n.replace('public.', '')).sort())
  await db.exec(down)
  assert.deepEqual(await funcs(), old)
  const back = await one(db, snapshot)
  for (const part of ['columns', 'indexes', 'constraints']) assert.deepEqual(back[part], snap[part], part)
  await db.exec(runnable(mig))
  assert.equal(await one(db, `select count(*)::int from relay.partners where partner_id = '${P2}'`), 1)
  assert.ok(U2)
})

const SUCCEED_SIG = 'public.asn_relay_partner_succeed(uuid, text, text, text, text)'
const succeedBody = db => one(db, `select prosrc from pg_proc where oid = '${SUCCEED_SIG}'::regprocedure`)
const REIDENT = "  perform relay.pair_reident('p:' || v_n.partner_id, 'p:' || v_p.partner_id);\n"
const REIDENT_IF_THERE = `  if to_regprocedure('relay.pair_reident(text, text)') is not null then\n  ${REIDENT}  end if;\n`
const DROP_TEMP = '  delete from relay.partners where partner_id = v_n.partner_id;\n'

test('#3069 接班：在現有那一版上只多「兩人對話換身分」一步，重跑或別張已經帶了這一步都不再加；回復檔只拿掉自己加的', { skip }, async () => {
  const { db } = await open()
  const now = await succeedBody(db)
  assert.ok(now.includes('relay.pair_reident('), '全部套完後接班一定會換兩人對話的身分')
  const prev = now.replace(REIDENT_IF_THERE, '').replace(REIDENT, '')
  assert.doesNotMatch(prev, /pair_reident/)
  const put = async body => {
    const def = await one(db, `select pg_get_functiondef('${SUCCEED_SIG}'::regprocedure)`)
    await db.exec(def.replace(await succeedBody(db), () => body))
  }
  const run = async sql => { await db.exec(sql); return succeedBody(db) }
  await put(prev)
  assert.equal(await succeedBody(db), prev)
  const patched = await run(succeed)
  assert.equal(patched.replace(REIDENT, ''), prev)
  assert.ok(patched.indexOf(REIDENT) > 0 && patched.indexOf(REIDENT) < patched.indexOf(DROP_TEMP), '要在刪掉臨時編號之前')
  assert.equal(await run(succeed), patched)
  assert.equal(await run(succeedDown), prev)
  const other = prev.replace(DROP_TEMP, () => REIDENT_IF_THERE + DROP_TEMP)
  await put(other)
  assert.equal(await run(succeed), other)
  assert.equal(await run(succeedDown), other)
  await put(prev.replaceAll('\n', '\r\n'))
  assert.equal(await run(succeed), patched, '資料庫裡那一版的換行是 CRLF 也接得上')
  await put(patched.replaceAll('\n', '\r\n'))
  assert.equal(await run(succeedDown), prev)
  await put(prev.replace('and replaced_id is not null', 'and true'))
  await assert.rejects(db.exec(succeed), /內容和預期不同/)
})

test('#3069 接班：群組成員與兩人對話同一次一起換到留下的編號', { skip }, async () => {
  const { db, rpc } = await open()
  const TMP = 'p_0000000000000000000a'
  await db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${TMP}', '${T1}', '${W2}', '新窗');
    insert into relay.roster(node, name, seen_at) values ('${W2}', '新窗', now());`)
  await rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W2}~新窗`] })
  const { room } = await rpc('asn_relay_pair_open', { p_node: W2, p_label: '新窗', p_signed_user: null, p_peer_person: true, p_peer_partner: null, p_peer_node: null, p_peer_label: null })
  await db.exec(`update relay.roster set seen_at = now() - interval '1 day' where name = 'p01'`)
  assert.deepEqual(await rpc('asn_relay_partner_succeed', { p_user: U1, p_caller: PHN, p_predecessor: P1, p_node: W2, p_name: '新窗' }), { ok: true, partner_id: P1 })
  const partnersOf = id => all(db, `select partner_id from relay.room_members where room_id = $1 and partner_id is not null`, [id])
  assert.deepEqual(await partnersOf(g.id), [{ partner_id: P1 }])
  assert.deepEqual(await partnersOf(room), [{ partner_id: P1 }])
  assert.equal(await one(db, `select pair_a from relay.rooms where id = $1`, [room]), `p:${P1}`)
})
