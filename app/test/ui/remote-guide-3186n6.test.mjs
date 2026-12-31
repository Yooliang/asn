import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { withDeviceBuddies } from '../../ui/lib/device/device-buddies.mjs'
import { guideDevice, remoteGuideRows } from '../../ui/lib/device/remote-guide.mjs'
import { GUIDE_TEXT, saveGuideHidden } from '../../ui/lib/device/new-computer-guide.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { SETUP_TEXT } from '../../ui/lib/mobile/mobile-setup.mjs'
import { LOGIN_TEXT, VENDORS } from '../../ui/lib/mobile/mobile-device-login.mjs'
import { DESK_RELOGIN_TEXT } from '../../ui/lib/account/relogin-flow.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const S = 'aaaaaaaa-0000-4000-8000-000000000001'
const W = 'bbbbbbbb-0000-4000-8000-000000000002'
const NOW = Date.parse('2026-10-30T10:00:00Z')
const CLAUDE = { [W]: { profiles: [{ id: 'claude' }], detected: true } }
const CODEX = { [W]: { profiles: [{ id: 'codex' }], detected: true } }
const SIGNED = [{ vendor: 'claude', email: 'a@x.test', current: true }]
const WINDOW = { node: W, device: '工作機', agent: 'w1', engine: 'claude', status: 'online', kind: null, partnerId: 'dddddddd-0000-4000-8000-0000000000aa', id: `${W}/w1`, nick: 'w1' }

function card({ accounts = SIGNED, launchers = CLAUDE, friends = [], machines = {} } = {}) {
  const tree = buildDeviceTree({
    friends, nodeOrder: [S, W], selfNode: S, now: NOW, asn: { [W]: [{ status: 'online', version: '1.0.0' }] }, launchers, machines,
    reports: { [W]: { error: '', asnOnline: true, reportedAt: '2026-10-30T09:59:00Z', accounts } }, self: {},
  })
  return withDeviceBuddies(tree, { friends, selfNode: S }).find(d => d.key === W)
}

const flowStub = (over = {}) => {
  const calls = []
  return {
    calls,
    setup: { st: { node: '', stage: 'idle', ok: false, ...over }, ask: node => calls.push(['setup', node]) },
    login: { st: { node: '', vendor: '', stage: 'idle' }, ask: (node, vendor) => calls.push(['login', node, vendor]), reset() {}, close() {} },
    leave() {}, LOGIN_TEXT, LOGIN_VENDORS: VENDORS, SETUP_TEXT,
  }
}

function mount(dev, props = {}, st = {}) {
  saveGuideHidden(false)
  const flow = flowStub(props.setupSt)
  const m = mountComponent(SettingsPanel, { st: { devices: [dev], ...st }, meAv: '', catKey: 'devices', dev: W, phone: true, layout: 'stack', remoteCli: flow, ...props })
  return { m, flow }
}
const press = async (m, selector) => { m.find(selector).dispatchEvent(new m.window.Event('click', { bubbles: true })); await m.nextTick() }
const acts = m => m.emitted('act') ?? []

test('#3186 n6 手機看別台電腦、那台還沒有夥伴視窗：出現引導卡，按「開一個視窗」帶著那台和那一家', async () => {
  const { m } = mount(card())
  try {
    await m.nextTick()
    assert.ok(m.find('.ng-card'), '引導卡')
    await press(m, '.ng-row[data-vendor="claude"] .ng-btn')
    assert.deepEqual(m.emitted('launch'), [[{ node: W, vendor: 'claude' }]])
  } finally { m.unmount() }
})

test('#3186 n6 「先不用」收起來，剩一行「顯示新手引導」，按了再出現', async () => {
  const { m } = mount(card())
  try {
    await m.nextTick()
    await press(m, '.ng-hide')
    assertNoEl(m, '.ng-card')
    assert.equal(m.find('.ng-reshow').textContent.trim(), GUIDE_TEXT.show)
    await press(m, '.ng-reshow')
    assert.ok(m.find('.ng-card'))
  } finally { m.unmount(); saveGuideHidden(false) }
})

test('#3186 n6 那台已經有夥伴視窗、電腦版（沒有遠端流程）、清單還讀不到：都不出現', async () => {
  for (const [name, dev, props, st] of [
    ['有視窗', card({ friends: [WINDOW] }), {}, {}],
    ['電腦版', card(), { remoteCli: null, phone: false }, {}],
    ['清單讀不到', card(), {}, { rosterUnread: true }],
  ]) {
    const { m } = mount(dev, props, st)
    try {
      await m.nextTick()
      assertNoEl(m, '.ng-card', name)
      assertNoEl(m, '.ng-reshow', name)
    } finally { m.unmount() }
  }
})

