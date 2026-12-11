import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SettingsPanel, SETTING_OPS } from '../../ui/lib/settings/settings-panel.mjs'
import { INSTALL_TEXT, createAgentInstall, installPanelProps, installView } from '../../ui/lib/launch/agent-install.mjs'
import { AGENT_INSTALL_UI } from '../../ui/lib/core/flags.mjs'
import { isRegistered, settingNeeds } from '../../ui/lib/settings/setting-needs.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PLAN = '將在這台電腦安裝官方的 Claude Code。'
const ACCT = { list: [], current: null, busy: false, msg: '', allowSwitch: true }

function make({ signedIn = true } = {}) {
  const invoke = async cmd => (cmd === 'agent_setup_plan' ? PLAN : cmd === 'agent_setup_remote_allow_get' ? false : null)
  return createAgentInstall({ invoke, reactive: o => o, signedIn: async () => signedIn })
}
const mountWith = (install, props = {}) => mountComponent(SettingsPanel, { st: { devices: [], accounts: ACCT, install }, meAv: '', catKey: 'devices', installUi: true, ...props })
const text = m => m.container.textContent
const btn = (m, label) => m.findByText(label)

test('旗標仍是關，五個新操作進了元件的操作清單', () => {
  assert.equal(AGENT_INSTALL_UI, false)
  for (const op of ['install-yes', 'install-no', 'install-close', 'install-cancel', 'install-terminal']) assert.ok(SETTING_OPS.includes(op), op)
})

test('面板原始碼讀 st.install 並用共用元件 asn-account-action 畫', () => {
  const panel = read('ui/lib/settings/settings-panel.mjs')
  assert.match(panel, /installPanelProps\(props\.st\.install\)/)
  assert.equal((panel.match(/<asn-account-action[\s>]/g) ?? []).length, 2)
  for (const op of ['install-yes', 'install-no', 'install-close', 'install-cancel', 'install-terminal']) assert.ok(panel.includes(`act('${op}'`), op)
})

test('閒置又沒有訊息：什麼都不畫', async () => {
  const m = mountWith(installView(make().state))
  assertNoEl(m, '.dv-installbox')
  m.unmount()
})

test('確認階段（電腦寬版）：畫出標題、方案、確認與先不要，按下去送對的操作', async () => {
  const ui = make()
  await ui.ask()
  const m = mountWith(installView(ui.state))
  assert.ok(m.find('.dv-installbox'))
  assert.ok(m.find('.dv-confirm'))
  assert.ok(text(m).includes(INSTALL_TEXT.confirmTitle))
  assert.ok(text(m).includes(PLAN))
  await m.trigger(btn(m, INSTALL_TEXT.confirmYes), 'click')
  await m.trigger(btn(m, INSTALL_TEXT.confirmNo), 'click')
  assert.deepEqual(m.emitted('act').map(a => a[0]), ['install-yes', 'install-no'])
  assert.ok(!btn(m, INSTALL_TEXT.cancel))
  m.unmount()
})

test('確認階段（窄版）也看得到確認窗', async () => {
  const ui = make()
  await ui.ask()
  const m = mountWith(installView(ui.state), { layout: 'stack' })
  assert.ok(m.find('.m-dv-confirm'))
  assert.ok(text(m).includes(INSTALL_TEXT.confirmTitle))
  assert.ok(btn(m, INSTALL_TEXT.confirmYes))
  await m.trigger(btn(m, INSTALL_TEXT.confirmYes), 'click')
  assert.equal(m.emitted('act')[0][0], 'install-yes')
  m.unmount()
})

test('進行中：畫進度與補充說明；可取消時才有取消鈕，按了送 install-cancel', async () => {
  const ui = make()
  await ui.ask(); await ui.confirm()
  ui.onEvent({ phase: 'installing', text: '正在下載並驗證 Claude Code' })
  const v = installView(ui.state)
  assert.equal(v.stage, 'running')
  const m = mountWith(v)
  assert.ok(m.find('.dv-prog'))
  assert.ok(text(m).includes('正在下載並驗證 Claude Code'))
  assert.ok(text(m).includes(INSTALL_TEXT.progressNote))
  if (v.canCancel) {
    await m.trigger(btn(m, INSTALL_TEXT.cancel), 'click')
    assert.equal(m.emitted('act')[0][0], 'install-cancel')
  }
  m.unmount()
  const noCancel = mountWith({ ...v, canCancel: false })
  assert.ok(!btn(noCancel, INSTALL_TEXT.cancel))
  noCancel.unmount()
  const canCancel = mountWith({ ...v, canCancel: true })
  assert.ok(btn(canCancel, INSTALL_TEXT.cancel))
  canCancel.unmount()
})

