// 封存後仍留在名單的修正：名單上已經沒有它、但本機存檔記得它（有往來記錄的舊好友）時，用後台帶的 archived_keys 判斷封存；
// 鍵只認夥伴代號（#2479；舊格式「n:節點/名字」不認）；取消封存（鍵消失）立刻回來；舊後台沒有 archived_keys＝照舊。
// 「已封存（N）」只算後台名單這次列出的（#2852）：只剩本機存檔的舊好友每台存的不一樣，算進去電腦和手機就對不起來。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { archivedKeysOf, buildFriends, isKeyArchived, mergeFriends } from '../../ui/lib/roster/roster.mjs'
import { activeFriends, archivedFriends } from '../../ui/lib/partner/archive.mjs'
import { aiChoices } from '../../ui/lib/rooms/groups.mjs'
import { hasTyped, nameTakenTyped, resolveTyped } from '../../ui/lib/partner-id.mjs'
import { pendingFriend, resolvePending } from '../../ui/lib/partner/partner.mjs'
import { memStore } from '../helpers.mjs'

const PID = 'p_fdddfe7beb8947ba8643'
const KEY = `H/${PID}`   // 好友的對話鍵：節點/夥伴代號
const cores = []
after(() => Promise.all(cores.map(c => c.stop())))   // 某一支紅在半路也要收掉計時器，不然整個行程不會結束
const mk = (list, store) => {
  const c = new AsnCore({ transport: { list: async () => list(), inbox: async () => ({ messages: [] }), ack: async () => {} }, store, selfNode: 'ME', windowName: 'ME-ASN', rosterMs: 1e9, pollMs: 1e9, statusPollMs: 1e9 })
  cores.push(c)
  return c
}
const saved = (o = {}) => memStore({
  friends: [{ id: KEY, node: 'H', agent: 'asn', nick: 'asn', partnerId: PID, known: true, ...o }],
  logs: { [KEY]: [{ k: 'them', text: '嗨', t: 5, id: 'a' }] },
})

test('archivedKeysOf：收各台電腦的鍵（只收夥伴代號）；舊後台沒有、格式不對、舊格式的 n: 鍵＝不收', () => {
  assert.deepEqual([...archivedKeysOf([{ id: 'H', archived_keys: [PID, 'n:H/x', '', 5] }, { id: 'W' }, null, { id: 'Z', archived_keys: 'x' }])], [PID])
  assert.equal(archivedKeysOf(undefined).size, 0)
  assert.equal(archivedKeysOf([{ id: 'H', archived_keys: ['n:H/asn', 'p_短'] }]).size, 0, '舊格式與壞格式都不收')
})

test('只認夥伴代號：代號在封存鍵裡才算封存；舊的 n:節點/名字 鍵不命中，沒有代號的好友不會被封存', () => {
  const f = { node: 'H', agent: 'asn', partnerId: PID }
  assert.equal(isKeyArchived(new Set([PID]), f), true)
  assert.equal(isKeyArchived(new Set(['n:H/asn']), f), false, '舊格式的鍵不認')
  assert.equal(isKeyArchived(new Set(['n:H/asn']), { node: 'H', agent: 'asn' }), false)
  assert.equal(isKeyArchived(new Set([PID]), { node: 'H', agent: 'asn' }), false, '沒有夥伴代號的不會被封存')
  assert.equal(isKeyArchived(new Set(['p_00000000000000000000']), f), false, '別人的代號不命中')
  assert.equal(isKeyArchived(new Set(), f), false)
})

test('mergeFriends：不在名單的本機舊好友靠封存鍵判斷；沒帶鍵就不封存；記住的舊旗標不沿用', () => {
  const known = [{ id: KEY, node: 'H', agent: 'asn', nick: 'asn', partnerId: PID, archived: true }]
  const hit = mergeFriends(known, [], new Set([PID]))
  assert.deepEqual(archivedFriends(hit), [], '#2852 後台名單沒列它：不算進「已封存」')
  assert.deepEqual(activeFriends(hit), [], '也不回一般名單')
  const off = mergeFriends(known, [], new Set())
  assert.deepEqual(activeFriends(off).map(f => f.agent), ['asn'], '鍵消失（取消封存）就回來，不被記住的 true 卡住')
  assert.equal(mergeFriends(known, []).find(f => f.agent === 'asn').archived, false)
})

