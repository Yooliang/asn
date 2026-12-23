import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnDeviceDesk } from '../../ui/parts/device-desk.mjs'
import { AsnProfilePanel } from '../../ui/parts/profile-panel.mjs'
import { AsnUpdatePanel, updateItems } from '../../ui/parts/update-panel.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { mountComponent } from '../helpers/render.mjs'

const rowOf = (m, aria) => {
  const sw = m.find(`button[role="switch"][aria-label="${aria}"]`)
  assert.ok(sw, aria)
  const row = sw.closest('.asn-row')
  assert.ok(row, aria + ' 在共用設定列裡')
  assert.equal(row.querySelector(':scope > .asn-row-label').textContent.trim(), aria, aria + ' 標題在列左邊')
  assert.ok(sw.parentElement.classList.contains('asn-row-ctl'), aria + ' 開關在列右側控制區')
  assert.equal(sw.textContent.trim(), '', aria + ' 開關按鈕裡不再夾標題文字')
  return { sw, row }
}

test('#6302 設備詳情兩處開關改共用列：標題左、開關右、說明灰字在列下，事件不變', async () => {
  const self = mountComponent(AsnDeviceDesk, { dev: { self: true }, accounts: { allowSwitch: true, msg: '', msgKind: '' } })
  try {
    const { sw, row } = rowOf(self, '允許別台設備替這台切換帳號')
    assert.ok(row.querySelector('small').textContent.includes('手機或別台設備可以替這台切換'), '說明在列下')
    await self.trigger(sw, 'click')
    assert.deepEqual(self.emitted('act').at(-1), ['acct-allow-switch', false])
  } finally { self.unmount() }
  const phone = mountComponent(AsnDeviceDesk, { dev: { phone: true }, known: { id: 'P', loginOk: true, signed: false }, knownSt: { busy: false } })
  try {
    const { sw, row } = rowOf(phone, '允許這支手機替這台登入（Codex 等）')
    assert.ok(row.querySelector('.asn-status.k-warn'), '警語在列下')
    await phone.trigger(sw, 'click')
    assert.deepEqual(phone.emitted('act').at(-1), ['known-login-ok', { node: 'P', on: false }])
  } finally { phone.unmount() }
})

test('#6302 更新頁自動檢查開關改共用列，個人頁正在聽開關同列式，事件不變', async () => {
  const upd = mountComponent(AsnUpdatePanel, { items: updateItems(capsDesktop), layout: 'split', autoCheck: true, status: { tone: 'ok', head: '已是最新版', lines: [] } })
  try {
    const { sw } = rowOf(upd, '自動檢查更新')
    await upd.trigger(sw, 'click')
    assert.deepEqual(upd.emitted('toggle'), [[false]])
  } finally { upd.unmount() }
  const prof = mountComponent(AsnProfilePanel, { nowPlayingRow: true, nowPlaying: false })
  try {
    const { sw, row } = rowOf(prof, '顯示正在聽的歌')
    assert.ok(row.querySelector('small').textContent.includes('好友會在你的狀態看到'), '說明改列下灰字')
    await prof.trigger(sw, 'click')
    assert.deepEqual(prof.emitted('now-playing'), [[true]])
  } finally { prof.unmount() }
})
