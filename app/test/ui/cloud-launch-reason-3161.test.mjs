import test from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { REASON, launchDevices, launchEligibility } from '../../ui/lib/mobile/mobile-launch.mjs'
import { launchDisableReason } from '../../ui/lib/partner/partner-launch-ui.mjs'

const WHY = '雲端代理不能從這裡開夥伴'
const seen = new Date().toISOString()
const agent = (name, n) => ({ name, partner_id: `p_0000000000000000000${n}`, status: 'idle', engine: 'claude', online: true })
const member = (id, over = {}) => ({
  id, name: id, kind: 'other', machine: '雲端代理', online: true, presence: 'live', last_seen_at: seen, last_active_at: seen,
  claude_mod: null, avatar_updated_at: null, asn: [], agents: [], offline_agents: [], archived_agents: [], archived_keys: [], ...over,
})
const MEMBERS = [
  member('cloud', { agents: [agent('雲端夥伴', 1)] }),
  member('pc', { machine: 'DESKTOP-1', kind: 'claude', agents: [agent('電腦夥伴', 2)] }),
]
const machines = { cloud: { node: 'cloud', online: false }, pc: { node: 'pc', online: true, launcher: null } }

async function snapshot() {
  const core = new AsnCore({ transport: { list: async () => ({ members: MEMBERS }), inbox: async () => ({ messages: [] }), ack: async () => {} }, store: { load: async () => null, save: async () => {} }, selfNode: 'me', windowName: 'me-ASN' })
  await core.refreshRoster()
  const s = core.snapshot()
  await core.stop()
  return s
}

test('#3161 開新夥伴的設備清單：雲端代理寫不能從這裡開，不叫人去電腦的設定；沒開放的電腦照舊（手機與電腦版）', async () => {
  const s = await snapshot()
  assert.equal(s.friends.length, 2, '前提：兩邊都有夥伴列')
  const mobile = Object.fromEntries(launchDevices(s.friends, { selfNode: 'me', nodeOrder: s.nodeOrder, machines, loaded: true, cloudOnline: s.cloudOnline }).map(d => [d.key, d.reason]))
  assert.deepEqual(mobile, { pc: REASON.closed }, '#8953 沒回報啟動項目的雲端代理手機不列')
  const desktop = { selfNode: 'me', partnerModels: [], remoteLaunchers: {}, friends: s.friends, asn: s.asn, cloudOnline: s.cloudOnline }
  assert.equal(launchDisableReason('cloud', desktop), WHY)
  assert.equal(launchDisableReason('pc', desktop), '這台設備尚未回報啟動設定')
})

test('#3161 名單成員在線清單或夥伴列任一個認出雲端代理就夠', async () => {
  const s = await snapshot()
  assert.equal(launchEligibility('cloud', { loaded: true, friends: s.friends }).reason, WHY, '只有夥伴列')
  assert.equal(launchEligibility('cloud', { machines, loaded: true, cloudOnline: s.cloudOnline }).reason, WHY, '只有在線清單')
  assert.equal(launchDisableReason('cloud', { selfNode: 'me', partnerModels: [], remoteLaunchers: {}, cloudOnline: s.cloudOnline }), WHY)
})
