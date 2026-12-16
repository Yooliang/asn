import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { TEXT as PHONE_KNOWN_TEXT } from '../../ui/lib/mobile/mobile-known-peers.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const dev = (key, label, o = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [], ...o })
const state = peers => ({
  devices: [dev('H', '這支手機', { self: true, kind: '手機', kindLabel: '手機', phone: true }), dev('W', '工作機')],
  known: { busy: false, peers },
})
const FORGET_PEER = { node: 'Y', label: '只剩紀錄的舊電腦', firstSeenMs: Date.UTC(2026, 9, 20) }

test('#4291 窄版手機設備頁：有「忘記」列時，列底下畫舊手機頁那句說明', async () => {
  const m = mountComponent(SettingsPanel, { st: state([FORGET_PEER]), catKey: 'devices', phone: true, layout: 'stack' })
  try {
    assert.ok(m.find('details.m-dv-removed'), '有已移除的設備收合區')
    assert.ok(m.findAll('button').some(b => b.textContent.trim() === '忘記'), '有「忘記」列')
    const note = m.find('details.m-dv-removed p.m-fine')
    assert.ok(note, '「忘記」列底下要有說明')
    assert.equal(note.textContent.trim(), PHONE_KNOWN_TEXT.forgetNote)
  } finally { m.unmount() }
})

test('#4291 窄版電腦設備頁：同樣有「忘記」列，不畫手機那句說明', async () => {
  const m = mountComponent(SettingsPanel, { st: state([FORGET_PEER]), catKey: 'devices', phone: false, layout: 'stack' })
  try {
    assert.ok(m.find('details.m-dv-removed'), '有已移除的設備收合區')
    assert.ok(m.findAll('button').some(b => b.textContent.trim() === '忘記'), '有「忘記」列')
    assertNoEl(m, 'details.m-dv-removed p.m-fine', '電腦不傳 forget-note')
  } finally { m.unmount() }
})

test('#4291 窄版手機設備頁：只有「恢復」列、沒有「忘記」列時不畫說明', async () => {
  const st = state([])
  st.devices.push(dev('X', '永久移除的機器', { online: false, onlineText: '離線', hidden: true, removed: true }))
  const m = mountComponent(SettingsPanel, { st, catKey: 'devices', phone: true, layout: 'stack' })
  try {
    assert.ok(m.find('details.m-dv-removed'), '有已移除的設備收合區')
    assert.ok(m.findAll('button').some(b => b.textContent.trim() === '恢復'), '有「恢復」列')
    assertNoEl(m, 'details.m-dv-removed p.m-fine', '沒有「忘記」列就不畫說明')
  } finally { m.unmount() }
})
