import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { changedTables, snapshot } from './_relay_entry.mjs'
import { browser, CLD, get, guest, id, PC, pc, person, phone, PID, post, skip, world } from './_retry_world.mjs'
import { canResend, RETRY_KEY_OF, RETRY_SAFE_ACTIONS } from '../functions/_shared/action_retry.ts'

closeAtEnd()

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
  room_post: { kind: WRITE, req: w => post(guest, { room: w.room, body: '@p01 只說一次', client_id: id(21) }), has: b => b.mentions.length === 1, writes: ['relay.room_messages', 'relay.room_wakes'] },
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

const BY_WINDOW = [
  ['inbox', { ...EVIDENCE.inbox, req: () => get(pc, { agent: 'p01' }), has: b => b.messages.length === 1, form: '（指定視窗）' }],
  ['ack', { ...EVIDENCE.ack, req: () => ({ ...post(pc, { ids: [id(1)] }), query: { agent: 'p01' } }), form: '（指定視窗）' }],
]

for (const [action, e] of [...Object.entries(EVIDENCE), ...BY_WINDOW]) {
  test(`#6205 連送兩次等於送一次：${action}${e.form ?? ''}`, { skip }, async () => {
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
  const unread = { room: w.room, as_agent: 'p01' }
  const [read, again] = await twice(w, 'room_read', post(pc, unread))
  assert.equal(read.body.messages.length, 2)
  assert.equal(again.body.messages.length, 0, '沒帶 since 會推進已讀，第一次的回應丟了就讀不回來')
  for (const since of ['abc', ' 0', -1, 1.5]) {
    await w.ok('room_post', post(phone, { room: w.room, body: `再說一句 ${since}` }))
    const [some, none] = await twice(w, 'room_read', post(pc, { ...unread, since }))
    assert.deepEqual([some.body.messages.length > 0, none.body.messages.length], [true, 0], `since=${since} 後台當作沒帶`)
    assert.equal(canResend('room_read', { ...unread, since }), false, `since=${since} 不能重送`)
  }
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
