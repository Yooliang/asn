// 封存後仍留在名單的修正：名單上已經沒有它、但本機存檔記得它（有往來記錄的舊好友）時，用後台帶的 archived_keys 判斷封存；
// 鍵只認夥伴代號（#2479；舊格式「n:節點/名字」不認）；取消封存（鍵消失）立刻回來；舊後台沒有 archived_keys＝照舊。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { archivedKeysOf, buildFriends, isKeyArchived, mergeFriends } from '../../ui/lib/roster/roster.mjs'
import { activeFriends, archivedFriends } from '../../ui/lib/partner/archive.mjs'
import { memStore } from '../helpers.mjs'

const PID = 'p_fdddfe7beb8947ba8643'
const KEY = `H/${PID}`   // 好友的對話鍵：節點/夥伴代號
const mk = (list, store) => new AsnCore({ transport: { list: async () => list(), inbox: async () => ({ messages: [] }), ack: async () => {} }, store, selfNode: 'ME', windowName: 'ME-ASN', rosterMs: 1e9, pollMs: 1e9, statusPollMs: 1e9 })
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
  assert.deepEqual(archivedFriends(hit).map(f => f.agent), ['asn'])
  assert.deepEqual(activeFriends(hit), [])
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

test('AsnCore 重現擁有者的狀況（夥伴代號鍵）：名單已無它、本機存檔記得它 → 進「已封存」不在一般名單；取消封存後回來', async () => {
  let archivedKeys = [PID]
  const c = mk(() => ({ members: [{ id: 'H', name: '家用機', agents: [{ name: '別位', partner_id: 'p_00000000000000000b02', status: 'idle' }], offline_agents: [], archived_keys: archivedKeys }] }), saved())
  await c.start()
  const all = c.snapshot().friends
  assert.deepEqual(activeFriends(all).map(f => f.agent), ['別位'])
  assert.deepEqual(archivedFriends(all).map(f => f.agent), ['asn'])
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
