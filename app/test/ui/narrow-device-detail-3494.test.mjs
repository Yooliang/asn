import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { withDeviceBuddies } from '../../ui/lib/device/device-buddies.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { DEVICE_DETAIL_TEXT, DEVICE_TEXT } from '../../ui/lib/device/device-order.mjs'
import { narrowDeviceOnScreen } from '../../ui/lib/roster/narrow-settings.mjs'
import { platformIcon } from '../../ui/lib/device/device-identity.mjs'
import { fid } from '../fake-relay.mjs'

const NOW = Date.parse('2026-12-01T12:00:00+08:00')
const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const friend = (node, name, o = {}) => ({ id: fid(node, name), node, agent: name, nick: name, status: 'online', kind: 'claude', lastAt: 0, ...o })
const friends = [friend('Q', '甲', { lastAt: 3 }), friend('Q', '乙', { lastAt: 2 }), friend('Q', '丙', { lastAt: 1 }), friend('H', '本機的')]
const devices = () => withDeviceBuddies(buildDeviceTree({
  friends, nodeOrder: ['H', 'Q'], selfNode: 'H', now: NOW, version: '0.3.19',
  machines: { H: { platform: 'windows' }, Q: { platform: 'windows' } },
  asn: { Q: [{ version: '0.3.17', status: 'online' }] },
  nodeFacts: { Q: { createdMs: NOW - 86_400_000, seenMs: NOW } },
}), { friends, selfNode: 'H' })
const known = { peers: [{ node: 'Q', label: 'Q', fingerprint: 'aabbccddeeff00112233445566778899', firstSeenMs: Date.parse('2026-11-09T12:00:00+08:00'), loginOk: false }] }
const mount = (dev, extra = {}) => mountComponent(SettingsPanel, { st: { devices: devices(), accounts: {}, known, version: '1' }, meAv: '', ...narrowPanelProps(acctPage(dev), {}), ...extra })
const text = m => m.container.textContent.replace(/\s+/g, ' ')

test('#3494 窄版的別台設備詳情＝手機那一頁：平台標誌、ASN 版本、夥伴清單、指紋，沒有「這台是哪一台」', async () => {
  const m = mount('Q', { deviceUpdate: null, avatarOf: () => '' })
  try {
    await settle(m)
    const root = m.container
    assert.ok(root.querySelector('.m-dv-node'))
    assert.ok(!root.querySelector('.dv-dev'))
    assert.ok(!text(m).includes('這台是哪一台'))
    assert.equal(root.querySelector('.m-dv-logo svg path').getAttribute('d'), platformIcon({ platform: 'windows' })[0][1].d, '平台標誌是這台的平台')
    assert.equal(root.querySelector('.dvid-platform').textContent, 'Windows')
    assert.match(root.querySelector('.dvid-first').textContent, /^第一次見到 2026\/11\/0[89]$/)
    assert.ok(text(m).includes('0.3.17'), '寫出那台的 ASN 版本')
    assert.deepEqual([...root.querySelectorAll('.m-group .m-buddy .b-nick')].map(e => e.textContent), ['甲', '乙', '丙'])
    assert.ok(text(m).includes(DEVICE_DETAIL_TEXT.buddies(3)))
    assert.ok(root.querySelector('.m-dv-fprow .m-dv-fp'), '指紋列')
    assert.ok(text(m).includes('aabb ccdd eeff'), '指紋照電腦原本的分組寫法')
  } finally { m.unmount() }
})

test('#3494 窄版詳情的「更新」鈕與夥伴列：按了把事件交給殼，帶的是那一台的更新與那一位的 id', async () => {
  const m = mount('Q', { deviceUpdate: { line: '有新版 0.3.19', button: { label: '更新', disabled: false, state: '' } }, avatarOf: () => '' })
  try {
    await settle(m)
    const btn = [...m.container.querySelectorAll('.m-dv-info button')].find(b => b.textContent.trim() === '更新')
    assert.ok(btn, '有「更新」鈕')
    assert.ok(text(m).includes('有新版 0.3.19'))
    await m.trigger(btn, 'click')
    await m.trigger(m.container.querySelector('.m-group .m-buddy'), 'click')
    assert.deepEqual(m.emitted('device-update'), [[]])
    assert.deepEqual(m.emitted('buddy'), [[fid('Q', '甲')]])
  } finally { m.unmount() }
})

