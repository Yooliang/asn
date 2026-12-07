// 雲端代理節點的真實形狀（#2867，asn真 唯讀查線上）：邀請建的雲端代理節點，節點 kind 是 other、節點的 machine 寫死成「雲端代理」，
// 名單成員的引擎各家自己回報（Claude 雲端是 claude、Grok 雲端是 agent），不是 cloud 也不是 grok。
// 所以「是不是雲端代理」以節點的 machine 為準（roster.mjs 轉成夥伴的 cloudNode，設備樹看它）；沒帶 machine 的舊資料退回 partnerEngine 的判斷。
// 這裡從名單成員（members）一路走到設備樹，電腦版（buildDeviceTree）與手機版（acctDeviceTree）各驗一遍。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { nextCloudNodes } from '../../ui/lib/account/cloud-memory.mjs'
import { buildFriends, CLOUD_AGENT_MACHINE, isCloudAgentNode } from '../../ui/lib/roster/roster.mjs'
import { PID } from '../fake-relay.mjs'

const NEVER = { error: '', reportedAt: '', asnOnline: false, accounts: [] }   // 讀到了、從沒送過帳號回報（舊規則 5 就是靠這個猜雲端）
const mobileRep = r => ({ loading: false, asnOnline: false, reportedAt: r.reportedAt, msg: r.error, list: [] })
const agent = (node, name, engine, extra = {}) => ({ name, partner_id: PID(node, name), status: 'idle', cwd_label: '', engine, kind: 'window', ...extra })
// 邀請建的節點：kind other；machine 沒給就不帶這個鍵（舊後台）
const member = (id, name, machine, agents, offline = []) => ({ id, name, kind: 'other', ...(machine === undefined ? {} : { machine }), agents, offline_agents: offline })

// 從名單成員一路算到設備樹的 [cloud, 種類字]
const treeOf = (members, extra = {}) => {
  const friends = [...buildFriends(members, { selfNode: 'P', selfName: '' }), ...(extra.restored ?? [])]
  const ids = members.map(m => m.id)
  const base = { friends, nodeOrder: ids, selfNode: 'P', cloudNodes: extra.cloudNodes }
  return {
    desk: buildDeviceTree({ ...base, reports: Object.fromEntries(ids.map(k => [k, NEVER])) }),
    phone: acctDeviceTree({ ...base, reports: Object.fromEntries(ids.map(k => [k, mobileRep(NEVER)])) }),
  }
}
const at = (tree, key) => { const d = tree.find(r => r.key === key); return [d.cloud, d.kindLabel] }
const both = (members, key, expected, why, extra) => {
  const { desk, phone } = treeOf(members, extra)
  assert.deepEqual(at(desk, key), expected, `電腦版：${why}`)
  assert.deepEqual(at(phone, key), expected, `手機版：${why}`)
  return desk
}

test('邀請建的雲端代理（節點 kind other、machine 雲端代理）：引擎 claude 與 agent 都標雲端', () => {
  both([member('C', 'A', CLOUD_AGENT_MACHINE, [agent('C', '小克', 'claude')])], 'C', [true, '雲端'], '引擎 claude（Claude 雲端）')
  both([member('G', 'B', CLOUD_AGENT_MACHINE, [agent('G', '小格', 'agent')])], 'G', [true, '雲端'], '引擎 agent（Grok 雲端）')
})

test('同樣的引擎、machine 不是雲端代理（自己的機器）→ 電腦', () => {
  both([member('J', 'A', 'Linux 虛擬機', [agent('J', '小克', 'claude'), agent('J', '小派', 'pi')])], 'J', [null, '電腦'], '引擎 claude＋pi')
  both([member('H', 'B', 'Linux 虛擬機', [agent('H', '小格', 'agent')])], 'H', [null, '電腦'], '引擎 agent（和 Grok 雲端同一個引擎值，只差 machine）')
  both([member('X', 'C', '', [agent('X', '小克', 'claude')])], 'X', [null, '電腦'], 'machine 是空字串')
})