test('mergeFriends：名單上的成員後台標 archived 或代號鍵命中都封存', () => {
  const PB = 'p_00000000000000000b01', PC = 'p_00000000000000000c01'
  const live = buildFriends([{ id: 'H', agents: [{ name: 'a', partner_id: PID, archived: false }, { name: 'b', partner_id: PB, archived: true }, { name: 'c', partner_id: PC }] }])
  const out = Object.fromEntries(mergeFriends([], live, new Set([PID])).map(f => [f.agent, f.archived]))
  assert.deepEqual(out, { a: true, b: true, c: false })
})

test('#2852 兩台的本機存檔不一樣（電腦記得很多、手機剛裝好）：「已封存」清單一樣，只列後台名單列出的', async () => {
  const GONE = 'p_00000000000000000d01', LISTED = 'p_00000000000000000d02'
  const list = () => ({ members: [{ id: 'H', name: '家用機', agents: [], offline_agents: [{ name: '後台還列著', partner_id: LISTED, archived: true, online: false }], archived_keys: [PID, GONE, LISTED] }] })
  const computer = mk(list, memStore({
    friends: [PID, GONE].map((p, i) => ({ id: `H/${p}`, node: 'H', agent: `舊${i}`, nick: `舊${i}`, partnerId: p, known: true })),
    logs: {},
  }))
  const phone = mk(list, memStore(null))
  await computer.start()
  await phone.start()
  for (const c of [computer, phone]) {
    assert.deepEqual(archivedFriends(c.snapshot().friends).map(f => f.agent), ['後台還列著'])
    assert.deepEqual(activeFriends(c.snapshot().friends), [])
  }
  await computer.stop()
  await phone.stop()
})

test('#2852 後台另外列的已封存關閉夥伴（archived_agents）：進「已封存」、不進一般名單，取消封存後照一般名單走；挑夥伴進群組時不列', async () => {
  const GONE = 'p_00000000000000000d01', OPEN = 'p_00000000000000000b02'
  let back = false
  const row = { name: '關掉的', partner_id: GONE, online: false, engine: 'claude' }
  const c = mk(() => ({ members: [{ id: 'H', name: '家用機', agents: [{ name: '別位', partner_id: OPEN, status: 'idle', engine: 'claude' }],
    offline_agents: back ? [row] : [], archived_agents: back ? [] : [row], archived_keys: back ? [] : [GONE] }] }), memStore(null))
  await c.start()
  const all = c.snapshot().friends
  assert.deepEqual(archivedFriends(all).map(f => [f.agent, f.status]), [['關掉的', 'offline']])
  assert.deepEqual(activeFriends(all).map(f => f.agent), ['別位'])
  assert.deepEqual(aiChoices(all).map(a => a.label), ['別位'])
  back = true
  await c.refreshRoster()
  assert.deepEqual(archivedFriends(c.snapshot().friends), [])
  assert.deepEqual(activeFriends(c.snapshot().friends).map(f => f.agent).sort(), ['別位', '關掉的'])
  await c.stop()
})

