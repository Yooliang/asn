import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnDeviceList } from '../../ui/parts/device-list.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { DEVICE_TEXT } from '../../ui/lib/device/device-order.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { mountComponent } from '../helpers/render.mjs'

const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const dev = (key, label, o = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, vendors: [], ...o })
const rowsOf = m => m.findAll('li[data-dev]')
const buttonsIn = row => [...row.querySelectorAll('button')].filter(b => b.textContent.trim() === DEVICE_TEXT.detail)

for (const layout of ['split', 'stack']) {
  test(`#5711 設備列（${layout}）：沒有節點代號的那一列沒有「詳情」鈕，有代號的照舊有、按了送出自己的代號`, async () => {
    const m = mountComponent(AsnDeviceList, { layout, devs: [dev('', '這個瀏覽器', { self: true }), dev('W1', '工作機')] })
    try {
      await settle(m)
      const [self, other] = rowsOf(m)
      assert.equal(buttonsIn(self).length, 0)
      assert.equal(buttonsIn(other).length, 1)
      await m.trigger(buttonsIn(other)[0], 'click')
      assert.deepEqual(m.emitted('open'), [['W1']])
      assert.equal(self.textContent.includes('這個瀏覽器'), true)
    } finally { m.unmount() }
  })
}

test('#5711 設備頁：網頁版只有自己一台（空代號）時，清單上沒有詳情鈕；多一台別台時只有別台有', async () => {
  const only = mountComponent(SettingsPanel, { st: { devices: [dev('', '這個瀏覽器', { self: true })] }, meAv: '', catKey: 'devices' })
  try {
    await settle(only)
    assert.equal(rowsOf(only).length, 1)
    assert.equal(rowsOf(only).flatMap(buttonsIn).length, 0)
  } finally { only.unmount() }
  const both = mountComponent(SettingsPanel, { st: { devices: [dev('', '這個瀏覽器', { self: true }), dev('W1', '工作機')] }, meAv: '', catKey: 'devices' })
  try {
    await settle(both)
    assert.deepEqual(rowsOf(both).map(r => [r.getAttribute('data-dev'), buttonsIn(r).length]), [['', 0], ['W1', 1]])
  } finally { both.unmount() }
})
