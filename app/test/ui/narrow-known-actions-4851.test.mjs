import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { withDeviceBuddies } from '../../ui/lib/device/device-buddies.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { asSettingsView, normalizeList } from '../../ui/lib/mobile/mobile-known-peers.mjs'
import { fid } from '../fake-relay.mjs'

const NOW = Date.parse('2026-12-01T12:00:00+08:00')
const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const friends = [{ id: fid('Q', '甲'), node: 'Q', agent: '甲', nick: '甲', status: 'online', kind: 'claude', lastAt: 3 }, { id: fid('H', '本機的'), node: 'H', agent: '本機的', nick: '本機的', status: 'online', kind: 'claude', lastAt: 1 }]
const devices = () => withDeviceBuddies(buildDeviceTree({
  friends, nodeOrder: ['H', 'Q'], selfNode: 'H', now: NOW, version: '0.3.19',
  machines: { H: { platform: 'windows' }, Q: { platform: 'windows' } },
  asn: { Q: [{ version: '0.3.17', status: 'online' }] },
  nodeFacts: { Q: { createdMs: NOW - 86_400_000, seenMs: NOW } },
}), { friends, selfNode: 'H' })
const phoneKnown = (raw, forgotten = []) => ({ ...asSettingsView(normalizeList(raw), forgotten), busy: false, error: '', listError: '', ownFp: '' })
const mountPhone = (known, dev) => mountComponent(SettingsPanel, { st: { devices: devices(), accounts: {}, version: '1', known }, meAv: '', ...narrowPanelProps(acctPage(dev), {}), phone: true })
const text = m => m.container.textContent.replace(/\s+/g, ' ')
const buttonOf = (m, label) => [...m.container.querySelectorAll('button')].find(b => b.textContent.trim() === label)

test('#4851 窄版：手機讀到的紀錄裡，已經不在名單的設備出現在「已移除」並有「忘記」鈕，按了通知樞紐', async () => {
  const known = phoneKnown({ peers: [{ node: 'Q', name: '甲', confirmed: true, fp: 'aabbccddeeff00112233445566778899' }, { node: 'Z', name: '舊電腦', confirmed: true, fp: '00112233445566778899aabbccddeeff' }] })
  const m = mountPhone(known, '')
  try {
    await settle(m)
    assert.ok(text(m).includes('舊電腦'), '只剩紀錄的設備要列出來')
    const forget = buttonOf(m, '忘記')
    assert.ok(forget, '要有「忘記」鈕')
    assert.ok(text(m).includes('只有你確定是那台重灌'), '要有手機專用的忘記說明')
    await m.trigger(forget, 'click'); await settle(m)
    const yes = [...m.container.ownerDocument.body.querySelectorAll('button')].filter(b => b.textContent.trim() === '忘記').pop()
    await m.trigger(yes, 'click'); await settle(m)
    assert.ok(m.emitted('act').some(a => a[0] === 'known-forget' && a[1] === 'Z'), '確認後送出忘記')
  } finally { m.unmount() }
})

test('#4851 窄版：忘記過那台的詳情有「重新記住」鈕，按了送出 known-restore', async () => {
  const known = phoneKnown({ peers: [] }, ['Q'])
  const m = mountPhone(known, 'Q')
  try {
    await settle(m)
    const restore = buttonOf(m, '重新記住')
    assert.ok(restore, '要有「重新記住」鈕')
    await m.trigger(restore, 'click'); await settle(m)
    assert.ok(m.emitted('act').some(a => a[0] === 'known-restore' && a[1] === 'Q'))
  } finally { m.unmount() }
})

test('#4851 窄版：被擋下那台的詳情有「重新認這台」鈕', async () => {
  const known = phoneKnown({ peers: [{ node: 'Q', name: '甲', confirmed: true, blocked: true, fp: 'aabbccddeeff00112233445566778899' }] })
  const m = mountPhone(known, 'Q')
  try {
    await settle(m)
    assert.ok(buttonOf(m, '重新認這台'), '要有「重新認這台」鈕')
    assert.ok(text(m).includes('已經擋下'))
  } finally { m.unmount() }
})

test('#4851 樞紐在手機上讀認得的電腦、忘記、重新記住都走手機那一支（要本人確認），不是電腦版的出口', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/launch-state.mjs', import.meta.url), 'utf8')
  assert.match(src, /if \(isPhone\) return refreshPhoneKnown\(\)/)
  assert.match(src, /knownPeers\.list\(/)
  assert.match(src, /asSettingsView\(peers, forgotten\)/)
  assert.match(src, /if \(isPhone\) await knownPeers\.forget\(node\); else await knownDeviceApi\.forget\(node\)/)
  assert.match(src, /if \(isPhone\) await knownPeers\.restore\(node\); else await knownDeviceApi\.restore\(node\)/)
})

test('#4851 手機的紀錄轉成設定頁用的樣子：保留確認狀態與擋下旗標，電腦版專用的欄位補空，忘記清單照帶', () => {
  const v = asSettingsView(normalizeList({ peers: [{ node: 'Q', name: '甲', confirmed: true, blocked: true, fp: 'aabbccddeeff00112233445566778899' }] }), ['Z'])
  assert.equal(v.peers[0].node, 'Q')
  assert.equal(v.peers[0].blocked, true)
  assert.equal(v.peers[0].confirmed, true)
  assert.equal(v.peers[0].fingerprint, '')
  assert.deepEqual(v.forgotten, ['Z'])
  assert.deepEqual(asSettingsView([], undefined).forgotten, [])
})
