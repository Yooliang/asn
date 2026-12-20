// 雲端代理的標示在「名單還沒回來」時不能掉（#2867 審查）：冷啟動、斷網、離線超過 30 天不在名單上時，好友是從本機存檔還原的，
// 存檔要帶 cloudNode，設備樹才認得它是雲端代理、不把這台看成「只剩 claude／agent 引擎的自己的機器」而洗掉本機記憶。
// 另外名單每次都重新說明節點是不是雲端代理，舊列的 cloudNode 不能殘留；machine 是雲端代理、送過帳號回報仍標雲端（#3408）；它自己送在線/版本回報也仍是雲端（#5510）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore, restoredFriendOf, savedFriendOf } from '../../ui/lib/core/core.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { nextCloudNodes } from '../../ui/lib/account/cloud-memory.mjs'
import { buildFriends, mergeFriends, withoutCloudNode, CLOUD_AGENT_MACHINE } from '../../ui/lib/roster/roster.mjs'
import { memStore } from '../helpers.mjs'
import { PID } from '../fake-relay.mjs'

const NEVER = { error: '', reportedAt: '', asnOnline: false, accounts: [] }
const SENT = { error: '', reportedAt: '2026-12-07T01:00:00Z', asnOnline: false, accounts: [] }
const mobileRep = r => ({ loading: false, asnOnline: false, reportedAt: r.reportedAt, msg: r.error, list: [] })
const agent = (node, name, engine, extra = {}) => ({ name, partner_id: PID(node, name), status: 'idle', cwd_label: '', engine, kind: 'window', ...extra })
const member = (id, name, machine, agents) => ({ id, name, kind: 'other', machine, agents })
const cloudMember = () => member('C', '雲端夥伴', CLOUD_AGENT_MACHINE, [agent('C', '小克', 'claude'), agent('C', '小格', 'agent')])
const ownMember = () => member('H', '一般主機', 'Linux 虛擬機', [agent('H', '小克', 'claude')])

// 存檔再讀回：存成 JSON、再走 restoredFriendOf（就是冷啟動時還原好友的那一步），狀態一律離線
const restoreAll = rows => rows.map(f => ({ ...restoredFriendOf(JSON.parse(JSON.stringify({ ...savedFriendOf({ ...f, known: true }) }))), status: 'offline' }))
const at = (tree, key) => { const d = tree.find(r => r.key === key); return [d.cloud, d.kindLabel] }
const trees = (friends, nodes, cloudNodes, rep = NEVER) => ({
  desk: buildDeviceTree({ friends, nodeOrder: nodes, selfNode: 'P', reports: Object.fromEntries(nodes.map(k => [k, rep])), cloudNodes }),
  phone: acctDeviceTree({ friends, nodeOrder: nodes, selfNode: 'P', reports: Object.fromEntries(nodes.map(k => [k, mobileRep(rep)])), cloudNodes }),
})

test('存檔：cloudNode 只有是布林 true 才寫、才讀回', () => {
  const base = { id: 'C/p', node: 'C', agent: 'a', nick: 'a', psm: '', engine: 'claude' }
  assert.equal(savedFriendOf({ ...base, cloudNode: true }).cloudNode, true)
  for (const v of [false, 'true', 1, 'yes', null, undefined]) assert.equal('cloudNode' in savedFriendOf({ ...base, cloudNode: v }), false, `存檔 ${String(v)}`)
  assert.equal(restoredFriendOf({ ...base, cloudNode: true }).cloudNode, true)
  for (const v of [false, 'true', 1, 'yes', null]) assert.equal('cloudNode' in restoredFriendOf({ ...base, cloudNode: v }), false, `讀回 ${String(v)}`)
  assert.equal('cloudNode' in restoredFriendOf(base), false, '舊存檔沒有這個鍵：照舊')
})

test('冷啟動（名單還沒回來）：只有存檔還原的離線列＋舊記憶，雲端代理仍標雲端、記憶不洗；自己的機器照舊洗掉舊記憶', () => {
  const live = buildFriends([cloudMember(), ownMember()], { selfNode: 'P', selfName: '' })
  const friends = restoreAll(live)
  const { desk, phone } = trees(friends, ['C', 'H'], ['C', 'H'])
  assert.deepEqual(at(desk, 'C'), [true, '雲端'], '電腦版')
  assert.deepEqual(at(phone, 'C'), [true, '雲端'], '手機版')
  assert.deepEqual(at(desk, 'H'), [null, '電腦'], '自己的機器（舊規則曾記成雲端）改標電腦')
  assert.deepEqual(nextCloudNodes(['C', 'H'], desk), ['C'], '雲端代理記住，自己的機器的舊記憶拿掉')
})

test('離線超過 30 天（名單裡已經沒有這個節點）：存檔還原列留著，仍標雲端、記憶不洗', () => {
  const known = restoreAll(buildFriends([cloudMember()], { selfNode: 'P', selfName: '' }))
  const live = buildFriends([ownMember()], { selfNode: 'P', selfName: '' })
  const friends = mergeFriends(known, live)
  const { desk, phone } = trees(friends, ['C', 'H'], ['C'])
  assert.deepEqual(at(desk, 'C'), [true, '雲端'])
  assert.deepEqual(at(phone, 'C'), [true, '雲端'])
  assert.deepEqual(nextCloudNodes(['C'], desk), ['C'])
})

