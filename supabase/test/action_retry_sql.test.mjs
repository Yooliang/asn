import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { changedTables, relayWorld, sha, snapshot } from './_relay_entry.mjs'
import { RETRY_KEY_OF, RETRY_SAFE_ACTIONS } from '../functions/_shared/action_retry.ts'

closeAtEnd()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001', T2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const PHN = 'phn7a1', PC = 'wrk9b2', NEW = 'new3c4', CLD = 'cld5d6', GUEST = 'gst6e7'
const PID = 'p_' + '1'.repeat(20)
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const phone = { as: 'key-phone', user: U1 }, pc = { as: 'key-pc' }, person = { user: U1 }, guest = { as: 'key-guest', user: U2 }
const browser = { user: U1, web: { device: 'browser-device-0001', session: id(900) } }
const get = (who, query = {}) => ({ ...who, method: 'GET', query })
const post = (who, body = {}) => ({ ...who, body })

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
    await db.exec(`
      insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
      insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美');
      insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, last_seen_at, created_via, avatar, avatar_updated_at, launcher, created_at) values
        ('${PHN}', '手機', '${sha('key-phone')}', 'bell-phone', 'member', '${T1}', '${U1}', 'active', '手機', 'android', now(), 'login-device', null, null, null, now() - interval '9 days'),
        ('${PC}', '工作機', '${sha('key-pc')}', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '工作機', 'windows', now(), 'login-device', 'data:image/webp;base64,AA==', now(), '{"profiles":[],"cwd_allow":[]}', now() - interval '9 days'),
        ('${NEW}', '新電腦', '${sha('key-new')}', 'bell-new', 'member', '${T1}', '${U1}', 'active', '新電腦', 'windows', now(), 'login-device', null, null, null, now()),
        ('${CLD}', '雲端', '${sha('key-cloud')}', 'bell-cloud', 'member', '${T1}', '${U1}', 'active', '雲端', null, now(), 'cloud-invite', null, null, null, now()),
        ('${GUEST}', '小美的手機', '${sha('key-guest')}', 'bell-guest', 'member', '${T2}', '${U2}', 'active', '手機', 'android', now(), 'login-device', null, null, null, now());
      update relay.nodes set kind = 'cloud' where id = '${CLD}';
      insert into relay.roster(node, name, engine, seen_at, partner_id) values ('${PC}', 'p01', 'claude', now(), '${PID}');
      insert into relay.partners(partner_id, tenant_id, node, current_name, avatar, avatar_updated_at) values ('${PID}', '${T1}', '${PC}', 'p01', 'data:image/webp;base64,AA==', now());
      insert into relay.messages(id, tenant_id, from_node, from_agent, to_node, to_agent, body, to_partner_id, person_user) values
        ('${id(1)}', '${T1}', '${PHN}', public.asn_person_alias('${U1}'), '${PC}', 'p01', '早安', '${PID}', '${U1}'), ('${id(2)}', '${T1}', '${PHN}', public.asn_person_alias('${U1}'), '${PC}', null, '給總機', null, '${U1}');
      insert into relay.partner_ops(id, tenant_id, requested_by, node, name, op) values ('${id(3)}', '${T1}', '${PHN}', '${PC}', 'p01', 'info');
      insert into relay.account_switches(id, tenant_id, requested_by, node, vendor, email, created_at) values ('${id(4)}', '${T1}', '${PHN}', '${PC}', 'claude', 'a@x.y', now() - interval '5 minutes');
      insert into relay.asn_user_accounts(user_id, vendor, account) values ('${U1}', 'claude', 'a@x.y');
      insert into relay.term_requests(id, tenant_id, node, kind, term_id, preview, body_hash, expires_at) values
        ('${id(5)}', '${T1}', '${PC}', 'send', 't1', 'ls', repeat('a', 64), now() + interval '5 minutes'), ('${id(6)}', '${T1}', '${PC}', 'send', 't2', 'ls', repeat('b', 64), now() - interval '1 minute');
      insert into relay.perm_requests(id, tenant_id, node, window_name, prompt_text, options, body_hash, expires_at) values
        ('${id(7)}', '${T1}', '${PC}', 'p01', '要不要', '["是","否"]', repeat('c', 64), now() + interval '5 minutes'), ('${id(8)}', '${T1}', '${PC}', 'p02', '過期', '["是","否"]', repeat('d', 64), now() - interval '1 minute');
      insert into relay.secret_requests(id, tenant_id, owner_user, requester_node, program, purpose, pub, status, cipher, expires_at) values
        ('${id(9)}', '${T1}', '${U1}', '${PC}', 'ssh', '登入', repeat('A', 43), 'pending', null, now() + interval '5 minutes'), ('${id(10)}', '${T1}', '${U1}', '${PC}', 'ssh', '舊的', repeat('B', 43), 'answered', repeat('x', 120), now() - interval '1 minute');
      insert into relay.fp_show_requests(id, tenant_id, node, requested_by, requester_node, status, expires_at) values ('${id(11)}', '${T1}', '${PC}', '${U1}', '${PHN}', 'pending', now() - interval '1 second');
      update relay.nodes set caps = '{"room_perm":1}', caps_at = now() where id = '${PC}';
      insert into relay.asn_presence(node, window_name, version, status) values ('${PC}', 'ASN', '0.4.0', 'online');
      insert into relay.reports(node, kind, payload, hash, size) select '${PC}', kind, '{}', repeat('a', 64), 2 from relay.report_kinds where enabled;
      insert into relay.device_keys(node, tenant_id, sign_pub, signed_by) values ('${PC}', '${T1}', repeat('A', 43), '${U1}');
      insert into relay.cloud_channels(parent_node, channel_key, channel_name) values ('${CLD}', 'c1', '頻道一');
      insert into relay.node_usage_hourly(node, hour, tasks_ok) values ('${PC}', date_trunc('hour', now()), 3);
      insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status, message_id) values
        ('${id(12)}', '${T1}', '${PHN}', 'file', 'text/plain', 'a.txt', 3, 'p/ready.bin', 'ready', '${id(1)}'), ('${id(13)}', '${T1}', '${PHN}', 'file', 'text/plain', 'b.txt', 3, 'p/pending.bin', 'pending', null);`)
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world() {
  const w = await relayWorld(track(new PGlite({ loadDataDir: await baseDump() })))
  w.files.set('p/pending.bin', new Uint8Array(3))
  const ok = async (action, req) => { const r = await w.call(action, req); assert.equal(r.status, 200, `${action} ${JSON.stringify(r.body)}`); return r.body }
  const room = (await ok('group_create', post(phone, { name: '專案', ai: [`${PC}~p01`] }))).id
  const code = 'c'.repeat(32)
  const inv = await w.rpc('asn_relay_group_invite_create', { p_user: U1, p_node: PHN, p_kind: 'room', p_room: room, p_src_node: null, p_src_agent: null, p_seed: null,
    p_code_hash: sha(code), p_invitee: null, p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: 5, p_exec_cards: 2 })
  assert.ok(!inv.error && !inv.data.error, JSON.stringify(inv))
  await ok('group_invite_accept', post(guest, { code }))
  const asked = (await ok('room_post', post(guest, { room, body: '@p01 請看一下' }))).seq
  return { ...w, ok, room, asked }
}

