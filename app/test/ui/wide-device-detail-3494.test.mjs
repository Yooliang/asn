import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { AsnDeviceDetail } from '../../ui/parts/device-detail.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { withDeviceBuddies } from '../../ui/lib/device/device-buddies.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { DEVICE_DETAIL_TEXT, DEVICE_TEXT } from '../../ui/lib/device/device-order.mjs'
import { wideDeviceKept, wideDeviceOnScreen } from '../../ui/lib/settings/wide-device.mjs'
import { platformIcon } from '../../ui/lib/device/device-identity.mjs'
import { fid } from '../fake-relay.mjs'

const NOW = Date.parse('2026-12-01T12:00:00+08:00')
const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const friend = (node, name, o = {}) => ({ id: fid(node, name), node, agent: name, nick: name, status: 'online', kind: 'claude', lastAt: 0, ...o })
const friends = [friend('Q', '甲', { lastAt: 3 }), friend('Q', '乙', { lastAt: 2 }), friend('H', '本機的')]
const tree = (list = friends, status = 'online') => withDeviceBuddies(buildDeviceTree({
  friends: list, nodeOrder: ['H', 'Q'], selfNode: 'H', now: NOW, version: '0.3.19',
  machines: { H: { platform: 'windows' }, Q: { platform: 'windows' } },
  asn: status === 'online' ? { Q: [{ version: '0.3.17', status: 'online' }] } : {},
  nodeFacts: { Q: { createdMs: NOW - 86_400_000, seenMs: NOW } },
}), { friends: list, selfNode: 'H' })
const known = { peers: [{ node: 'Q', label: 'Q', fingerprint: 'aabbccddeeff00112233445566778899', firstSeenMs: Date.parse('2026-11-09T12:00:00+08:00'), loginOk: false }], ownFp: '00112233445566778899aabbccddeeff' }
const quota = { grokInstalled: false, grok: false, agy: false, extra: false, extraDirs: [], extraRefresh: false, confirm: '', busy: false, minimaxSupported: false, minimax: [], msg: '', status: {} }
const wide = (dev, extra = {}, st = {}) => mountComponent(SettingsPanel, { st: { devices: tree(), accounts: { allowSwitch: true, msg: '' }, quotaReaders: quota, known, version: '1', ...st }, catKey: 'devices', meAv: '', dev, deviceStack: true, avatarOf: () => '', ...extra })
const text = m => m.container.textContent.replace(/\s+/g, ' ')
const buttonOf = (root, label) => [...root.querySelectorAll('button')].find(b => b.textContent.trim() === label)

test('#3494 寬版的別台設備詳情＝手機那一頁：舊的「這台是哪一台」「要處理這台設備」兩張卡沒了，內容都在新頁上', async () => {
  const m = wide('Q', { deviceUpdate: { line: '有新版 0.3.19', button: { label: '更新', disabled: false, state: '' } } })
  try {
    await settle(m)
    const root = m.container
    assert.ok(root.querySelector('.m-dv-node'))
    assert.ok(!root.querySelector('.dv-dev') && !root.querySelector('.dvid-actions') && !root.querySelector('.dv-cards'))
    assert.ok(!text(m).includes('這台是哪一台') && !text(m).includes('要處理這台設備'))
    assert.equal(root.querySelector('.m-dv-logo svg path').getAttribute('d'), platformIcon({ platform: 'windows' })[0][1].d)
    assert.equal(root.querySelector('.dvid-platform').textContent, 'Windows')
    assert.match(root.querySelector('.dvid-first').textContent, /^第一次見到 2026\/11\/0[89]$/)
    assert.ok(text(m).includes('0.3.17') && text(m).includes('有新版 0.3.19'))
    assert.deepEqual([...root.querySelectorAll('.m-group .m-buddy .b-nick')].map(e => e.textContent), ['甲', '乙'])
    assert.ok(text(m).includes(DEVICE_DETAIL_TEXT.buddies(2)))
    assert.ok(text(m).includes('aabb ccdd eeff'), '別台的指紋在頁面的指紋區')
    assert.ok(buttonOf(root, '改名') && buttonOf(root, DEVICE_TEXT.remove))
  } finally { m.unmount() }
})

test('#3494 寬版詳情的頁頭：返回鈕＋設備名＋狀態標籤，跟手機標題列同一個算法；按返回回設備列表', async () => {
  const m = wide('Q')
  try {
    await settle(m)
    const head = m.container.querySelector('.m-dv-node > .dv-dev-h')
    assert.ok(head, '頁頭是詳情的第一塊')
    assert.equal(head.querySelector('.dv-back').getAttribute('aria-label'), DEVICE_TEXT.back)
    assert.equal(head.querySelector('.m-head-tx .m-title').textContent, tree().find(d => d.key === 'Q').identity.title)
    assert.deepEqual([...head.querySelectorAll('.m-dv-tag')].map(e => e.textContent), ['在線'])
    await m.trigger(head.querySelector('.dv-back'), 'click')
    await settle(m)
    assert.deepEqual(m.emitted('dev').at(-1), [''], '回到列表：發 dev 空字串給名單頁')
    assert.ok(!m.container.querySelector('.m-dv-node'))
  } finally { m.unmount() }
})