test('#3494 窄版本機（自己這台）詳情：電腦才有的額度讀取器與「允許別台設備替這台切換帳號」仍在，指紋照原本放在連線安全', async () => {
  const quota = { grokInstalled: false, grok: false, agy: false, extra: false, extraDirs: [], extraRefresh: false, confirm: '', busy: false, minimaxSupported: false, minimax: [], msg: '', status: {} }
  const m = mountComponent(SettingsPanel, { st: { devices: devices(), accounts: { allowSwitch: true, msg: '' }, quotaReaders: quota, known: { ...known, ownFp: '00112233445566778899aabbccddeeff' }, version: '1' }, meAv: '', ...narrowPanelProps(acctPage('H'), {}), avatarOf: () => '' })
  try {
    await settle(m)
    assert.ok(m.container.querySelector('.m-dv-node'))
    assert.ok(m.container.querySelector('.dv-qread'), '額度讀取器還在')
    assert.ok(m.container.querySelector('.dv-safety [role="switch"][aria-label="允許別台設備替這台切換帳號"]'), '允許別台設備替這台切換帳號還在（#2718 已換開關）')
    assert.ok(m.container.querySelector('.dv-safety .pair-fp'), '本機的指紋在連線安全裡')
  } finally { m.unmount() }
})

const treeOf = (list, platform = 'windows', status = 'online') => withDeviceBuddies(buildDeviceTree({
  friends: list, nodeOrder: ['H', 'Q'], selfNode: 'H', now: NOW, version: '0.3.19',
  machines: { H: { platform: 'windows' }, Q: { platform } },
  asn: status === 'online' ? { Q: [{ version: '0.3.17', status: 'online' }] } : {},
  nodeFacts: { Q: { createdMs: NOW - 86_400_000, seenMs: NOW } },
}), { friends: list, selfNode: 'H' })
const mountTree = (dev, list, extraSt = {}, platform, status) => mountComponent(SettingsPanel, { st: { devices: treeOf(list, platform, status), accounts: {}, known, version: '1', ...extraSt }, meAv: '', ...narrowPanelProps(acctPage(dev), {}) })
const buttonOf = (root, label) => [...root.querySelectorAll('button')].find(b => b.textContent.trim() === label)

test('#3494 窄版改名：輸入框有名稱與說明、儲存與取消鈕有字；改名失敗的原因畫在詳情上，不吞掉', async () => {
  const m = mountTree('Q', friends, { known: { ...known, renameError: '這個名字已經有別台在用' } })
  try {
    await settle(m)
    const fail = [...m.container.querySelectorAll('.m-dv-info .m-err')].find(e => e.textContent.includes('這個名字已經有別台在用'))
    assert.ok(fail, '失敗原因要看得到')
    assert.equal(fail.getAttribute('role'), 'alert')
    await m.trigger(buttonOf(m.container, '改名'), 'click')
    await settle(m)
    const form = m.container.querySelector('.m-known-edit')
    assert.ok(form, '按改名會出現輸入框')
    assert.equal(form.querySelector('input').getAttribute('aria-label'), '這台設備的名字')
    assert.ok(form.textContent.includes('所有設備都會顯示這個名字'))
    assert.deepEqual([...form.querySelectorAll('button')].map(b => b.textContent.trim()), ['儲存', '取消'])
  } finally { m.unmount() }
})

test('#3494 窄版永久移除：按下去出現確認，確認才送出移除，取消就收起來', async () => {
  const offline = [friend('Q', '甲', { status: 'offline' }), friend('H', '本機的')]
  const title = treeOf(offline, 'windows', 'offline').find(d => d.key === 'Q').identity.title
  const m = mountTree('Q', offline, {}, 'windows', 'offline')
  try {
    await settle(m)
    const remove = buttonOf(m.container, DEVICE_TEXT.remove)
    assert.ok(remove && !remove.disabled, '離線的別台可以移除')
    await m.trigger(remove, 'click')
    await settle(m)
    const ask = m.container.querySelector('.asn-confirm')
    assert.ok(ask, '要出現確認框')
    assert.ok(ask.textContent.includes(DEVICE_TEXT.confirmRemove(title)))
    await m.trigger(buttonOf(ask, DEVICE_TEXT.cancel), 'click')
    await settle(m)
    assert.ok(!m.container.querySelector('.asn-confirm'), '取消就收起來')
    assert.deepEqual((m.emitted('act') ?? []).filter(a => a[0] === 'device-remove'), [])
    await m.trigger(buttonOf(m.container, DEVICE_TEXT.remove), 'click')
    await settle(m)
    await m.trigger(buttonOf(m.container.querySelector('.asn-confirm'), DEVICE_TEXT.removeYes), 'click')
    assert.deepEqual((m.emitted('act') ?? []).filter(a => a[0] === 'device-remove'), [['device-remove', 'Q']])
  } finally { m.unmount() }
})