const READ = 'read', WRITE = 'write'
const EVIDENCE = {
  whoami: { kind: READ, req: () => get(pc), has: b => b.node === PC },
  list: { kind: READ, req: () => get(pc), has: b => b.members.length >= 4, second: (b, a) => assert.deepEqual(withoutSeen(b), withoutSeen(a)) },
  account_flags: { kind: READ, req: () => get(pc), has: b => b.other_account_auto === true },
  avatar: { kind: READ, req: () => get(pc, { node: PC }), has: b => !!b.avatar },
  partner_avatar: { kind: READ, req: () => get(pc, { partner: PID }), has: b => !!b.avatar },
  tts_voices: { kind: READ, req: () => get(pc), has: b => b.voices.length > 0 },
  inbox: { kind: WRITE, req: () => get(pc), has: b => b.messages.length === 2, writes: ['relay.messages'] },
  inbox_peek: { kind: READ, req: () => get(pc, { agent: 'p01' }), has: b => JSON.stringify(b).includes('早安') },
  ack: { kind: WRITE, req: () => post(pc, { ids: [id(1)] }), has: b => b.acked === 1, writes: ['relay.messages'], second: b => assert.deepEqual(b, { acked: 0 }) },
  sent_status: { kind: READ, req: () => post(phone, { ids: [id(1)] }), has: b => b.status.length === 1 },
  chat_history: { kind: READ, req: () => post(phone, { node: PC, agent: 'p01', partner_id: PID }), has: b => b.messages.length === 1 },
  read_sync: { kind: WRITE, req: () => post(phone, { marks: [{ key: PID, at: 1766000000000 }] }), has: b => b.marks[PID] === 1766000000000, writes: ['relay.read_marks'] },
  room_list: { kind: READ, req: () => post(phone), has: b => b.rooms.length === 1 },
  room_read: { kind: WRITE, req: w => post(pc, { room: w.room, as_agent: 'p01', since: 0, mark: true }), has: b => b.messages.at(-1).for_me === true, writes: ['relay.room_members', 'relay.room_messages'], second: (b, a) => assert.deepEqual(withoutReceipts(b), withoutReceipts(a)) },
  room_pin_get: { kind: READ, req: w => post(pc, { room: w.room, as_agent: 'p01' }), has: b => 'version' in b },
  room_card_use: { kind: WRITE, req: w => post(pc, { room: w.room, partner_id: PID, seq: w.asked, kind: 'ask' }), has: b => b.remaining === 4, writes: ['relay.ai_cards', 'relay.room_card_log'], second: (b, a) => assert.deepEqual(b, { ...a, repeat: true }) },
  group_confirm_list: { kind: READ, before: w => w.ok('room_confirm_request', post(pc, { room: w.room, as_agent: 'p01', kind: 'deploy', summary: '要發版' })), req: w => post(phone, { room: w.room }), has: b => JSON.stringify(b).includes('要發版') },
  group_note_list: { kind: READ, req: w => post(phone, { room: w.room }), has: b => b.notes.length > 0 },
  group_card_empty_list: { kind: READ, before: w => w.db.exec('update relay.ai_cards set ask_cards = 0'), req: () => post(phone), has: b => JSON.stringify(b).includes('小美') },
  group_card_find: { kind: READ, req: () => post(phone, { q: '小美' }), has: b => b.people.length === 1 },
  partner_list: { kind: READ, req: () => post(phone), has: b => b.partners.length === 1 },
  partner_ops: { kind: READ, req: () => post(phone, { ids: [id(3)] }), has: b => b.ops.length === 1 },
  launchers: { kind: READ, req: () => post(phone), has: b => JSON.stringify(b).includes(PC) },
  report_get: { kind: READ, req: () => post(pc, { kind: 'echo', nodes: [PC] }), has: b => b.reports.length === 1 },
  usage_list: { kind: READ, req: () => post(pc), has: b => JSON.stringify(b).includes('tasks_ok') },
  acct_roster: { kind: READ, req: () => post(phone), has: b => JSON.stringify(b).includes('a@x.y') },
  acct_switch_status: { kind: WRITE, req: () => post(phone, { ids: [id(4)] }), has: b => b.switches[0].status === 'failed', writes: ['relay.account_switches'] },
  term_req_list: { kind: WRITE, req: () => post(phone), has: b => b.requests.length === 1, writes: ['relay.term_requests'] },
  perm_req_list: { kind: WRITE, req: () => post(phone), has: b => b.requests.length === 1, writes: ['relay.perm_requests'] },
  fp_show_status: { kind: WRITE, req: () => post(phone, { id: id(11) }), has: b => b.status === 'expired', writes: ['relay.fp_show_requests'] },
  secret_pending: { kind: WRITE, req: () => post(phone), has: b => b.requests.length === 1, writes: ['relay.secret_requests'], second: (b, a) => assert.deepEqual(withoutClock(b), withoutClock(a)) },
  device_replace_candidates: { kind: READ, req: () => post(phone), has: b => !b.error },
  device_web_sessions: { kind: READ, before: w => w.ok('web_sessions_list', post(browser)), req: () => post(phone), has: b => b.sessions.length === 1 },
  web_sessions_list: { kind: READ, before: w => w.ok('web_sessions_list', post(browser)), req: () => post(browser), has: b => b.sessions.length === 1 },
  cloud_node_list: { kind: READ, req: () => post(person), has: b => b.nodes.length === 1 },
  cloud_channel_list: { kind: READ, req: () => post(person, { node: CLD }), has: b => b.channels.length === 1 },
  node_setup_status: { kind: READ, req: () => post(person), has: b => b.nodes.length > 0 },
  node_update_status: { kind: READ, req: () => post(person), has: b => b.nodes.length > 0 },
  node_device_key: { kind: READ, req: () => post(person, { node: PC }), has: b => b.sign_pub.length === 43 },
  attach_url: { kind: READ, req: () => get(phone, { id: id(12) }), has: b => b.url.endsWith('p/ready.bin') },
  attach_commit: { kind: WRITE, req: () => post(phone, { id: id(13) }), has: b => b.ok === true, writes: ['relay.attachments'] },
  send: { kind: WRITE, req: () => post(phone, { to_node: PC, to_agent: 'p01', body: '只寄一封', client_id: id(20) }), has: b => !!b.id, writes: ['relay.messages'], second: (b, a) => assert.equal(b.id, a.id) },
  partner_claim: { kind: WRITE, req: () => post(pc, { claim_key: 'ab'.repeat(16) }), has: b => b.existing === false, writes: ['relay.partners', 'relay.partner_claims'], second: (b, a) => assert.deepEqual(b, { ...a, existing: true }) },
}
const withoutSeen = b => b.members.map(({ last_seen_at, ...m }) => m)
const withoutReceipts = ({ wakes, reads, messages, ...b }) => ({ ...b, messages: messages.map(({ wake_info, read_count, ...m }) => m) })
const withoutClock = b => ({ requests: b.requests.map(({ seconds_left, ...r }) => r) })
const listed = [...RETRY_SAFE_ACTIONS, ...Object.keys(RETRY_KEY_OF)]

