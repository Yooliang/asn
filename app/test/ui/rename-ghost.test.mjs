// 改名後名單不該出現兩筆：同一個夥伴代號只留目前名字那筆，往來記錄／未讀／最後時間都在同一個鍵底下（鍵是「節點/代號」，改名不換鍵，#2479）。
// 沒有代號的條目不列成好友（在線的算進 unnumbered、離線的另記）；本機存檔舊格式（鍵是「節點/名字」）：沒有代號的丟、帶代號的搬成新鍵（#2729），都不崩潰。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { memStore } from '../helpers.mjs'

const PID = 'p_0123456789abcdef0123'
const KEY = `N1/${PID}`
const memberWith = agents => ({ members: [{ id: 'N1', name: '電腦', agents: agents.filter(a => a.online !== false), offline_agents: agents.filter(a => a.online === false) }] })
const mk = (list, store) => new AsnCore({ transport: { list: async () => list(), inbox: async () => ({ messages: [] }), ack: async () => {} }, store, selfNode: 'ME', windowName: 'ME-ASN', rosterMs: 1e9, pollMs: 1e9, statusPollMs: 1e9 })

test('buildFriends：後台離線成員還掛著舊名、同夥伴代號已用新名在線 → 只剩新名一筆，鍵是節點/代號', () => {
  const f = buildFriends(memberWith([{ name: 'VM管理', online: true, status: 'idle', partner_id: PID }, { name: 'error', online: false, status: 'offline', partner_id: PID }]).members)
  assert.deepEqual(f.map(x => x.nick), ['VM管理'])
  assert.deepEqual(f.map(x => x.id), [KEY])
})

test('buildFriends：沒有夥伴代號的條目不列成好友（在線的記進 skipped，離線的另記進 skippedOffline）；名字相同也不拿來合併', () => {
  const [skipped, skippedOffline] = [[], []]
  const f = buildFriends(memberWith([{ name: 'VM管理', online: true }, { name: 'error', online: false }]).members, {}, skipped, skippedOffline)
  assert.deepEqual(f, [])
  assert.deepEqual(skipped, [{ node: 'N1', name: 'VM管理' }])
  assert.deepEqual(skippedOffline, [{ node: 'N1', name: 'error' }], '離線的不再無聲消失（#2729），但不混進畫面上「幾位沒有編號」的在線提示')
})

test('refreshRoster：本機記住的舊名（有記錄、未讀）與名單上換名後的同一位是同一個鍵：只有一筆、記錄與最後時間都還在、存檔鍵不變', async () => {
  const store = memStore({
    friends: [{ id: KEY, node: 'N1', agent: 'error', nick: 'error', partnerId: PID, lastAt: 500, known: true }],
    logs: { [KEY]: [{ k: 'me', text: '早', t: 100, id: 'a' }, { k: 'them', text: '你好', t: 500, id: 'b' }] },
  })
  const c = mk(() => memberWith([{ name: 'VM管理', online: true, status: 'idle', partner_id: PID }]), store)
  await c.start()
  assert.equal(c.snapshot().friends.filter(f => f.partnerId === PID).length, 1)
  assert.deepEqual([...c.friends.keys()].filter(k => k.startsWith('N1/')), [KEY], '名單上只有一筆，沒有舊名的鬼')
  assert.equal(c.friends.get(KEY).status, 'online')
  assert.equal(c.friends.get(KEY).agent, 'VM管理', '名字換成新的')
  assert.deepEqual(c.logOf(KEY).map(m => m.id), ['a', 'b'])
  assert.equal(c.friends.get(KEY).lastAt, 500)
  await c.stop()
  assert.deepEqual(store.data.friends.filter(f => f.node === 'N1').map(f => f.id), [KEY])
  assert.equal(store.data.logs[KEY].length, 2)
})

test('refreshRoster：本機舊格式的存檔（鍵是節點/名字）：帶代號的搬成新鍵、往來記錄跟著搬、與名單上同一位合成一筆；沒有代號的丟；不崩潰（#2729）', async () => {
  const store = memStore({
    friends: [{ id: 'N1/error', node: 'N1', agent: 'error', nick: 'error', partnerId: PID, lastAt: 500, known: true }, { id: 'N1/無關', node: 'N1', agent: '無關', nick: '無關', known: true }],
    logs: { 'N1/error': [{ k: 'me', text: '早', t: 100, id: 'a' }, { k: 'them', text: '你好', t: 500, id: 'b' }], 'N1/無關': [{ k: 'me', text: 'x', t: 1 }] },
  })
  const c = mk(() => memberWith([{ name: 'VM管理', online: true, status: 'idle', partner_id: PID }]), store)
  await c.start()
  assert.deepEqual([...c.friends.keys()].filter(k => k.startsWith('N1/')), [KEY], '舊鍵（含有代號、鍵是舊格式的那筆）搬成新鍵，與名單上同一位合成一筆；沒有代號的「無關」丟掉')
  assert.equal(c.friends.get(KEY).status, 'online')
  assert.equal(c.friends.get(KEY).agent, 'VM管理', '名字以名單為準')
  assert.deepEqual(c.logOf(KEY).map(m => m.id), ['a', 'b'], '舊格式的往來記錄跟著搬到新鍵')
  assert.equal(c.friends.get(KEY).lastAt, 500)
  assert.ok(!c.logs.has('N1/error') && !c.logs.has('N1/無關'))
  await c.stop()
  assert.deepEqual(store.data.friends.filter(f => f.node === 'N1').map(f => f.id), [KEY], '存檔只剩新格式的好友')
  assert.deepEqual(Object.keys(store.data.logs).filter(k => k.startsWith('N1/')), [KEY], '存檔裡只剩新格式的往來記錄')
  assert.equal(store.data.logs[KEY].length, 2)
})