test('只認 machine 完全等於「雲端代理」：長得像的機器名字不算', () => {
  assert.equal(isCloudAgentNode({ machine: CLOUD_AGENT_MACHINE }), true)
  for (const machine of ['雲端代理 2', ' 雲端代理', '雲端代理 ', '我的雲端代理電腦', '雲端', undefined, null, 5]) {
    assert.equal(isCloudAgentNode({ machine }), false, String(machine))
    both([member('X', 'C', machine, [agent('X', '小克', 'claude')])], 'X', [null, '電腦'], `machine=${String(machine)}`)
  }
  assert.equal(isCloudAgentNode(null), false)
})

test('同一台 machine 是雲端代理、名單上有 claude 也有 agent 的視窗：整台是雲端，舊記憶不被洗掉', () => {
  const members = [member('C', 'A', CLOUD_AGENT_MACHINE, [agent('C', '小克', 'claude'), agent('C', '小格', 'agent')])]
  const desk = both(members, 'C', [true, '雲端'], '混著 claude 與 agent')
  assert.deepEqual(nextCloudNodes(['C'], desk), ['C'], '舊記憶照舊記住')
  both(members, 'C', [true, '雲端'], '有舊記憶', { cloudNodes: ['C'] })
})

test('離線的雲端代理：名單的離線成員同樣帶節點的 machine，不靠本機記憶也標雲端', () => {
  const members = [member('C', 'A', CLOUD_AGENT_MACHINE, [], [agent('C', '小克', 'claude', { online: false })])]
  both(members, 'C', [true, '雲端'], '只有離線成員、沒有舊記憶')
  const { desk } = treeOf(members)
  assert.deepEqual(nextCloudNodes([], desk), ['C'], '這次判成雲端，下一份記憶記住')
})

test('存檔還原的離線列沒有 cloudNode 這個鍵：同一台只要有一位名單上的夥伴帶它，整台仍是雲端', () => {
  const members = [member('C', 'A', CLOUD_AGENT_MACHINE, [agent('C', '小克', 'claude')])]
  const restored = [{ id: `C/${PID('C', '舊夥伴')}`, node: 'C', agent: '舊夥伴', nick: '舊夥伴', psm: '', engine: 'claude', device: 'A', kind: 'other', known: true, onRoster: false, status: 'offline' }]
  both(members, 'C', [true, '雲端'], '名單列＋存檔還原的 claude 列', { restored })
})

test('名單成員沒帶 machine 的舊資料：退回夥伴選單的判斷（引擎 cloud／cloud-agent、節點種類 grok），其餘是電腦', () => {
  const grok = { ...member('G', 'A', undefined, [agent('G', '小格', 'grok')]), kind: 'grok' }
  both([grok], 'G', [true, '雲端'], '沒有 machine、引擎 grok＋節點種類 grok')
  both([member('C', 'B', undefined, [agent('C', '小雲', 'cloud')])], 'C', [true, '雲端'], '沒有 machine、引擎 cloud')
  both([member('L', 'C', undefined, [agent('L', '小克', 'claude')])], 'L', [null, '電腦'], '沒有 machine、引擎 claude')
})

test('buildFriends：只有雲端代理節點的夥伴帶 cloudNode，一般夥伴沒有這個鍵', () => {
  const rows = buildFriends([
    member('C', 'A', CLOUD_AGENT_MACHINE, [agent('C', '小克', 'claude')], [agent('C', '小離', 'claude', { online: false })]),
    member('J', 'B', 'Linux 虛擬機', [agent('J', '小乙', 'claude')]),
  ], { selfNode: 'P', selfName: '' })
  assert.deepEqual(rows.map(r => [r.agent, r.cloudNode === true, 'cloudNode' in r]), [['小克', true, true], ['小離', true, true], ['小乙', false, false]])
})
