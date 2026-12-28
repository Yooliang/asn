import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { makeAccountsApi, PHONE_ACCOUNT_CMDS } from '../../ui/lib/core/tauri.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { DEVICE_BLOCK_REASON, rosterView } from '../../ui/lib/account/account-roster.mjs'

const rig = handlers => {
  const calls = []
  const invoke = async (cmd, args) => { calls.push([cmd, args]); return handlers[cmd] ?? null }
  const ui = createAccountsUi({ invoke, api: makeAccountsApi(invoke, PHONE_ACCOUNT_CMDS), reactive: o => o, sleep: async () => {}, local: false })
  return { calls, ui }
}

test('#3186 手機清單頁的帳號：列表、各台帳號、切換都走手機指令，不叫電腦指令', async () => {
  const { calls, ui } = rig({
    android_acct_roster: { accounts: [] },
    android_acct_list: { accounts: [{ email: 'a@x.test', vendor: 'claude' }], asn_online: true },
    android_acct_switch: { id: 's1' },
    android_acct_status: { switches: [{ id: 's1', status: 'ok' }] },
  })
  await ui.refresh()
  await ui.loadTrust()
  await ui.refreshRoster()
  await ui.loadReports(['pc'])
  await ui.switchRow({ vendor: 'claude', email: 'a@x.test', node: 'pc', label: '電腦', synced: () => true })
  assert.deepEqual([...new Set(calls.map(c => c[0]))].sort(), Object.values(PHONE_ACCOUNT_CMDS).sort())
  const { node, email } = calls.find(c => c[0] === 'android_acct_switch')[1]
  assert.deepEqual({ node, email }, { node: 'pc', email: 'a@x.test' })
})

test('#3186 電腦的帳號指令名不變', async () => {
  const calls = []
  const api = makeAccountsApi(async cmd => { calls.push(cmd) })
  await api.roster(); await api.remoteList('n'); await api.remoteRequest('n', 'a@x.test', 'grok'); await api.remoteStatus([])
  assert.deepEqual(calls, ['acct_roster', 'acct_remote_list', 'acct_remote_request', 'acct_remote_status'])
})

test('#3186 手機那張對照表的指令都註冊在手機版', () => {
  const lib = fs.readFileSync(new URL('../../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  for (const name of Object.values(PHONE_ACCOUNT_CMDS)) assert.ok(lib.includes(`android::${name}`), name)
})

test('#3186 清單頁在手機上傳手機那張指令表，能切哪幾家照共用那一份，並交給設定頁', () => {
  assert.ok(jsSource('ui/pages/list/use-devices-voice.mjs').includes('api: accountsApi,'))
  assert.ok(jsSource('ui/pages/list/use-devices-voice.mjs').includes('switchVendors: accountPhoneApi?.switchVendors() ?? null,'))
  assert.ok(jsSource('ui/shells/transports.mjs').includes('switchVendors: () => switchableVendors()'))
  assert.ok(jsSource('ui/pages/list/list.js').includes('switchVendors: accounts.state.switchVendors'))
})

const AT = '2026-12-01T00:00:00.000Z'
const remote = (vendor, email) => ({ key: vendor, label: vendor, accounts: [{ email, current: false }, { email: `other-${email}`, current: true }], switchable: true })
const accountsState = switchVendors => ({
  devices: [withIdentity({ key: 'PC', label: 'PC', self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [remote('claude', 'c@example.com'), remote('grok', 'g@example.com')] })],
  accounts: { allowSwitch: false, current: null, autoNote: '', msg: '', switchVendors },
  myAccounts: rosterView({ now: AT, accounts: [['claude', 'c@example.com'], ['grok', 'g@example.com']].map(([vendor, account]) => ({ vendor, account, plan: 'pro', windows: [], seen_at: AT, seen_node: 'PC', nodes: [{ node: 'PC', current: false, reported_at: AT }] })) }, { nodeLabel: () => 'PC', now: Date.parse(AT) }),
  quotaReaders: { extraDirs: [], status: {}, minimax: [], minimaxSupported: false, grokInstalled: false, agyInstalled: false, busy: false, msg: '' },
  notify: {}, nowPlaying: { on: false }, log: [], version: '1',
})

const blockedCount = async (switchVendors, props) => {
  const m = mountComponent(SettingsPanel, { meAv: '', st: accountsState(switchVendors), ...props })
  try {
    for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() }
    assert.ok(m.container.textContent.includes('g@example.com'), 'Grok 的帳號卡有畫出來')
    return m.container.innerHTML.split(DEVICE_BLOCK_REASON.vendor).length - 1
  } finally { m.unmount() }
}

test('#3186 能切哪幾家跟著宣告走：沒宣告 Grok 的時候，窄版和寬版（手機橫放）那一列都變灰並附原因；宣告了就能按', async () => {
  const declared = createAccountsUi({ invoke: async () => null, switchVendors: ['claude'], reactive: o => o, local: false }).state.switchVendors
  const wide = { layout: 'split', catKey: 'accounts' }
  assert.ok(await blockedCount(declared, narrowPanelProps(acctPage(''), { acctTab: 'accounts', phone: true })) > 0)
  assert.ok(await blockedCount(declared, wide) > 0, '寬版面不帶手機旗標也要擋')
  assert.equal(await blockedCount(['claude', 'grok'], narrowPanelProps(acctPage(''), { acctTab: 'accounts', phone: true })), 0)
  assert.equal(await blockedCount(null, wide), 0, '電腦照舊可切')
})

const pressSwitch = async changeBeforePress => {
  let st = null
  const props = narrowPanelProps(acctPage(''), { acctTab: 'accounts', phone: true })
  const m = mountComponent(SettingsPanel, Vue => ({ meAv: '', st: (st = Vue.reactive(accountsState(['claude']))), ...props }))
  try {
    for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() }
    const card = m.find('[data-acct-card="claude|c@example.com"]')
    assert.ok(card, '前提：畫得出 claude 的帳號卡')
    const btn = [...card.querySelectorAll('button.dv-devbtn')].find(b => b.textContent.trim() === '切換' && !b.disabled)
    assert.ok(btn, '前提：PC 那一列有一顆能按的「切換」')
    changeBeforePress(st)
    await m.trigger(btn, 'click')
    return m.emitted('act').filter(e => e[0] === 'row-switch')
  } finally { m.unmount() }
}

const STALE_TARGETS = [
  ['那台被隱藏', st => { st.devices[0].hidden = true }],
  ['那台被移除', st => { st.devices[0].removed = true }],
  ['對方變成不能切換', st => { st.devices[0].vendors[0].switchable = false }],
]

test('#930 窄版帳號卡按「切換」：照常送 row-switch；按下去時那台已不在能切換的名單（隱藏、移除、變成不能切）就不送', async () => {
  const sent = await pressSwitch(() => {})
  assert.equal(sent.length, 1)
  assert.deepEqual([sent[0][1].vendor, sent[0][1].email, sent[0][1].node], ['claude', 'c@example.com', 'PC'])
  for (const [why, change] of STALE_TARGETS) assert.deepEqual(await pressSwitch(change), [], why)
})