test('完成：畫結果與關閉鈕，按關閉送 install-close；終端機結果多一顆開啟終端機', async () => {
  const ui = make()
  await ui.ask(); await ui.confirm()
  ui.onEvent({ phase: 'done', text: '完成', ok: true })
  const v = installView(ui.state)
  assert.equal(v.stage, 'done')
  const m = mountWith(v)
  assert.ok(text(m).includes(v.title))
  assert.ok(!btn(m, INSTALL_TEXT.openTerminal))
  await m.trigger(btn(m, INSTALL_TEXT.close), 'click')
  assert.equal(m.emitted('act')[0][0], 'install-close')
  m.unmount()
  const t = mountWith({ ...v, kind: 'terminal', terminal: true })
  assert.ok(btn(t, INSTALL_TEXT.openTerminal))
  await t.trigger(btn(t, INSTALL_TEXT.openTerminal), 'click')
  assert.equal(t.emitted('act')[0][0], 'install-terminal')
  t.unmount()
})

test('沒登入 ASN 帳號按安裝：訊息顯示在畫面上，不靜默失敗', async () => {
  const ui = make({ signedIn: false })
  await ui.ask()
  const v = installView(ui.state)
  assert.equal(v.stage, 'idle')
  const m = mountWith(v)
  assert.ok(text(m).includes(INSTALL_TEXT.needLogin))
  assertNoEl(m, '.dv-confirm')
  m.unmount()
})

test('旗標關（預設）：開終端機失敗留下的訊息、確認階段，設備頁都不出現安裝區塊', async () => {
  const ui = make()
  await ui.ask()
  const confirmView = installView(ui.state)
  assert.equal(confirmView.stage, 'confirm')
  const idleMsg = { ...installView(make().state), msg: INSTALL_TEXT.needLogin }
  for (const v of [confirmView, idleMsg]) {
    const m = mountWith(v, { installUi: AGENT_INSTALL_UI })
    assertNoEl(m, '.dv-installbox')
    assertNoEl(m, '.dv-installbox .asn-status.k-fail')
    assertNoEl(m, '.dv-confirm')
    m.unmount()
  }
})

test('旗標開：只有訊息、確認階段都會畫出安裝區塊', async () => {
  const ui = make()
  await ui.ask()
  const withMsg = mountWith({ ...installView(make().state), msg: INSTALL_TEXT.needLogin }, { installUi: true })
  assert.ok(withMsg.find('.dv-installbox .asn-status.k-fail'))
  assert.ok(text(withMsg).includes(INSTALL_TEXT.needLogin))
  withMsg.unmount()
  const confirm = mountWith(installView(ui.state), { installUi: true })
  assert.ok(confirm.find('.dv-installbox'))
  confirm.unmount()
})

test('setting-needs 登記了五個安裝操作，拿掉會紅', () => {
  for (const op of ['install-yes', 'install-no', 'install-close', 'install-cancel', 'install-terminal']) {
    assert.ok(isRegistered(op), `${op} 要登記`)
    assert.deepEqual(settingNeeds(op), ['hostAgents'], `${op} 需要電腦能力`)
  }
})

test('installPanelProps：沒資料或閒置無訊息是 null；成功種類才算 ok', () => {
  assert.equal(installPanelProps(null), null)
  assert.equal(installPanelProps({ stage: 'idle', msg: '' }), null)
  assert.equal(installPanelProps({ stage: 'done', kind: 'failed', title: 't', lines: [] }).ok, false)
  assert.equal(installPanelProps({ stage: 'done', kind: 'kept', title: 't', lines: [] }).ok, true)
})
