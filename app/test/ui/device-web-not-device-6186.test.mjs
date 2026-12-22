import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDeviceTree, deviceSummary } from '../../ui/lib/device/device-tree.mjs'
import { isWebNode, nodeKindsOf } from '../../ui/lib/device/device-known.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { sessionsView } from '../../ui/lib/device/web-sessions.mjs'
import { readFileSync } from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { startFakeRelay } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const SELF = 'aaaaaaaa-0000-4000-8000-000000000001'
const W = 'bbbbbbbb-0000-4000-8000-000000000002'
const P = 'cccccccc-0000-4000-8000-000000000003'
const WEB1 = 'dddddddd-0000-4000-8000-000000000004'
const WEB2 = 'eeeeeeee-0000-4000-8000-000000000005'
const CLOUD = 'ffffffff-0000-4000-8000-000000000006'
const NOW = Date.parse('2026-12-22T12:00:00Z')
const fr = (node, device, agent, engine, status = 'online', kind = null) => ({ node, device, agent, engine, status, kind, partnerId: '99999999-0000-4000-8000-0000000000aa' })

const members = [
  { id: SELF, name: '家用機', kind: 'machine' },
  { id: W, name: '工作機', kind: 'machine' },
  { id: P, name: '擁有者的手機', kind: 'phone' },
  { id: WEB1, name: 'Chrome（Windows）', kind: 'web' },
  { id: WEB2, name: 'Chrome（Windows）', kind: 'web' },
  { id: CLOUD, name: '雲端代理', kind: 'cloud' },
]
const friends = [fr(SELF, '家用機', 'a1', 'claude'), fr(W, '工作機', 'w1', 'claude'), fr(P, '擁有者的手機', 'p1', 'asn', 'offline', 'phone'), fr(CLOUD, '雲端代理', 'c1', 'cloud')]
const base = () => ({
  friends,
  nodeOrder: members.map(m => m.id),
  nodeNames: Object.fromEntries(members.map(m => [m.id, m.name])),
  nodeKinds: nodeKindsOf(members),
  selfNode: SELF,
  now: NOW,
  asn: { [WEB1]: [{ status: 'online', version: '0.4.8' }], [WEB2]: [{ status: 'online', version: '0.4.4' }] },
  cloudOnline: [CLOUD],
})

test('#6186 名單成員的節點種類只有一處整理：nodeKindsOf 與 isWebNode', () => {
  assert.deepEqual(nodeKindsOf(members), { [SELF]: 'machine', [W]: 'machine', [P]: 'phone', [WEB1]: 'web', [WEB2]: 'web', [CLOUD]: 'cloud' })
  assert.equal(isWebNode(WEB1, nodeKindsOf(members)), true)
  assert.equal(isWebNode(W, nodeKindsOf(members)), false)
  assert.equal(isWebNode('不在名單', nodeKindsOf(members)), false)
  assert.deepEqual(nodeKindsOf([{ id: WEB1, kind: ' WEB ' }, { id: W, kind: 3 }, { kind: 'web' }, null]), { [WEB1]: 'web' })
  assert.deepEqual(nodeKindsOf(null), {})
})

test('#6186 設備列表不出現瀏覽器：網頁節點不列，電腦、手機、雲端代理照列', () => {
  const t = buildDeviceTree(base())
  assert.deepEqual(t.map(d => d.key).sort(), [SELF, W, P, CLOUD].sort())
  assert.equal(t.some(d => d.label === 'Chrome（Windows）'), false)
})

test('#6186 設備數摘要不算瀏覽器', () => {
  assert.equal(deviceSummary(buildDeviceTree(base())), '4 台設備，3 台在線')
})

test('#6186 網頁版自己就是瀏覽器時，本機那列也不進設備列表', () => {
  const t = buildDeviceTree({ ...base(), selfNode: WEB1 })
  assert.deepEqual(t.map(d => d.key).sort(), [SELF, W, P, CLOUD].sort())
})

test('#6186 種類還沒讀到時不亂藏設備：沒有 nodeKinds 照舊列出', () => {
  const t = buildDeviceTree({ ...base(), nodeKinds: null })
  assert.equal(t.length, 6)
})

test('#6186 手機的設備樹同一個判斷：瀏覽器不列', () => {
  const t = acctDeviceTree({ ...base(), selfNode: P })
  assert.deepEqual(t.map(d => d.key).sort(), [SELF, W, P, CLOUD].sort())
})

test('#6186 瀏覽器仍在「網頁登入」列出', () => {
  const rows = sessionsView({ sessions: [
    { node: WEB1, browser: 'Chrome（Windows）', current: true, last_seen_at: '2026-12-22T11:59:00Z' },
    { node: WEB2, browser: 'Chrome（Windows）', current: false, last_seen_at: '2026-12-22T11:00:00Z' },
  ] }, NOW)
  assert.deepEqual(rows.map(r => r.node), [WEB1, WEB2])
})

test('#6186 真路徑：AsnCore 讀含 kind web 的名單，經 snapshot 到設備樹，瀏覽器不在設備列', async () => {
  const roster = [
    { id: SELF, name: '家用機', kind: 'machine', agents: [{ name: '家用機-ASN', status: 'idle' }] },
    { id: W, name: '工作機', kind: 'machine', agents: [{ name: '工作機-甲', status: 'idle' }] },
    { id: P, name: '擁有者的手機', kind: 'phone', agents: [{ name: '手機-ASN', status: 'idle' }] },
    { id: WEB1, name: 'Chrome（Windows）', kind: 'web', agents: [] },
    { id: WEB2, name: 'Chrome（Windows）', kind: 'web', agents: [] },
    { id: CLOUD, name: '雲端代理', kind: 'cloud', agents: [{ name: '雲端-丙', status: 'idle' }] },
  ]
  const relay = await startFakeRelay({ node: SELF, members: roster })
  const core = new AsnCore({ transport: httpTransport(relay.url, '家用機-ASN'), store: memStore(), selfNode: SELF, windowName: '家用機-ASN', pollMs: 60_000, rosterMs: 60_000 })
  try {
    await core.refreshRoster()
    const s = core.snapshot()
    assert.deepEqual(s.nodeKinds, { [SELF]: 'machine', [W]: 'machine', [P]: 'phone', [WEB1]: 'web', [WEB2]: 'web', [CLOUD]: 'cloud' })
    const t = buildDeviceTree({ friends: s.friends, nodeOrder: s.nodeOrder, nodeNames: s.nodeNames, nodeFacts: s.nodeFacts, nodeKinds: s.nodeKinds, selfNode: s.selfNode, asn: s.asn, asnLast: s.asnLast, cloudOnline: s.cloudOnline, cloudState: s.cloudState, now: NOW })
    assert.deepEqual(t.map(d => d.key).sort(), [SELF, W, P, CLOUD].sort())
    assert.equal(t.some(d => d.label === 'Chrome（Windows）'), false)
  } finally { await core.stop(); await relay.close() }
})

test('#6186 接線：sync 把 snapshot 的 nodeKinds 接住，設備頁把 nodeKinds 傳給 buildDeviceTree', () => {
  const read = f => readFileSync(new URL(`../../ui/pages/list/${f}`, import.meta.url), 'utf8')
  assert.match(read('core-roster.mjs'), /nodeKinds\.value = s\.nodeKinds \?\? \{\}/)
  assert.match(read('use-devices-voice.mjs'), /buildDeviceTree\(\{[\s\S]*?nodeKinds: nodeKinds\.value/)
})
