import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { LOGIN_TEXT } from '../../ui/lib/mobile/mobile-device-login.mjs'
import { SETUP_TEXT } from '../../ui/lib/mobile/mobile-setup.mjs'
import { createRemoteCli } from '../../ui/lib/mobile/remote-cli.mjs'

const NOW = Date.now()
const SELF = 'aaaaaaaa-0000-4000-8000-000000000001'
const W = 'bbbbbbbb-0000-4000-8000-000000000002'
const fr = (node, device, agent, engine) => ({ node, device, agent, engine, status: 'online', kind: null, partnerId: 'eeeeeeee-0000-4000-8000-0000000000aa' })
const friends = [fr(SELF, '這支手機', 'a1', 'asn'), fr(W, '工作機', 'w1', 'asn')]
const treeOf = profiles => buildDeviceTree({
  friends, nodeOrder: [SELF, W], selfNode: SELF, now: NOW,
  asn: { [W]: [{ status: 'online' }] },
  launchers: { [W]: { profiles } },
  reports: { [W]: { error: '', asnOnline: true, reportedAt: new Date(NOW - 60_000).toISOString(), accounts: [] } },
  self: { claude: [], codex: { loggedIn: false, text: '' } },
})
const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const buttonOf = (root, label) => [...root.querySelectorAll('button')].find(b => b.textContent.trim() === label)
const LOGIN_URL = 'https://auth.openai.com/codex/device'

function rig() {
  const calls = []
  const ticks = []
  let hiddenFn = null
  let shown = true
  const api = {
    remoteStatus: async () => { calls.push(['remoteStatus']); return { nodes: [] } },
    remoteRequest: async (node, relogin) => { calls.push(['remoteRequest', node, relogin]); return {} },
    deviceRequest: async (node, vendor) => { calls.push(['deviceRequest', node, vendor]); return { rid: 'r1' } },
    deviceFetch: async rid => { calls.push(['deviceFetch', rid]); return { state: 'ready', url: LOGIN_URL, code: 'ABCD-1234', code_exp: Math.floor(Date.now() / 1000) + 600, name: '工作機' } },
    deviceCancel: async rid => { calls.push(['deviceCancel', rid]) },
  }
  const opened = []
  const screen = { visible: () => shown, onVisibility: fn => { hiddenFn = fn } }
  const make = Vue => createRemoteCli({ api, reactive: Vue.reactive, openLink: async u => { opened.push(u) }, screen, setIntervalFn: fn => { ticks.push(fn); return ticks.length }, clearIntervalFn: () => {} })
  return { calls, opened, make, hide: () => { shown = false; hiddenFn?.() } }
}

const mountNarrow = (r, page, ctx, devices, extra = {}) => mountComponent(SettingsPanel, Vue => ({
  st: Vue.reactive({ devices, accounts: {}, myAccounts: { title: '我的帳號', empty: '', vendors: [] }, known: { peers: [] }, version: '1' }),
  meAv: '', remoteCli: r.make(Vue), ...narrowPanelProps(page, { phone: true, ...ctx }), ...extra,
}))

test('#4291 第 4 項 窄版設備詳情：別台已裝沒登入的 Codex 有「從手機替這台登入 Codex」，確認後送出、取到代碼才顯示、開登入頁、進背景就清掉代碼', async () => {
  const r = rig()
  const m = mountNarrow(r, acctPage(W), {}, treeOf([{ id: 'claude' }, { id: 'codex' }]))
  try {
    await settle(m)
    const btn = buttonOf(m.container, LOGIN_TEXT.button('Codex'))
    assert.ok(btn, '窄版設備詳情要有替別台登入 Codex 的按鈕')
    await m.trigger(btn, 'click')
    await settle(m)
    assert.ok(m.container.textContent.includes(LOGIN_TEXT.confirmTitle('工作機', 'Codex')), '先確認')
    assert.deepEqual(r.calls, [], '沒確認不送')
    await m.trigger(buttonOf(m.container, LOGIN_TEXT.yes), 'click')
    await settle(m)
    assert.deepEqual(r.calls.slice(0, 2), [['deviceRequest', W, 'codex'], ['deviceFetch', 'r1']])
    assert.ok(m.container.textContent.includes('ABCD-1234'), '取到代碼才顯示')
    await m.trigger(buttonOf(m.container, LOGIN_TEXT.open), 'click')
    await settle(m)
    assert.deepEqual(r.opened, [LOGIN_URL])
    r.hide()
    await settle(m)
    assert.ok(!m.container.textContent.includes('ABCD-1234'), '進背景代碼清掉')
    assert.ok(m.container.textContent.includes(LOGIN_TEXT.expired))
    assert.ok(r.calls.some(c => c[0] === 'deviceCancel' && c[1] === 'r1'), '結束時連私鑰一起取消')
  } finally { m.unmount() }
})

