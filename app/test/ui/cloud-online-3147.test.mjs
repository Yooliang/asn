// #3147：雲端代理最後在線很新，設備卻顯示離線。成員的欄位照後台名單函式回的形狀（supabase/migrations 的名單函式；
// 邀請建的節點 kind＝other、machine＝雲端代理），asn 是空的、名單條目沒有 partner_id。經真的 AsnCore 讀名單，再走各畫面用的函式。
import test from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { isDeviceHidden, isDeviceOnline, pruneRemoved } from '../../ui/lib/device/device-order.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { REASON, launchEligibility } from '../../ui/lib/mobile/mobile-launch.mjs'
import { CLOUD_CLOSED, CLOUD_OFFLINE, OFFLINE_REASON, launchDeviceRows, launchDisableReason } from '../../ui/lib/partner/partner-launch-ui.mjs'
import { pageTabs } from '../../ui/lib/roster/dims.mjs'

const seen = new Date().toISOString()
const member = (id, over = {}) => ({
  id, name: id, kind: 'other', machine: '雲端代理', online: true, presence: 'live', last_seen_at: seen, last_active_at: seen,
  claude_mod: null, avatar_updated_at: null, asn: [], agents: [], offline_agents: [], archived_agents: [], archived_keys: [], ...over,
})
const MEMBERS = [
  member('pc-off', { machine: 'DESKTOP-1' }),   // 一般電腦：節點最近打過後台（online）但沒有在線回報也沒有夥伴＝照舊離線（#2161）
  member('cloud-off', { online: false, presence: 'idle' }),
  member('cloud', { agents: [{ name: '雲端夥伴', status: 'idle', engine: 'claude', online: true }] }),   // 沒有 partner_id
]

async function snapshotOf(members) {
  const core = new AsnCore({ transport: { list: async () => ({ members }), inbox: async () => ({ messages: [] }), ack: async () => {} }, store: { load: async () => null, save: async () => {} }, selfNode: 'me', windowName: 'me-ASN' })
  await core.refreshRoster()
  const s = core.snapshot()
  await core.stop()
  return s
}

test('#3147 名單快照：只收在線的雲端代理，不塞進 asn', async () => {
  const s = await snapshotOf(MEMBERS)
  assert.equal(s.friends.length, 0, '前提：沒有代號的條目不成為夥伴列')
  assert.deepEqual(s.cloudOnline, ['cloud'])
  assert.deepEqual(s.asn, {})
})

test('#3147 電腦、網頁的設備頁與手機的設備頁：在線的雲端代理寫在線、標雲端、不等帳號回報；其他照舊離線', async () => {
  const s = await snapshotOf(MEMBERS)
  const input = { friends: s.friends, nodeOrder: s.nodeOrder, nodeNames: s.nodeNames, selfNode: 'me', asn: s.asn, cloudOnline: s.cloudOnline }
  for (const [where, rows] of [['desktop', buildDeviceTree(input)], ['mobile', acctDeviceTree(input)]]) {
    const by = Object.fromEntries(rows.map(d => [d.key, d]))
    assert.equal(by.cloud.online, true, where)
    assert.equal(by.cloud.cloud, true, where)
    assert.equal(by.cloud.reportStatus, 'none', where)
    assert.equal(by.cloud.hidden, false, where)
    assert.equal(by['pc-off'].online, false, where)
    assert.equal(by['cloud-off'].online, false, where)
    assert.deepEqual(rows.map(d => d.key), ['me', 'cloud', 'cloud-off', 'pc-off'], `${where}：在線的排在前面，其他照名字`)
  }
})

test('#3147 自動隱藏與永久移除：在線的雲端代理不當成離線', () => {
  const opt = { selfNode: 'me', cloudOnline: ['cloud'] }
  assert.equal(isDeviceHidden('cloud', [], { selfNode: 'me' }), true, '前提：沒有夥伴列、又沒帶清單時會被隱藏')
  assert.equal(isDeviceHidden('cloud', [], opt), false)
  assert.deepEqual(pruneRemoved(['cloud', 'cloud-off'], [], opt), ['cloud-off'])
})

test('#3147 左邊設備頁籤：只剩封存夥伴的在線雲端代理不收起來，排在離線的前面', () => {
  const row = node => ({ id: `${node}/x`, node, status: 'offline', archived: true })
  const friends = [row('pc-off'), row('cloud')]
  const tabs = pageTabs(friends, 'device', { selfNode: 'me', nodeOrder: ['pc-off', 'cloud'], shown: ['pc-off'], cloudOnline: ['cloud'] })
  assert.deepEqual(tabs.all.map(t => t.key), ['me', 'cloud', 'pc-off'])
  assert.deepEqual(tabs.hidden, [])
})

test('#3147 開新夥伴的設備列：在線的雲端代理不寫離線（電腦與手機）', () => {
  const ctx = { selfNode: 'me', partnerModels: [], remoteLaunchers: {}, friends: [], asn: {} }
  assert.equal(launchDisableReason('cloud', ctx), OFFLINE_REASON, '前提')
  assert.notEqual(launchDisableReason('cloud', { ...ctx, cloudOnline: ['cloud'] }), OFFLINE_REASON)
  const machines = { cloud: { node: 'cloud', online: false } }
  assert.equal(launchEligibility('cloud', { machines, loaded: true }).reason, REASON.offline, '前提')
  assert.equal(launchEligibility('cloud', { machines, loaded: true, cloudOnline: ['cloud'] }).reason, CLOUD_CLOSED)
  assert.equal(isDeviceOnline('cloud', [], { cloudOnline: ['cloud'] }), true)
})

test('#3337 開新夥伴的設備列：離線的雲端代理不叫人開機開 ASN，一般電腦照舊（電腦與手機）', async () => {
  const gone = n => ({ online: false, presence: 'idle', offline_agents: [{ name: '舊夥伴', engine: 'claude', last_seen_at: seen, partner_id: `p_${String(n).repeat(20)}` }] })
  const s = await snapshotOf([member('cloud-off', gone(1)), member('pc-off', { ...gone(2), machine: 'DESKTOP-1' })])
  const listed = launchDeviceRows(s.friends, { selfNode: 'me', nodeOrder: s.nodeOrder, cloudOnline: s.cloudOnline }).map(d => d.key)
  assert.deepEqual(listed, ['me', 'cloud-off', 'pc-off'], '前提：兩台都列在開新夥伴的清單上')
  const ctx = { selfNode: 'me', partnerModels: [], remoteLaunchers: {}, friends: s.friends, asn: s.asn, cloudOnline: s.cloudOnline }
  const machines = { 'cloud-off': { node: 'cloud-off', online: false }, 'pc-off': { node: 'pc-off', online: false } }
  const phone = node => launchEligibility(node, { machines, loaded: true, friends: s.friends, cloudOnline: s.cloudOnline }).reason
  assert.equal(launchDisableReason('cloud-off', ctx), CLOUD_OFFLINE)
  assert.equal(phone('cloud-off'), CLOUD_OFFLINE)
  assert.equal(launchDisableReason('pc-off', ctx), OFFLINE_REASON)
  assert.equal(phone('pc-off'), REASON.offline)
})
