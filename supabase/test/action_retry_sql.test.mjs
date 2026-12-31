import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { changedTables, snapshot } from './_relay_entry.mjs'
import { ACCOUNT_WRITES, EVIDENCE, READ } from './_retry_cases.mjs'
import { get, id, PC, pc, person, phone, post, skip, world } from './_retry_world.mjs'
import { canResend, RETRY_KEY_OF, RETRY_SAFE_ACTIONS, RETRY_UNLESS } from '../functions/_shared/action_retry.ts'

closeAtEnd()

const listed = [...RETRY_SAFE_ACTIONS, ...Object.keys(RETRY_KEY_OF)]

test('#6205 可重送與帶鍵才可重送的每個動作都有實跑證據；證據也沒有多出清單外的動作', () => {
  assert.deepEqual(listed.filter(a => !EVIDENCE[a]), [], '沒有證據的動作只能列不重送')
  assert.deepEqual(Object.keys(EVIDENCE).filter(a => !listed.includes(a)), [], '有證據卻沒列進清單')
})

const secondLater = body => JSON.parse(JSON.stringify(body), (k, v) => (k === 'seconds_left' ? v - 1 : v))

const BY_WINDOW = [
  ['inbox', { ...EVIDENCE.inbox, req: () => get(pc, { agent: 'p01' }), has: b => b.messages.length === 1, form: '（指定視窗）' }],
  ['ack', { ...EVIDENCE.ack, req: () => ({ ...post(pc, { ids: [id(1)] }), query: { agent: 'p01' } }), form: '（指定視窗）' }],
  ['send', { ...EVIDENCE.send, pairs: true, writes: ['relay.room_messages'], form: '（兩人聊天室）' }],
  ['inbox', { ...EVIDENCE.inbox, pairs: true, form: '（兩人聊天室）' }],
  ['ack', { ...EVIDENCE.ack, pairs: true, form: '（兩人聊天室）' }],
]

for (const [action, e] of [...Object.entries(EVIDENCE), ...BY_WINDOW]) {
  test(`#6205 連送兩次等於送一次：${action}${e.form ?? ''}`, { skip }, async () => {
    const w = await world({ pairs: e.pairs })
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
    const later = secondLater(again.body)
    if (e.second) e.second(later, first.body)
    else assert.deepEqual(later, first.body, '第二次的回應與第一次相同；差在剩餘秒數的，比對要用 second 拿掉')
  })
}

test('#6205 測試用的資料庫底稿放了十分鐘才用到，還沒處理的請求照樣沒過期', { skip }, async t => {
  await world()
  const real = Date.now
  t.mock.method(Date, 'now', () => real() + 600_000)
  const w = await world()
  for (const action of ['term_req_list', 'perm_req_list', 'secret_pending']) assert.equal((await w.ok(action, post(phone))).requests.length, 1, action)
  assert.equal((await w.ok('partner_op_pending', post(pc))).ops.length, 1)
})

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

test('#8857 帳號層讀寫共用一個動作名：清單上的欄位帶了都真的會寫，所以帶了就不重送（通知設定的兩欄要一起帶）', { skip }, async () => {
  const account = Object.entries(RETRY_UNLESS).filter(([action]) => action !== 'resume')
  assert.deepEqual(account.map(([action, keys]) => [action, [...keys].sort()]), Object.entries(ACCOUNT_WRITES).map(([action, by]) => [action, Object.keys(by).sort()]))
  const w = await world()
  for (const [action, by] of Object.entries(ACCOUNT_WRITES)) {
    for (const [key, body] of Object.entries(by)) {
      const before = await snapshot(w.db)
      await w.ok(action, post(person, body))
      assert.notDeepEqual(changedTables(before, await snapshot(w.db)), [], `${action} 帶 ${key} 要真的寫到東西`)
      assert.equal(canResend(action, body), false, `${action} 帶 ${key}`)
    }
  }
})

test('#8857 對照：帳號設定的寫入晚到一次會把後來改的蓋回去，讀取晚到只回現在的值', { skip }, async () => {
  const w = await world()
  const limit = async () => (await w.ok('account_settings', post(person))).ai_wake_limit
  const [old, now] = [{ ai_wake_limit: 5 }, { ai_wake_limit: 9 }]
  await w.ok('account_settings', post(person, old))
  await w.ok('account_settings', post(person, now))
  const before = await snapshot(w.db)
  assert.deepEqual([await limit(), canResend('account_settings', {})], [9, true])
  assert.deepEqual(changedTables(before, await snapshot(w.db)), [])
  await w.ok('account_settings', post(person, old))
  assert.deepEqual([await limit(), canResend('account_settings', old)], [5, false])
})

test('#8857 帳號名稱還沒取過、沒說不要補預設名時：第一次會補，第二次不再動；晚到也不蓋掉後來改的名字', { skip }, async () => {
  const w = await world()
  const newcomer = { user: '33333333-3333-4333-8333-333333333333' }
  await w.db.exec(`insert into auth.users(id, email) values ('${newcomer.user}', 'xiaoming@x.y'); insert into relay.tenants(owner_user, owner_name) values ('${newcomer.user}', '朋友')`)
  w.backend.user = () => ({ data: { user: { id: newcomer.user, email: 'xiaoming@x.y', user_metadata: {} } }, error: null })
  const start = await snapshot(w.db)
  const { name } = await w.ok('account_name', post(newcomer))
  assert.equal(name, 'xiaoming')
  const once = await snapshot(w.db)
  assert.ok(changedTables(start, once).includes('relay.tenants'))
  assert.equal((await w.ok('account_name', post(newcomer))).name, name)
  assert.deepEqual(changedTables(once, await snapshot(w.db)), [])
  await w.ok('account_name', post(newcomer, ACCOUNT_WRITES.account_name.name))
  assert.equal((await w.ok('account_name', post(newcomer))).name, '新名字')
  assert.equal(canResend('account_name', {}), true)
})