test('#6205 可重送與帶鍵才可重送的每個動作都有實跑證據；證據也沒有多出清單外的動作', () => {
  assert.deepEqual(listed.filter(a => !EVIDENCE[a]), [], '沒有證據的動作只能列不重送')
  assert.deepEqual(Object.keys(EVIDENCE).filter(a => !listed.includes(a)), [], '有證據卻沒列進清單')
})

for (const [action, e] of Object.entries(EVIDENCE)) {
  test(`#6205 連送兩次等於送一次：${action}`, { skip }, async () => {
    const w = await world()
    await e.before?.(w)
    const req = e.req(w)
    const start = await snapshot(w.db)
    const first = await w.call(action, req)
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.ok(e.has(first.body), `第一次要真的有結果：${JSON.stringify(first.body)}`)
    const once = await snapshot(w.db)
    for (const t of e.writes ?? []) assert.ok(changedTables(start, once).includes(t), `第一次要真的寫到 ${t}，實際寫了 ${changedTables(start, once)}`)
    if (e.kind === READ) assert.deepEqual(changedTables(start, once), [], '讀取不改資料')
    const again = await w.call(action, req)
    assert.equal(again.status, 200, JSON.stringify(again.body))
    assert.deepEqual(changedTables(once, await snapshot(w.db)), [], '第二次不改任何資料')
    assert.deepEqual(again.sent, [], '第二次不敲門鈴、不推播、不連外')
    if (e.second) e.second(again.body, first.body)
    else assert.deepEqual(again.body, first.body, '第二次的回應與第一次相同')
  })
}

