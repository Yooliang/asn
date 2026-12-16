import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SettingsPanel, SETTING_OPS } from '../../ui/lib/settings/settings-panel.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { createPeerVerify } from '../../ui/lib/device/peer-verify.mjs'
import { errorText } from '../../ui/lib/mobile/mobile-known-peers.mjs'
import { errorText as deskErrorText } from '../../ui/lib/device/known-peers.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const DEV = (key, label, o = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, vendors: [], buddies: [], ...o })
const devices = () => [DEV('H', '這支手機', { self: true, phone: true, kind: '手機' }), DEV('W', '工作機'), DEV('O', '客廳機', { online: false, onlineText: '離線' })]
const failure = errorText(new Error('io'))
const listLine = '暫時讀不到這台認得的電腦，請重試。'
const statusOf = m => m.findAll('.asn-status.k-unreadable')

test('#4291 窄版手機設備清單：讀不到認得的電腦要寫在清單上，按「重試」讀到就收掉', async () => {
  let broken = true
  let reads = 0
  let pv
  const m = mountComponent(SettingsPanel, Vue => {
    pv = createPeerVerify({ api: { list: async () => { reads++; if (broken) throw new Error('io'); return [] } }, fpShowApi: {}, reactive: Vue.reactive })
    return { ...narrowPanelProps({ kind: 'acct' }, { phone: true, acctTab: 'devices' }), st: { devices: devices() }, meAv: '', peerVerify: pv }
  })
  try {
    await pv.loadKnown()
    await settle(m)
    assert.equal(statusOf(m).length, 1)
    assert.ok(statusOf(m)[0].textContent.includes(listLine))
    broken = false
    await m.trigger(m.find('.asn-status-retry'), 'click')
    await settle(m)
    assert.equal(reads, 2)
    assert.equal(statusOf(m).length, 0)
  } finally { m.unmount() }
})

test('#4291 電腦的設備清單同一行：讀不到寫出來，「重試」送 known-refresh', async () => {
  const st = { devices: devices(), known: { peers: [], forgotten: [], busy: false, error: failure, listError: failure, ownFp: '' } }
  const m = mountComponent(SettingsPanel, { catKey: 'devices', st, meAv: '' })
  try {
    await settle(m)
    assert.equal(statusOf(m).length, 1)
    assert.ok(statusOf(m)[0].textContent.includes(listLine))
    await m.trigger(m.find('.asn-status-retry'), 'click')
    assert.deepEqual(m.emitted('act').filter(a => a[0] === 'known-refresh').length, 1)
  } finally { m.unmount() }
  assert.ok(SETTING_OPS.includes('known-refresh'))
  assert.match(read('ui/pages/list/list.js'), /case 'known-refresh': await refreshKnown\(\); break/)
  assert.match(read('ui/pages/list/list.js'), /known: known\.shown \? \{[^}]*listError: known\.listError[^}]*\} : null/)
})

test('#4291 紀錄壞了有自己的說法，清單照原句寫，不換成「暫時讀不到」', async () => {
  const broken = deskErrorText(new Error('紀錄壞了'))
  const st = { devices: devices(), known: { peers: [], forgotten: [], busy: false, error: broken, listError: broken, ownFp: '' } }
  const m = mountComponent(SettingsPanel, { catKey: 'devices', st, meAv: '' })
  try {
    await settle(m)
    assert.notEqual(broken, failure)
    assert.ok(statusOf(m)[0].textContent.includes(broken))
    assert.ok(!statusOf(m)[0].textContent.includes(listLine))
  } finally { m.unmount() }
})

test('#4291 沒有讀取失敗時，設備清單上不多任何一行', async () => {
  const st = { devices: devices(), known: { peers: [], forgotten: [], busy: false, error: '忘記這台失敗', listError: '', ownFp: '' } }
  const m = mountComponent(SettingsPanel, { catKey: 'devices', st, meAv: '' })
  try {
    await settle(m)
    assertNoEl(m, '.asn-status.k-unreadable')
  } finally { m.unmount() }
})

test('#4291 離線設備的詳情整塊轉灰，在線的不轉', async () => {
  for (const [node, off] of [['O', true], ['W', false]]) {
    const m = mountComponent(SettingsPanel, { ...narrowPanelProps({ kind: 'acct', node }, { phone: true, acctTab: 'devices' }), st: { devices: devices() }, meAv: '' })
    try {
      await settle(m)
      const detail = m.find('.m-dv-node')
      assert.ok(detail, node)
      assert.equal(detail.classList.contains('off'), off, node)
    } finally { m.unmount() }
  }
  assert.match(read('ui/themes/base/mobile.css'), /\.m-dv-node\.off\{[^}]*filter:grayscale\([^}]*opacity:/)
})