test('#3494 寬版改名與永久移除沿用窄版同一套介面：同一個輸入框、同一個確認框，沒有第二套', async () => {
  const offline = [friend('Q', '甲', { status: 'offline' }), friend('H', '本機的')]
  const m = wide('Q', {}, { devices: tree(offline, 'offline') })
  try {
    await settle(m)
    await m.trigger(buttonOf(m.container, '改名'), 'click')
    await settle(m)
    const form = m.container.querySelector('.m-known-edit')
    assert.ok(form && !m.container.querySelector('.dv-rename'))
    assert.deepEqual([...form.querySelectorAll('button')].map(b => b.textContent.trim()), ['取消', '儲存'])
    await m.trigger(buttonOf(m.container, '取消'), 'click')
    await settle(m)
    const remove = buttonOf(m.container, DEVICE_TEXT.remove)
    assert.ok(remove && !remove.disabled)
    await m.trigger(remove, 'click')
    await settle(m)
    const ask = m.container.querySelector('.asn-confirm')
    assert.ok(ask && ask.textContent.includes(DEVICE_TEXT.removeYes))
    await m.trigger(buttonOf(ask, DEVICE_TEXT.cancel), 'click')
    await settle(m)
    assert.ok(!m.container.querySelector('.asn-confirm'))
  } finally { m.unmount() }
})

test('#3494 寬版的在線別台：不能移除，原因改成「？」提示（舊版是卡裡的小字）', async () => {
  const m = wide('Q')
  try {
    await settle(m)
    const remove = buttonOf(m.container, DEVICE_TEXT.remove)
    assert.ok(remove.disabled)
    assert.ok(m.container.querySelector('.m-dv-actions .asn-help'), '離線後才能移除的說明在「？」裡')
    assert.ok(!m.container.querySelector('.asn-note'))
  } finally { m.unmount() }
})

test('#3494 寬版的本機（自己這台）詳情：額度讀取器、允許別台設備替你的電腦切換帳號、自己的指紋、工作管理員分頁都還在', async () => {
  const m = wide('H', {}, { taskMgr: { rows: [], tree: [], known: [], busy: false, loaded: true, empty: true, error: '', dupBanner: '', note: '', wakeNote: '', confirm: null } })
  try {
    await settle(m)
    const root = m.container
    assert.ok(root.querySelector('.m-dv-node > .dv-dev-h'))
    assert.ok(root.querySelector('.dv-qread'))
    assert.ok(root.querySelector('.dv-safety [role="switch"][aria-label="允許別台設備替你的電腦切換帳號"]'))
    assert.ok(root.querySelector('.dv-safety .pair-fp'))
    assert.ok(root.querySelector('.dv-tabs .dv-tasks'), '工作管理員分頁')
    assert.ok(!root.querySelector('.dvid-actions'))
  } finally { m.unmount() }
})

test('#3494 不傳 device-stack 仍是舊版面；窄版（stack）頁頭在殼裡，詳情不再畫第二個', async () => {
  const old = mountComponent(SettingsPanel, { st: { devices: tree(), accounts: {}, known, version: '1' }, catKey: 'devices', meAv: '', dev: 'Q' })
  try {
    await settle(old)
    assert.ok(old.container.querySelector('.dv-dev') && !old.container.querySelector('.m-dv-node'))
  } finally { old.unmount() }
  const narrow = mountComponent(SettingsPanel, { st: { devices: tree(), accounts: {}, known, version: '1' }, meAv: '', ...narrowPanelProps(acctPage('Q'), {}), avatarOf: () => '' })
  try {
    await settle(narrow)
    assert.ok(narrow.container.querySelector('.m-dv-node') && !narrow.container.querySelector('.dv-dev-h'))
  } finally { narrow.unmount() }
  const bare = mountComponent(AsnDeviceDetail, { layout: 'stack', dev: tree().find(d => d.key === 'Q') })
  try {
    assert.ok(!bare.container.querySelector('.dv-dev-h'), '沒傳 head 就不畫頁頭')
  } finally { bare.unmount() }
})