test('#4291 第 4 項 窄版帳號頁：列出「還沒登入 Codex」的別台，按了在那一列確認；離開帳號頁就收掉', async () => {
  const r = rig()
  const m = mountNarrow(r, acctPage(''), { acctTab: 'accounts' }, treeOf([{ id: 'codex' }]))
  const row = () => m.container.querySelector(`[data-login="${W}|codex"]`)
  try {
    await settle(m)
    assert.ok(row(), '帳號頁要有那一列')
    assert.ok(row().textContent.includes(LOGIN_TEXT.pending('Codex')))
    await m.trigger(buttonOf(row(), LOGIN_TEXT.button('Codex')), 'click')
    await settle(m)
    assert.ok(row().textContent.includes(LOGIN_TEXT.confirmTitle('工作機', 'Codex')))
    await m.trigger(buttonOf(row(), LOGIN_TEXT.no), 'click')
    await settle(m)
    assert.ok(!row().textContent.includes(LOGIN_TEXT.confirmTitle('工作機', 'Codex')), '先不要就收掉')
    assert.deepEqual(r.calls, [])
    await m.trigger(buttonOf(row(), LOGIN_TEXT.button('Codex')), 'click')
    await settle(m)
    await m.trigger(buttonOf(row(), LOGIN_TEXT.yes), 'click')
    await settle(m)
    assert.ok(row().textContent.includes('ABCD-1234'))
  } finally { m.unmount() }
  await new Promise(res => setTimeout(res, 0))
  assert.ok(r.calls.some(c => c[0] === 'deviceCancel' && c[1] === 'r1'), '離開帳號頁就取消這一輪')
})

test('#4291 第 4 項 窄版「安裝並登入」：照安裝入口旗標；開著時確認後才送 setup_remote_request（不是重新登入）', async () => {
  const off = rig()
  const m0 = mountNarrow(off, acctPage(W), {}, treeOf([]))
  try {
    await settle(m0)
    assert.equal(buttonOf(m0.container, SETUP_TEXT.button), undefined, '旗標沒開不給')
  } finally { m0.unmount() }
  const r = rig()
  const m = mountNarrow(r, acctPage(W), {}, treeOf([]), { installUi: true })
  try {
    await settle(m)
    await m.trigger(buttonOf(m.container, SETUP_TEXT.button), 'click')
    await settle(m)
    assert.ok(m.container.textContent.includes(SETUP_TEXT.confirmTitle('工作機')))
    assert.deepEqual(r.calls, [])
    await m.trigger(buttonOf(m.container, SETUP_TEXT.yes), 'click')
    await settle(m)
    assert.deepEqual(r.calls[0], ['remoteRequest', W, false])
    assert.ok(m.container.textContent.includes(SETUP_TEXT.pending))
  } finally { m.unmount() }
})

test('#4291 第 4 項 窄版接線：手機才建、兩處設定面板都傳進去', () => {
  const js = fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8')
  const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  assert.match(js, /const narrowRemoteCli = isPhone \? createRemoteCli\(\{ api: mobileSetupApi,/)
  assert.match(js, /narrowRemoteCli,/)
  assert.equal(html.match(/<settings-panel [^>]*:remote-cli="narrowRemoteCli"/g)?.length, 2)
})
