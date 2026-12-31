import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { buildDeviceTree, deviceSummary } from '../../ui/lib/device/device-tree.mjs'
import { webStartupInfo } from '../../ui/lib/web/web-host.mjs'
import { startFakeRelay } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const WEB = 'nweb00001', PC = 'npc000001'
const roster = [
  { id: WEB, name: 'Chrome（Windows）', kind: 'web', agents: [] },
  { id: PC, name: '工作機', kind: 'machine', agents: [{ name: '工作機-甲', status: 'idle' }] },
]

test('#7203 網頁版的設備頁：這個瀏覽器自己不列成一台「電腦」，設備數也不算；電腦版沒有節點時照舊列本機', async () => {
  const info = webStartupInfo({ signedIn: true, version: '0.4.15' })
  const relay = await startFakeRelay({ node: WEB, members: roster })
  const core = new AsnCore({ transport: httpTransport(relay.url, info.window_name), store: memStore(), selfNode: info.node, windowName: info.window_name, pollMs: 60_000, rosterMs: 60_000 })
  try {
    await core.refreshRoster()
    const s = core.snapshot()
    const at = { friends: s.friends, nodeOrder: s.nodeOrder, nodeNames: s.nodeNames, nodeKinds: s.nodeKinds, selfNode: info.node, version: info.version }
    const web = buildDeviceTree({ ...at, selfIsWeb: true })
    assert.deepEqual(web.map(d => d.label), ['工作機'])
    assert.equal(deviceSummary(web), '1 台設備，1 台在線')
    assert.equal(buildDeviceTree(at).length, 2)
  } finally { await core.stop(); await relay.close() }
})

test('#7203 接線：設備頁告訴設備列表自己是不是網頁版', () => {
  assert.match(readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8'), /buildDeviceTree\(\{[\s\S]*?selfIsWeb: isWeb/)
})