const twice = async (w, action, req) => [await w.call(action, req), await w.call(action, req)]

test('#6205 對照：帶鍵的動作沒帶鍵，連送兩次就不同，所以不能重送', { skip }, async () => {
  const w = await world()
  const count = async () => Number((await w.db.query("select count(*) n from relay.messages where body = '寄兩封'")).rows[0].n)
  const [a, b] = await twice(w, 'send', post(phone, { to_node: PC, to_agent: 'p01', body: '寄兩封' }))
  assert.notEqual(a.body.id, b.body.id)
  assert.equal(await count(), 2)
  const [read, again] = await twice(w, 'room_read', post(pc, { room: w.room, as_agent: 'p01' }))
  assert.equal(read.body.messages.length, 2)
  assert.equal(again.body.messages.length, 0, '沒帶 since 會推進已讀，第一次的回應丟了就讀不回來')
})

test('#6205 對照：覆蓋式寫入單獨連送兩次相同，中間夾一次新的寫入就會被舊的蓋回去，所以不重送', { skip }, async () => {
  const w = await world()
  const name = async () => (await w.db.query('select name from relay.nodes where id = $1', [PC])).rows[0].name
  await w.ok('set_name', post(pc, { name: '舊名' }))
  await w.ok('set_name', post(pc, { name: '新名' }))
  assert.equal(await name(), '新名')
  await w.ok('set_name', post(pc, { name: '舊名' }))
  assert.equal(await name(), '舊名', '重送舊的那一次把新的蓋掉')
})

test('#6205 對照：領取類第二次拿不到東西、回報類第二次回找不到、計次類多算一次，所以不重送', { skip }, async () => {
  const w = await world()
  await w.db.query("update relay.term_requests set status = 'approved', choice_n = null where id = $1", [id(5)])
  const [took, empty] = await twice(w, 'term_req_take', post(pc))
  assert.equal(took.body.requests.length, 1)
  assert.equal(empty.body.requests.length, 0, '第一次的回應丟了，這筆就領不回來')
  await w.ok('partner_op_pending', post(pc))
  const [done, lost] = await twice(w, 'partner_op_result', post(pc, { id: id(3), status: 'ok' }))
  assert.deepEqual([done.status, lost.status], [200, 404], '回報結果第二次回找不到，用戶端會以為第一次沒成功')
  const before = await snapshot(w.db)
  await w.ok('acct_list', post(phone, { node: PC }))
  const once = await snapshot(w.db)
  await w.ok('acct_list', post(phone, { node: PC }))
  assert.deepEqual(changedTables(before, once), ['relay.auth_observe'])
  assert.deepEqual(changedTables(once, await snapshot(w.db)), ['relay.auth_observe'], '名字像讀取，其實每次都記一筆次數')
})
