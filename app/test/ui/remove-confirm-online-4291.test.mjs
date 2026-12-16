import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { withDeviceBuddies } from '../../ui/lib/device/device-buddies.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { DEVICE_TEXT } from '../../ui/lib/device/device-order.mjs'
import { fid } from '../fake-relay.mjs'

const NOW = Date.parse('2026-12-01T12:00:00+08:00')
const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const friend = (node, name, o = {}) => ({ id: fid(node, name), node, agent: name, nick: name, status: 'online', kind: 'claude', lastAt: 0, ...o })
const treeOf = status => {
  const list = [friend('Q', '甲', { status }), friend('H', '本機的')]
  return withDeviceBuddies(buildDeviceTree({
    friends: list, nodeOrder: ['H', 'Q'], selfNode: 'H', now: NOW, version: '0.3.19',
    machines: { H: { platform: 'windows' }, Q: { platform: 'windows' } },
    asn: status === 'online' ? { Q: [{ version: '0.3.17', status: 'online' }] } : {},
    nodeFacts: { Q: { createdMs: NOW - 86_400_000, seenMs: NOW } },
  }), { friends: list, selfNode: 'H' })
}
const known = { peers: [{ node: 'Q', label: 'Q', fingerprint: 'aabbccddeeff00112233445566778899', firstSeenMs: Date.parse('2026-11-09T12:00:00+08:00'), loginOk: false }] }
const buttonOf = (root, label) => [...root.querySelectorAll('button')].find(b => b.textContent.trim() === label)

for (const [name, wideProps] of [['窄版', false]]) {
  test(`#4291 第 20 項 ${name}：移除確認開著時那台上線，「確定移除」變灰、取消還能按、原因還在，按了也不送出；離線回來又能按`, async () => {
    let st
    const m = mountComponent(SettingsPanel, Vue => {
      st = Vue.reactive({ devices: treeOf('offline'), accounts: {}, known, version: '1' })
      return { st, meAv: '', ...narrowPanelProps(acctPage('Q'), {}) }
    })
    try {
      await settle(m)
      await m.trigger(buttonOf(m.container, DEVICE_TEXT.remove), 'click')
      await settle(m)
      let ask = m.container.querySelector('.asn-confirm')
      assert.ok(ask)
      assert.equal(buttonOf(ask, DEVICE_TEXT.removeYes).disabled, false, '離線時確定移除可以按')
      st.devices = treeOf('online')
      await settle(m)
      ask = m.container.querySelector('.asn-confirm')
      assert.ok(ask, '確認框還開著')
      assert.equal(buttonOf(ask, DEVICE_TEXT.removeYes).disabled, true, '那台上線了：確定移除變灰')
      assert.equal(buttonOf(ask, DEVICE_TEXT.cancel).disabled, false, '取消還是能按')
      assert.ok(m.container.querySelector('.m-dv-help, .asn-help, [class*=help]'), '原因還看得到')
      await m.trigger(buttonOf(ask, DEVICE_TEXT.removeYes), 'click')
      assert.deepEqual((m.emitted('act') ?? []).filter(a => a[0] === 'device-remove'), [], '按了也不送')
      st.devices = treeOf('offline')
      await settle(m)
      assert.equal(buttonOf(m.container.querySelector('.asn-confirm'), DEVICE_TEXT.removeYes).disabled, false, '又離線就能按')
      await m.trigger(buttonOf(m.container.querySelector('.asn-confirm'), DEVICE_TEXT.removeYes), 'click')
      assert.deepEqual((m.emitted('act') ?? []).filter(a => a[0] === 'device-remove'), [['device-remove', 'Q']])
    } finally { m.unmount() }
  })
}

test('#4291 第 20 項 共用確認框多一個只讓「同意」變灰的選項；電腦與窄版的設備詳情兩份確認都接上，送出前再看一次能不能移除', () => {
  const kit = fs.readFileSync(new URL('../../ui/lib/core/ui-kit.mjs', import.meta.url), 'utf8')
  const detail = fs.readFileSync(new URL('../../ui/parts/device-detail.mjs', import.meta.url), 'utf8')
  const panel = fs.readFileSync(new URL('../../ui/lib/settings/settings-panel.mjs', import.meta.url), 'utf8')
  assert.ok(kit.includes(':disabled="busy || yesOff"'))
  assert.equal(detail.split(':yes-off="!curCanRemove"').length - 1, 2)
  assert.ok(panel.includes('if (!canRemoveRow(curDev.value))'))
})
