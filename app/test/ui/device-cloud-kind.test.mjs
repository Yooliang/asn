import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { buildFriends, CLOUD_AGENT_MACHINE, isCloudAgentNode } from '../../ui/lib/roster/roster.mjs'
import { cloudOnlineNodes } from '../../ui/lib/device/presence.mjs'
import { PID } from '../fake-relay.mjs'

const agent = (node, name, engine, extra = {}) => ({ name, partner_id: PID(node, name), status: 'idle', cwd_label: '', engine, kind: 'window', ...extra })
const member = (id, kind, machine, agents) => ({ id, name: id, kind, ...(machine === undefined ? {} : { machine }), agents, offline_agents: [] })
const REPORTED = { error: '', reportedAt: '2026-12-11T14:08:27.000Z', asnOnline: false, accounts: [] }

const both = (members, key, expected, why) => {
  const friends = buildFriends(members, { selfNode: 'P', selfName: '' })
  const ids = members.map(m => m.id)
  const base = { friends, nodeOrder: ids, selfNode: 'P' }
  const desk = buildDeviceTree({ ...base, reports: Object.fromEntries(ids.map(k => [k, REPORTED])) })
  const phone = acctDeviceTree({ ...base, reports: Object.fromEntries(ids.map(k => [k, { loading: false, asnOnline: false, reportedAt: REPORTED.reportedAt, msg: '', list: [] }])) })
  for (const [label, tree] of [['電腦版', desk], ['手機版', phone]]) {
    const d = tree.find(r => r.key === key)
    assert.deepEqual([d.cloud, d.kindLabel], expected, `${label}：${why}`)
  }
}

test('節點種類 cloud（#3408 方案 A）：machine 不是「雲端代理」也標雲端，送過帳號回報也一樣（電腦版、手機版）', () => {
  both([member('C', 'cloud', '雲端', [agent('C', '芋圓', 'muse')])], 'C', [true, '雲端'], '種類 cloud、引擎 muse、送過回報')
  both([member('C', 'cloud', undefined, [agent('C', '小克', 'claude')])], 'C', [true, '雲端'], '種類 cloud、沒帶 machine')
  both([member('C', 'cloud', CLOUD_AGENT_MACHINE, [agent('C', '小克', 'claude')])], 'C', [true, '雲端'], '種類 cloud、machine 照舊')
})

test('種類 cloud 轉成夥伴的 cloudNode，在線清單也認得；種類 other 只靠 machine 備援', () => {
  const rows = buildFriends([
    member('C', 'cloud', '雲端', [agent('C', '芋圓', 'muse')]),
    member('J', 'other', 'Linux 虛擬機', [agent('J', '小乙', 'claude')]),
    member('G', 'other', CLOUD_AGENT_MACHINE, [agent('G', '小格', 'agent')]),
  ], { selfNode: 'P', selfName: '' })
  assert.deepEqual(rows.map(r => [r.agent, r.cloudNode === true]), [['芋圓', true], ['小乙', false], ['小格', true]])
  assert.deepEqual(cloudOnlineNodes([{ id: 'C', kind: 'cloud', machine: '雲端', online: true }, { id: 'J', kind: 'other', machine: 'Linux 虛擬機', online: true }]), ['C'])
})

test('只認種類完全等於 cloud：長得像的值不算，machine 備援照舊', () => {
  assert.equal(isCloudAgentNode({ kind: 'cloud' }), true)
  for (const kind of ['Cloud', 'cloud ', ' cloud', 'cloud-agent', 'other', undefined, null, 5]) {
    assert.equal(isCloudAgentNode({ kind, machine: 'Linux 虛擬機' }), false, String(kind))
  }
  assert.equal(isCloudAgentNode({ kind: 'other', machine: CLOUD_AGENT_MACHINE }), true)
  assert.equal(isCloudAgentNode(null), false)
  both([member('X', 'other', 'Linux 虛擬機', [agent('X', '小克', 'claude')])], 'X', [false, '電腦'], '種類 other、自己的機器、送過回報')
})