test('mergeFriends：這次名單的列蓋掉舊列的 cloudNode（節點不再是雲端代理就不殘留），名單上沒有的舊列照留', () => {
  const was = buildFriends([cloudMember()], { selfNode: 'P', selfName: '' })   // 先前名單：C 是雲端代理
  const known = was.map(f => ({ ...f, known: true }))
  const nowOwn = buildFriends([{ ...cloudMember(), machine: 'Linux 虛擬機' }], { selfNode: 'P', selfName: '' })   // 這次名單：同一批夥伴，節點不是雲端代理了
  const merged = mergeFriends(known, nowOwn)
  assert.equal(merged.length, 2)
  for (const f of merged) assert.equal('cloudNode' in f, false, `${f.agent} 不該殘留 cloudNode`)
  const stillCloud = mergeFriends(known, was)
  for (const f of stillCloud) assert.equal(f.cloudNode, true, `${f.agent} 仍是雲端代理`)
  const offRoster = mergeFriends(known, [])
  for (const f of offRoster) assert.equal(f.cloudNode, true, `${f.agent} 不在名單：沿用存檔`)
})

test('名單重新整理：節點後來不是雲端代理了，夥伴列的 cloudNode 跟著消失，變回來又出現（AsnCore 實際走一遍）', async () => {
  let machine = CLOUD_AGENT_MACHINE
  const transport = { list: async () => ({ members: [{ ...cloudMember(), machine }] }) }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'self', windowName: '自己-ASN' })
  const rows = () => [...core.friends.values()].filter(f => f.node === 'C')
  await core.refreshRoster()
  assert.deepEqual(rows().map(f => f.cloudNode), [true, true])
  machine = 'Linux 虛擬機'
  await core.refreshRoster()
  assert.equal(rows().length, 2)
  for (const f of rows()) assert.equal('cloudNode' in f, false, '舊列的 cloudNode 不殘留')
  machine = CLOUD_AGENT_MACHINE
  await core.refreshRoster()
  assert.deepEqual(rows().map(f => f.cloudNode), [true, true])
})

test('withoutCloudNode 只去掉 cloudNode，其餘欄位原樣留著，也不改動傳進來的那一列（#2869 一審補）', () => {
  const row = { id: 'C/p', node: 'C', agent: '小克', nick: '小克', engine: 'claude', status: 'idle', unread: 3, known: true, onRoster: true, cloudNode: true }
  const before = JSON.stringify(row)
  assert.deepEqual(withoutCloudNode(row), { id: 'C/p', node: 'C', agent: '小克', nick: '小克', engine: 'claude', status: 'idle', unread: 3, known: true, onRoster: true })
  assert.equal(JSON.stringify(row), before, '傳進來的列不能被改動')
  const plain = { id: 'H/p', node: 'H', status: 'offline' }
  assert.deepEqual(withoutCloudNode(plain), plain, '本來就沒有 cloudNode：欄位一個不少')
  assert.deepEqual(withoutCloudNode({}), {})
  assert.deepEqual(withoutCloudNode(), {}, '沒傳東西不丟錯')
})

test('同一台的列順序不影響：存檔還原列排在前、帶 cloudNode 的名單列排在後，仍是雲端（電腦版、手機版各驗）', () => {
  const live = buildFriends([cloudMember()], { selfNode: 'P', selfName: '' })
  const restored = restoreAll(buildFriends([member('C', '雲端夥伴', CLOUD_AGENT_MACHINE, [agent('C', '舊夥伴', 'claude')])], { selfNode: 'P', selfName: '' }))
    .map(({ cloudNode, ...rest }) => rest)   // 舊存檔：還原列沒有 cloudNode
  assert.ok(restored.every(f => !('cloudNode' in f)) && live.every(f => f.cloudNode === true), '前提：前面沒有 cloudNode、後面有')
  for (const [name, friends] of [['還原列在前', [...restored, ...live]], ['還原列在後', [...live, ...restored]]]) {
    const { desk, phone } = trees(friends, ['C'], undefined)
    assert.deepEqual(at(desk, 'C'), [true, '雲端'], `電腦版：${name}`)
    assert.deepEqual(at(phone, 'C'), [true, '雲端'], `手機版：${name}`)
  }
})

test('machine 是雲端代理、送過帳號回報 → 標雲端（#3408）；自己送在線/版本回報也仍是雲端（#5510，電腦版、手機版各驗）', () => {
  const friends = buildFriends([cloudMember()], { selfNode: 'P', selfName: '' })
  const sent = trees(friends, ['C'], undefined, SENT)
  assert.deepEqual(at(sent.desk, 'C'), [true, '雲端'], '送過帳號回報、無 ASN 在線：電腦版')
  assert.deepEqual(at(sent.phone, 'C'), [true, '雲端'], '送過帳號回報、無 ASN 在線：手機版')
  const asn = buildDeviceTree({ friends, nodeOrder: ['C'], selfNode: 'P', reports: { C: NEVER }, asn: { C: [{ name: '視窗', version: '0.3.52' }] } })
  assert.deepEqual(at(asn, 'C'), [true, '雲端'], '雲端代理自己送在線/版本回報')
  assert.equal(asn.find(r => r.key === 'C').asnVersion, '0.3.52')
})
