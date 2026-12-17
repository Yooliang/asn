import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { withDeviceBuddies } from '../../ui/lib/device/device-buddies.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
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
const mountPhone = (st, dev = 'Q') => mountComponent(SettingsPanel, { st: { devices: devices(), accounts: {}, version: '1', ...st }, meAv: '', ...narrowPanelProps(acctPage(dev), {}) })

test('#4851 窄版手機拿不到認得的電腦（known 是空）時，改名失敗的原因照樣畫在詳情上', async () => {
  const m = mountPhone({ known: null, renameError: '這個名字已經有別台在用', renameNode: 'Q' })
  try {
    await settle(m)
    const fail = [...m.container.querySelectorAll('.m-dv-info .asn-status')].find(e => e.textContent.includes('這個名字已經有別台在用'))
    assert.ok(fail, '手機上改名失敗要看得到原因')
    assert.equal(fail.getAttribute('role'), 'status')
  } finally { m.unmount() }
})

test('#4851 A 台改名失敗的原因只畫在 A 台，開本機（B 台）詳情看不到', async () => {
  const m = mountPhone({ known: null, renameError: '這個名字已經有別台在用', renameNode: 'Q' }, 'H')
  try {
    await settle(m)
    assert.ok(!m.container.textContent.includes('這個名字已經有別台在用'), '別台的失敗原因不能畫在這一台')
  } finally { m.unmount() }
})

test('#4851 失敗原因還在時按返回列表，會通知樞紐清掉，重開詳情不殘留', async () => {
  const m = mountComponent(SettingsPanel, { st: { devices: devices(), accounts: {}, version: '1', known: null, renameError: '這個名字已經有別台在用', renameNode: 'Q' }, meAv: '', catKey: 'devices', dev: 'Q' })
  try {
    await settle(m)
    const back = m.container.querySelector('.dv-dev-h .dv-back')
    assert.ok(back, '要有返回鈕')
    await m.trigger(back, 'click'); await settle(m)
    assert.ok(m.emitted('act').some(a => a[0] === 'device-rename-clear'))
  } finally { m.unmount() }
})

test('#4851 沒有改名失敗時，窄版詳情不多畫失敗那一行', async () => {
  const m = mountPhone({ known: null, renameError: '', renameNode: '' })
  try {
    await settle(m)
    assert.ok(![...m.container.querySelectorAll('.m-dv-info .asn-status')].some(e => e.textContent.includes('名字')))
  } finally { m.unmount() }
})

test('#4851 樞紐把改名失敗的原因交給設定面板，不靠認得的電腦那份（手機沒有）', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8')
  assert.match(src, /renameError: known\.renameError, renameNode: renameNode\.value,\s*\n\s*known: known\.shown/)
  assert.match(src, /case 'device-rename': if \(value\?\.node\) \{ renameNode\.value = value\.node/)
})

test('#4851 renameNode 要在 settingsState 之前宣告（先算一次時讀到還沒宣告的變數整頁會壞）', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8')
  const decl = src.indexOf("const renameNode = ref('')")
  assert.ok(decl > 0)
  assert.ok(decl < src.indexOf('const settingsState = computed('), '宣告要在 settingsState 之前')
  assert.ok(decl < src.indexOf('watch(settingsState,'), '宣告要在 watch(settingsState 之前')
})