test('#3186 n6 只給別台、在線的電腦：本機、手機、雲端代理、離線都不算', () => {
  const dev = card()
  assert.equal(guideDevice(dev), dev)
  for (const over of [{ self: true }, { phone: true }, { cloud: true }, { online: false }]) assert.equal(guideDevice({ ...dev, ...over }), null, JSON.stringify(over))
})

test('#3186 n6 Codex 沒登入：按「登入」走手機替那台登入的流程', async () => {
  const { m, flow } = mount(card({ accounts: [], launchers: CODEX }))
  try {
    await m.nextTick()
    await press(m, '.ng-row[data-vendor="codex"] .ng-btn')
    assert.deepEqual(flow.calls, [['login', W, 'codex']])
  } finally { m.unmount() }
})

test('#3186 n6 Claude 沒登入、那台接得了手機授權：按「登入」走重新登入；確認框就出現在卡片下面', async () => {
  const dev = card({ accounts: [], machines: { [W]: { caps: { login_phone: 1 } } } })
  const { m } = mount(dev)
  try {
    await m.nextTick()
    await press(m, '.ng-row[data-vendor="claude"] .ng-btn')
    assert.deepEqual(acts(m).filter(a => a[0] === 'relogin-ask'), [['relogin-ask', { node: W, kind: 'remote', label: dev.label }]])
  } finally { m.unmount() }
  const asked = mount(dev, {}, { relogin: { target: W, stage: 'confirm', kind: 'remote', ok: false } })
  try {
    await asked.m.nextTick()
    assert.equal(asked.m.container.textContent.split(DESK_RELOGIN_TEXT.remoteTitle(dev.label)).length - 1, 1, '確認框出現、而且只有一個')
  } finally { asked.m.unmount() }
})

test('#3186 n6 安裝入口開著時，沒登入的 Claude 按「安裝並登入」走安裝流程；那台不給裝時說怎麼打開', async () => {
  const dev = card({ accounts: [] })
  const { m, flow } = mount(dev, { installUi: true })
  try {
    await m.nextTick()
    await press(m, '.ng-row[data-vendor="claude"] .ng-btn')
    assert.deepEqual(flow.calls, [['setup', W]])
  } finally { m.unmount() }
  const refused = mount(dev, { installUi: true, setupSt: { node: W, stage: 'done', ok: false } })
  try {
    await refused.m.nextTick()
    assert.equal(refused.m.find('.ng-row .asn-status.k-warn').textContent.trim(), GUIDE_TEXT.installSwitch)
  } finally { refused.m.unmount() }
})

test('#3186 n6 按了沒地方走的不給鈕：安裝入口沒開、也接不了手機授權的 Claude 只寫到那台登入', () => {
  const rows = remoteGuideRows(card({ accounts: [] }), false)
  const claude = rows.find(r => r.key === 'claude')
  assert.deepEqual([claude.action, claude.note], [null, GUIDE_TEXT.loginHere])
  const action = (key, more) => remoteGuideRows({ vendors: [{ key, state: 'login_failed', ...more }], missing: [] }, false).find(r => r.key === key).action
  assert.equal(action('gemini', { login: { kind: 'remote' } }), null, '手機沒有替 Gemini 登入的流程')
  assert.equal(action('grok', {}), null, '那台還做不到替 Grok 登入')
  assert.equal(action('grok', { login: { kind: 'remote' } }), 'login', '那台做得到就給鈕')
})

test('#3186 n6 清單頁接住「開一個視窗」：開新夥伴框、選好那台和那一家', () => {
  assert.match(read('pages/list/list.html'), /<settings-panel v-if="narrowSet\.panel"[^\n]*@launch="openPartnerDlgOn"/)
  assert.match(read('pages/list/list.js'), /openPartnerDlg, openPartnerDlgOn, closePartnerDlg/)
  assert.match(read('pages/list/partner-dialog.mjs'), /export function openPartnerDlgOn\(\{ node, vendor \}\) \{\n  openPartnerDlg\(node\)\n  const m = dlgVendors\.value\.find\(v => v\.id === vendor && !v\.disabled\)\n  if \(m\) pickPartnerModel\(m\)\n\}/)
})