test('#3494 寬版什麼時候算在看設備詳情：只有寬版、在聊天區、設定分頁是目前分頁、類別是設備、而且選了一台', () => {
  const on = { paneOnly: '', view: 'chat', active: 'panel:setting', tabId: 'panel:setting', cat: 'devices', dev: 'Q' }
  assert.equal(wideDeviceOnScreen(on), true)
  for (const off of [{ paneOnly: 'list' }, { paneOnly: 'chat' }, { view: 'list' }, { active: 'someone' }, { cat: 'accounts' }, { dev: '' }]) {
    assert.equal(wideDeviceOnScreen({ ...on, ...off }), false, JSON.stringify(off))
  }
})

test('#3494 寬版選的那台還算不算數：設定分頁還開著、類別是設備、那台還在名單裡，三個缺一就不算', () => {
  const keep = { tabs: ['a', 'panel:setting'], tabId: 'panel:setting', cat: 'devices', dev: 'Q', devices: [{ key: 'H' }, { key: 'Q' }] }
  assert.equal(wideDeviceKept(keep), true)
  for (const gone of [{ tabs: ['a'] }, { cat: 'look' }, { devices: [{ key: 'H' }] }, { devices: [] }]) {
    assert.equal(wideDeviceKept({ ...keep, ...gone }), false, JSON.stringify(gone))
  }
})

test('#3494 寬版接線：名單頁把詳情接到共用的更新與夥伴出口，樣式只在看詳情時載入', () => {
  const html = read('pages/list/list.html'), js = read('pages/list/list.js')
  assert.match(html, /<settings-panel :title="panelTitle\(k, ui\.panel\[k\]\)"[^>]*device-stack :dev="wideDev" @dev="wideDev = \$event" :device-update="wideDevice\.devUpdate" :avatar-of="avOf" @device-update="wideDevice\.pressDevUpdate" @buddy="wideDevice\.openBuddy"/)
  assert.equal((html.match(/<settings-panel /g) || []).length, 2)
  assert.match(js, /const wideDevice = useDevicePane\(\{ panel: computed\(\(\) => \(\{ catKey: 'devices', dev: wideDev\.value \}\)\), viewing: wideDeviceShown, deviceTree, openChat, rel: releases, feed: updateFeed, loadRel: reloadReleases, playView: phonePlay\.view, openPlay: phonePlay\.open, remote: remoteFlow \}\)/)
  assert.match(js, /deviceCss: \(\) => isPhone \|\| wideDeviceShown\.value \|\| wideMeShown\.value,/)
  assert.match(js, /const \{ dev: wideDev, shown: wideDeviceShown, me: wideMeShown \} = useWideDevice\(\{ ui, paneOnly, view, deviceTree: computed\(\(\) => withCloudKeys\(deviceTree\.value, cloudClaim\)\), tabId: panelTabId\('setting'\), catOf: \(\) => normalizeCatKey\(ui\.panel\.setting\) \}\)/)
  assert.match(read('pages/list/use-wide-device.mjs'), /watch\(\(\) => dev\.value !== '' && !kept\.value, stale => \{ if \(stale\) dev\.value = '' \}, \{ flush: 'sync' \}\)/, '分頁關了、類別換了、那台不在名單了，選的那台都要清掉')
  assert.match(read('pages/list/use-narrow-chat.mjs'), /watch\(\(\) => \[on\.value \|\| extraPhoneCss\(\), deviceCss\(\)\], \(\[whole, device\]\) => setNarrowPhoneCss\(whole, undefined, device\)/)
  assert.match(html, /<link id="narrow-phone-css" rel="stylesheet" href="..\/..\/themes\/base\/mobile\.css" media="not all">\n<link id="narrow-phone-page-css" rel="stylesheet" href="..\/..\/themes\/base\/mobile-page\.css" media="not all">/)
  assert.match(read('lib/settings/settings-panel.mjs'), /<asn-device-detail v-else :layout="detailLayout" :head="deviceHead"/)
})

test('#3494 頁面層級的手機規則（html、body 背景與高度、#splash）只在 mobile-page.css：寬版借用 mobile.css 時不會被它改到整個視窗', () => {
  const body = read('themes/base/mobile.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const page = read('themes/base/mobile-page.css')
  assert.doesNotMatch(body, /(^|\})\s*(html\b|body\.m-body|#splash)/, 'mobile.css 不能有 html、body.m-body、#splash 開頭的規則')
  assert.doesNotMatch(body, /,\s*body\.m-body\s*\{/)
  assert.match(page, /^html,body\.m-body\{height:100%/)
  assert.match(page, /#splash\{height:100dvh\}/)
  assert.ok(page.split('\n').filter(Boolean).every(l => /^(html|body\.m-body|#splash)\b/.test(l)), 'mobile-page.css 只放頁面層級的規則')
  const m = read('pages/list/list.html')
  assert.ok(m.indexOf('themes/base/mobile.css') > 0 && m.indexOf('themes/base/mobile.css') < m.indexOf('themes/base/mobile-page.css'), '窄版緊接在 mobile.css 後面載入頁面層級規則，先後不變')
})