test('#2852 已封存而且關掉的同名舊夥伴不算「出現在名單」：新開的啟動中列留著，出現後指到新的那位；撞名規則不變', async () => {
  const OLD_PID = 'p_00000000000000000d01', NEW_PID = 'p_00000000000000000e02'
  let opened = false
  const old = { name: '小武', partner_id: OLD_PID, online: false, engine: 'claude' }
  const listOf = (agents, archived_agents) => ({ members: [{ id: 'H', name: '家用機', agents, offline_agents: [], archived_agents, archived_keys: [OLD_PID] }] })
  const c = mk(() => listOf(opened ? [{ name: '小武', partner_id: NEW_PID, status: 'idle', engine: 'claude' }] : [], [old]), memStore(null))
  await c.start()
  const pending = [pendingFriend({ node: 'H', name: '小武', profileId: 'claude', t0: 1 })]
  let all = c.snapshot().friends
  assert.equal(resolvePending(pending, all).length, 1, '還沒開起來：啟動中列要留著')
  assert.equal(resolveTyped(all, 'H', '小武'), null)
  assert.equal(nameTakenTyped(all, 'H', '小武'), true, '撞名規則不動')
  opened = true
  await c.refreshRoster()
  all = c.snapshot().friends
  assert.equal(resolvePending(pending, all).length, 0)
  assert.equal(resolveTyped(all, 'H', '小武')?.partnerId, NEW_PID, '新舊並存：指到新的那位')
  await c.stop()
  const live = mk(() => listOf([{ ...old, online: true, status: 'idle', archived: true }], []), memStore(null))
  await live.start()
  assert.equal(hasTyped(live.snapshot().friends, 'H', '小武'), true, '已封存但視窗還開著的照算')
  assert.equal(resolveTyped(live.snapshot().friends, 'H', '小武')?.partnerId, OLD_PID)
  await live.stop()
})

test('#2852 archived_agents 那幾位的自訂頭像也照拿', async () => {
  const GONE = 'p_00000000000000000d01', asked = []
  const list = async () => ({ members: [{ id: 'H', name: '家用機', agents: [], offline_agents: [], archived_keys: [GONE],
    archived_agents: [{ name: '關掉的', partner_id: GONE, online: false, avatar_updated_at: '2026-12-01T00:00:00Z' }] }] })
  const c = new AsnCore({ transport: { list, inbox: async () => ({ messages: [] }), ack: async () => {}, avatar: async () => ({}), partnerAvatar: async id => { asked.push(id); return {} } },
    store: memStore(null), selfNode: 'ME', windowName: 'ME-ASN', rosterMs: 1e9, pollMs: 1e9, statusPollMs: 1e9 })
  cores.push(c)
  await c.start()
  assert.deepEqual(asked, [GONE])
  await c.stop()
})

test('AsnCore 重現擁有者的狀況（夥伴代號鍵）：名單已無它、本機存檔記得它 → 兩邊清單都不列；取消封存後回來', async () => {
  let archivedKeys = [PID]
  const c = mk(() => ({ members: [{ id: 'H', name: '家用機', agents: [{ name: '別位', partner_id: 'p_00000000000000000b02', status: 'idle' }], offline_agents: [], archived_keys: archivedKeys }] }), saved())
  await c.start()
  const all = c.snapshot().friends
  assert.deepEqual(activeFriends(all).map(f => f.agent), ['別位'])
  assert.deepEqual(archivedFriends(all), [])
  assert.ok(c.logs.has(KEY), '往來記錄不動')
  archivedKeys = []
  await c.refreshRoster()
  assert.deepEqual(activeFriends(c.snapshot().friends).map(f => f.agent).sort(), ['asn', '別位'])
  await c.stop()
})

test('AsnCore：後台只帶舊格式的 n: 鍵（沒有代號鍵）→ 不命中，本機舊好友照列、不被封存', async () => {
  const c = mk(() => ({ members: [{ id: 'H', name: '家用機', agents: [{ name: '別位', partner_id: 'p_00000000000000000b02', status: 'idle' }], offline_agents: [], archived_keys: ['n:H/asn'] }] }), saved())
  await c.start()
  const all = c.snapshot().friends
  assert.deepEqual(activeFriends(all).map(f => f.agent).sort(), ['asn', '別位'])
  assert.deepEqual(archivedFriends(all), [])
  await c.stop()
})

test('舊後台（沒有 archived_keys）：行為照舊，本機舊好友照列', async () => {
  const c = mk(() => ({ members: [{ id: 'H', name: '家用機', agents: [], offline_agents: [] }] }), saved())
  await c.start()
  assert.deepEqual(activeFriends(c.snapshot().friends).map(f => f.agent), ['asn'])
  await c.stop()
})
