import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { AsnDeviceDesk } from '../../ui/parts/device-desk.mjs'
import { AsnUpdatePanel } from '../../ui/parts/update-panel.mjs'
import { AsnProfilePanel } from '../../ui/parts/profile-panel.mjs'
import { SECURITY_TEXT } from '../../ui/lib/settings/security.mjs'
import { TEXT as KNOWN } from '../../ui/lib/device/known-peers.mjs'
import { NOW_PLAYING_TEXT } from '../../ui/lib/roster/now-playing.mjs'

const switchOf = (m, label) => m.findAll('button.asn-toggle[role=switch]').find(b => b.getAttribute('aria-label') === label)
const onRight = (m, label) => {
  const sw = switchOf(m, label)
  assert.ok(sw, label + ' 有開關')
  assert.ok(sw.parentElement.classList.contains('asn-row-ctl'), label + ' 開關在列的右側控制區')
  assert.equal(sw.textContent.trim(), '', label + ' 開關本身不帶字')
  assert.equal(sw.closest('.asn-row').querySelector(':scope > .asn-row-label').textContent.trim(), label, label + ' 標題在左')
  return sw.closest('.asn-row')
}

test('#6302 設備詳情：這台的「允許別台設備替你的電腦切換帳號」、手機的「允許替這台登入」都是標題在左、開關靠右', () => {
  const self = mountComponent(AsnDeviceDesk, { dev: { self: true, phone: false, key: 'n1' }, accounts: { allowSwitch: true, msg: '', msgKind: '' } })
  try {
    const row = onRight(self, SECURITY_TEXT.allowSwitch)
    assert.equal(row.querySelector(':scope > small').textContent, SECURITY_TEXT.allowSwitchNote, '說明是列下面的灰字')
  } finally { self.unmount() }
  const phone = mountComponent(AsnDeviceDesk, { dev: { self: false, phone: true, key: 'p1' }, known: { id: 'p1', loginOk: true }, knownSt: { busy: false } })
  try {
    const row = onRight(phone, KNOWN.loginOk)
    assert.ok(row.querySelector('.asn-status'), '開著時的提醒在列下面')
  } finally { phone.unmount() }
})

test('#6302 更新頁的「自動檢查更新」、個人頁的「正在聽」都是標題在左、開關靠右', () => {
  const up = mountComponent(AsnUpdatePanel, { items: [{ kind: 'toggle' }, { kind: 'check' }], autoCheck: true, status: { head: '', lines: [] }, play: {} })
  try { onRight(up, '自動檢查更新') } finally { up.unmount() }
  const me = mountComponent(AsnProfilePanel, { layout: 'stack', signedIn: true, meAv: 'data:x', nowPlayingRow: true, nowPlaying: false })
  try { onRight(me, NOW_PLAYING_TEXT.label) } finally { me.unmount() }
})