test('#3494 窄版手機設備沒有授權分頁也沒有工作管理員時，不多畫一列只有「詳情」的分頁列', async () => {
  const phoneFriends = [friend('Q', '甲', { kind: 'claude' }), friend('H', '本機的')]
  const phone = mountTree('Q', phoneFriends, {}, 'android')
  const computer = mountTree('Q', friends)
  try {
    await settle(phone)
    await settle(computer)
    assert.ok(phone.container.querySelector('.m-dv-node'))
    assert.ok(!phone.container.querySelector('.dv-tabs'), '手機沒有授權分頁，不畫分頁列')
    assert.ok(computer.container.querySelector('.dv-tabs .dv-auth-tab'), '電腦有授權分頁，照樣畫')
  } finally { phone.unmount(); computer.unmount() }
})

test('#3494 窄版設備詳情只有在第 4 格正看著那一台時才算在畫面上；離開第 4 格或拉寬回並排就不再查遠端更新', () => {
  const panel = { catKey: 'devices', dev: 'Q' }
  assert.equal(narrowDeviceOnScreen(true, panel), true)
  assert.equal(narrowDeviceOnScreen(false, panel), false)
  assert.equal(narrowDeviceOnScreen(true, { catKey: 'devices', dev: '' }), false)
  assert.equal(narrowDeviceOnScreen(true, { catKey: 'cloud', dev: 'Q' }), false)
  assert.equal(narrowDeviceOnScreen(true, null), false)
})

test('#3494 名單頁把窄版設備詳情接到手機同一套：版本與更新鈕、夥伴頭像與點夥伴、第 4 格寫設備名', () => {
  const read = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8')
  const html = read('pages/list/list.html')
  assert.match(html, /<settings-panel v-if="narrowSet\.panel"[^>]*:device-update="narrowDevice\.devUpdate"[^>]*:avatar-of="avOf"[^>]*@device-update="narrowDevice\.pressDevUpdate"[^>]*@buddy="narrowDevice\.openBuddy">/, '窄版的設定面板要接版本區、頭像、更新鈕與點夥伴')
  const js = read('pages/list/list.js')
  assert.match(js, /const narrowDevice = useDevicePane\(\{ panel: computed\(\(\) => narrowSet\.panel\), viewing: fourthViewing, deviceTree, openChat, rel: releases, loadRel: reloadReleases \}\)/)
  assert.match(read('lib/device/use-device-pane.mjs'), /const onScreen = computed\(\(\) => narrowDeviceOnScreen\(viewing\.value, panel\.value\)\)/, '離開第 4 格就不再查遠端更新')
  assert.match(js, /narrowDevice,/, '要交給範本')
  assert.match(read('lib/device/use-device-pane.mjs'), /visibility = pageVisibility \}\) \{[\s\S]*useDeviceUpdate\(\{[^}]*visibility \}\)/, '窄版的版本區要看得到畫面有沒有在前景')
  assert.match(read('pages/m/m.js'), /useDeviceUpdate\(\{[^}]*visibility: pageVisibility \}\)/, '手機的版本區也一樣')
  const voice = read('pages/list/use-devices-voice.mjs')
  assert.match(voice, /const fourthHead = computed\(\(\) => narrowPageHead\(narrowFourthSt\.fourth\?\.page, \{ devices: deviceTree\.value, hiddenTag: DEVICE_TEXT\.hiddenTag \}\)\)/, '看某一台時，標頭要帶設備清單與「已隱藏」的字')
  assert.match(js, /narrowFourth, fourthHead,/, '標頭要交給範本')
  assert.match(html, /<asn-phone-head v-if="fourthHead" chat back @back="fourthBack"><asn-page-head :head="fourthHead"><\/asn-page-head><\/asn-phone-head>/, '返回鈕旁畫設備名與狀態標籤，跟手機標題列同一個元件')
  assert.match(js, /app\.component\('asn-page-head', AsnPageHead\)/, '名單頁要註冊頁頭元件')
  assert.match(read('pages/m/m.html'), /<asn-page-head :head="acctHead"><\/asn-page-head>/, '手機標題列也走同一個元件')
  assert.match(read('pages/m/m.js'), /app\.component\('asn-page-head', AsnPageHead\)/, '手機頁要註冊頁頭元件')
})

test('#3494 窄版別台的詳情不重複畫指紋：連線安全那張卡只給本機', async () => {
  const m = mount('Q', { avatarOf: () => '' })
  try {
    await settle(m)
    assert.equal(m.container.querySelectorAll('.pair-fp').length, 0)
    assert.equal(m.container.querySelectorAll('.m-dv-fp').length, 1)
  } finally { m.unmount() }
})
