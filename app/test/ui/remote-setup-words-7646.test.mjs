import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { createAgentInstall, installView } from '../../ui/lib/launch/agent-install.mjs'
import { acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { LOGIN_TEXT } from '../../ui/lib/mobile/mobile-device-login.mjs'
import { SETUP_TEXT } from '../../ui/lib/mobile/mobile-setup.mjs'
import { createRemoteCli } from '../../ui/lib/mobile/remote-cli.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'

const NOW = Date.now()
const SELF = 'aaaaaaaa-0000-4000-8000-000000000001', W = 'bbbbbbbb-0000-4000-8000-000000000002'
const CUT = 'error sending request for url (https://downloads.claude.ai/claude-code-releases/stable)'
const RAW = `連不上官方下載網站：${CUT}`, WANT = '連不上官方下載網站，請檢查網路'
const ENGLISH = /error sending|https?:/i
const fr = (node, device, agent) => ({ node, device, agent, engine: 'asn', status: 'online', kind: null, partnerId: 'eeeeeeee-0000-4000-8000-0000000000aa' })
const devices = profiles => buildDeviceTree({
  friends: [fr(SELF, '這支手機', 'a1'), fr(W, '工作機', 'w1')], nodeOrder: [SELF, W], selfNode: SELF, now: NOW,
  asn: { [W]: [{ status: 'online' }] }, launchers: { [W]: { profiles } },
  reports: { [W]: { error: '', asnOnline: true, reportedAt: new Date(NOW - 60_000).toISOString(), accounts: [] } },
  self: { claude: [], codex: { loggedIn: false, text: '' } },
})
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const press = async (m, label) => {
  await m.trigger([...m.container.querySelectorAll('button')].find(b => b.textContent.trim() === label), 'click')
  await settle(m)
}

async function onDevicePage(t, { profiles, status = async () => ({ nodes: [] }), fetch = async () => ({ state: 'waiting' }) }) {
  const ticks = [], logged = []
  t.mock.method(console, 'warn', (...a) => logged.push(a.join(' ')))
  const api = { remoteStatus: status, remoteRequest: async () => ({}), deviceRequest: async () => ({ rid: 'r1' }), deviceFetch: fetch, deviceCancel: async () => {} }
  const flow = Vue => createRemoteCli({ api, reactive: Vue.reactive, openLink: async () => {}, setIntervalFn: fn => ticks.push(fn), clearIntervalFn: () => {} })
  const m = mountComponent(SettingsPanel, Vue => ({
    st: Vue.reactive({ devices: devices(profiles), accounts: {}, myAccounts: { title: '我的帳號', empty: '', vendors: [] }, known: { peers: [] }, version: '1' }),
    meAv: '', installUi: true, remoteCli: flow(Vue), ...narrowPanelProps(acctPage(W), { phone: true }),
  }))
  t.after(() => m.unmount())
  await settle(m)
  return { m, logged, tick: async () => { ticks.at(-1)(); await settle(m) }, text: () => m.container.textContent }
}
const failed = extra => ({ nodes: [{ id: W, setup: { state: 'failed', detail: RAW, ...extra } }] })

test('#7646 真的設備頁：請別台安裝並登入，那台連不上下載網站，結果和重裝說明寫白話，記錄檔有原文', async t => {
  const p = await onDevicePage(t, { profiles: [], status: async () => failed({ replaced: `重新安裝失敗：${CUT}` }) })
  await press(p.m, SETUP_TEXT.button)
  await press(p.m, SETUP_TEXT.yes)
  assert.ok(p.text().includes(WANT), p.text())
  assert.doesNotMatch(p.text(), ENGLISH)
  assert.ok(p.logged.some(l => l.startsWith('[ASN]') && l.includes(RAW)), '記錄檔要有原文')
})

test('#7646 真的設備頁：替別台登入 Codex，那台回報的失敗也寫白話', async t => {
  const ready = { state: 'ready', url: 'https://auth.openai.com/codex/device', code: 'ABCD-1234', code_exp: Math.floor(NOW / 1000) + 600, name: '工作機' }
  for (const fetch of [async () => ({ state: 'waiting', status: 'failed', detail: RAW }), async () => ready]) {
    const p = await onDevicePage(t, { profiles: [{ id: 'codex' }], status: async () => failed(), fetch })
    await press(p.m, LOGIN_TEXT.button('Codex'))
    await press(p.m, LOGIN_TEXT.yes)
    await p.tick()
    assert.ok(p.text().includes(WANT), p.text())
    assert.ok(!p.text().includes(CUT))
    t.mock.restoreAll()
  }
})

test('#7646 真的設備頁：在這台安裝時斷網，進度寫白話', async () => {
  const flow = createAgentInstall({ invoke: async () => null, reactive: o => o, signedIn: async () => true })
  flow.onEvent({ phase: 'installing', text: RAW })
  const m = mountComponent(SettingsPanel, { st: { devices: [], accounts: {}, install: installView(flow.state) }, meAv: '', catKey: 'devices', installUi: true })
  try {
    const text = m.find('.dv-installbox').textContent
    assert.ok(text.includes(WANT), text)
    assert.doesNotMatch(text, ENGLISH)
  } finally { m.unmount() }
})
