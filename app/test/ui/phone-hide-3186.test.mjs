import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { useNarrowSettings } from '../../ui/lib/roster/narrow-settings-view.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { createNarrowFourth, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { catsFor } from '../../ui/lib/settings/setting-needs.mjs'
import { SETTING_CATS, LOOK_HIDDEN_NARROW } from '../../ui/lib/settings/settings-cats.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { LOOK_CUSTOM } from '../../ui/lib/settings/look-info.mjs'
import { ADVANCED_TEXT } from '../../ui/lib/settings/advanced.mjs'
import { TEXT as KNOWN_TEXT } from '../../ui/lib/device/known-peers.mjs'
import { lookItems } from '../../ui/parts/look-panel.mjs'
import { NOTIFY_ITEMS } from '../../ui/lib/settings/prefs.mjs'
import { PLAY_NOTICE_NOT_AUTO } from '../../ui/lib/update/play-update.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { rosterView } from '../../ui/lib/account/account-roster.mjs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { guideReshowVisible, guideVisible } from '../../ui/lib/device/new-computer-guide.mjs'
import { launchDeviceRows, launchDisableReason } from '../../ui/lib/partner/partner-launch-ui.mjs'

const fakeHistory = () => {
  const entries = [{ state: null }]
  let index = 0
  return {
    get state() { return entries[index].state },
    pushState(state) { entries.splice(index + 1); entries.push({ state }); index++ },
    replaceState(state) { entries[index] = { state } },
    go() {},
  }
}

const view = phone => {
  const env = mountComponent({ template: '<i></i>' })
  const Vue = globalThis.Vue
  const st = Vue.reactive(narrowFourthState())
  const fourth = createNarrowFourth({ history: fakeHistory(), st, isNarrow: () => true, column: () => 'list', showList: () => {}, phone: () => phone })
  const v = useNarrowSettings({
    fourth, st, setSt: Vue.reactive({ acctTab: 'devices' }), summary: key => key,
    apply: () => {}, wakeDevices: () => {}, updateWaiting: () => false, phone,
  })
  return { env, v, st, fourth }
}

const PHONE_CATS = catsFor(capsAndroid, SETTING_CATS.map(c => c.key))

test('#3186 手機上的窄版設定首頁只列手機做得到的類別', () => {
  const t = view(true)
  try {
    assert.deepEqual(t.v.rows.value.map(r => r.key), PHONE_CATS)
    for (const key of ['window', 'launch', 'usage']) assert.ok(!t.v.rows.value.some(r => r.key === key), key)
    assert.ok(t.v.rows.value.some(r => r.key === 'notify'), '#2304 手機的語音設定併在提醒與聲音')
  } finally { t.env.unmount() }
})

test('#3186 手機上開設定內頁，面板拿到手機旗標與手機版面', () => {
  const t = view(true)
  try {
    for (const key of ['notify', 'update', 'about']) {
      t.v.openCat(key)
      assert.deepEqual([t.v.panel.value.phone, t.v.panel.value.layout], [true, 'stack'], key)
    }
  } finally { t.env.unmount() }
})

test('#3186 手機上停在電腦才有的設定頁不會還原出來', () => {
  const t = view(true)
  try {
    t.v.openCat('window')
    assert.equal(t.v.panel.value, null)
  } finally { t.env.unmount() }
})

test('#3186 電腦窄版的設定類別與版面不變', () => {
  const t = view(false)
  try {
    assert.deepEqual(t.v.rows.value.map(r => r.key), SETTING_CATS.map(c => c.key))
    t.v.openCat('about')
    assert.deepEqual([t.v.panel.value.phone, t.v.panel.value.layout], [false, 'split'])
  } finally { t.env.unmount() }
})

test('#3186 名單頁把手機旗標交給窄版設定', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /useNarrowSettings\(\{[^}]*phone: isPhone/s)
})

const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

const panel = async (props, run) => {
  const m = mountComponent(SettingsPanel, { meAv: '', layout: 'stack', ...props })
  try { await settle(m); await run(m, m.container.textContent) } finally { m.unmount() }
}

const dev = (key, extra = {}) => withIdentity({ key, label: key, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [], ...extra })

const desktopState = () => ({
  devices: [dev('H', { self: true }), dev('P', { phone: true, kind: '手機' })],
  accounts: { allowSwitch: false, current: null, autoNote: '', msg: '' },
  myAccounts: rosterView({ now: '2026-12-01T00:00:00.000Z', accounts: [{ vendor: 'claude', account: 'a@example.com', plan: 'pro', windows: [], seen_at: '2026-12-01T00:00:00.000Z', seen_node: 'H', nodes: [{ node: 'H', current: false, reported_at: '2026-12-01T00:00:00.000Z' }] }] }, { nodeLabel: () => 'H', now: Date.parse('2026-12-01T00:00:00.000Z') }),
  known: { peers: [{ node: 'P', fingerprint: 'a'.repeat(32), loginOk: true, label: 'P' }], busy: false },
  quotaReaders: { extraDirs: [], status: {}, minimax: [], minimaxSupported: false, grokInstalled: false, agyInstalled: false, busy: false, msg: '' },
  taskMgr: { rows: [], known: [], loaded: true, empty: '', error: '', busy: false, tree: [] },
  bridge: { compactHandoff: false, compactHandoffN: 2, screenWatch: true, permPhone: true, busy: false, error: '' },
  piSetup: { title: 'pi 與 ASN 互通', lines: [], showAsk: true, askLabel: '安裝互通元件', busy: false },
  notify: {},
  nowPlaying: { on: false },
  log: [],
  version: '1',
  upd: { checking: false, installing: false, status: { tone: '', head: '', lines: [] } },
})

const both = async (catKey, check, node = '') => {
  const onAcct = catKey === 'devices' || catKey === 'accounts'
  const page = onAcct ? acctPage(node) : { kind: 'setting', cat: catKey }
  for (const phone of [false, true]) await panel({ st: desktopState(), ...narrowPanelProps(page, { acctTab: onAcct ? catKey : '', phone }) }, (m, text) => check(m, text, phone))
}

test('#3186 手機的更新頁沒有自己檢查更新的項目，畫的是 Play 商店那一句', async () => {
  await both('update', (m, text, phone) => {
    assert.equal(text.includes('立即檢查'), !phone)
    assert.equal(text.includes(PLAY_NOTICE_NOT_AUTO), phone)
  })
})

test('#3186 手機的提醒與聲音頁沒有電腦的右下角通知', async () => {
  await both('notify', (m, text, phone) => {
    for (const i of NOTIFY_ITEMS) assert.equal(text.includes(i.label), !phone, i.label)
  })
})

test('#3186 手機的外觀頁只有手機的項目', async () => {
  const onlyDesktop = lookItems(capsDesktop, LOOK_CUSTOM.desktop).filter(i => !LOOK_HIDDEN_NARROW.includes(i.key) && !lookItems(capsAndroid, LOOK_CUSTOM.mobile).some(j => j.key === i.key))
  assert.ok(onlyDesktop.length > 0)
  await both('look', (m, text, phone) => {
    for (const i of onlyDesktop) assert.equal(text.includes(i.label), !phone, i.label)
  })
})

test('#3186 手機的關於頁沒有檢視記錄', async () => {
  await both('about', (m, text, phone) => assert.equal(text.includes('檢視記錄'), !phone))
})

test('#3186 手機的帳號頁不寫「這台電腦」的登入狀態', async () => {
  await both('accounts', (m, text, phone) => assert.equal(text.includes('這台電腦目前沒有 Claude 登入'), !phone))
})

test('#3186 手機的帳號卡沒有額度讀取器的「⋯」選單', async () => {
  await both('accounts', (m, text, phone) => assert.equal(!!m.find('.asn-more-btn'), !phone))
})

test('#3186 手機的進階 Claude 頁沒有這台電腦的設定，只指到各台電腦', async () => {
  await both('advanced:claude', (m, text, phone) => {
    const toggle = !!m.find('button.asn-toggle[role=switch][aria-label="壓縮"]')
    assert.equal(toggle, !phone)
    assert.equal(text.includes(ADVANCED_TEXT.phoneOthers), phone)
    assert.equal(text.includes(ADVANCED_TEXT.thisComputer), !phone)
  })
})

test('#3186 手機的進階 pi 頁沒有安裝按鈕', async () => {
  await both('advanced:pi', (m, text, phone) => {
    assert.equal(text.includes('安裝互通元件'), !phone)
    assert.equal(text.includes(ADVANCED_TEXT.phonePi), phone)
  })
})

test('#3186 手機看自己那台沒有工作管理員、額度讀取與替這台切換帳號', async () => {
  await both('devices', (m, text, phone) => {
    assert.equal(!!m.find('.dv-tasks'), !phone, '工作管理員')
    assert.equal(!!m.find('.dv-qread'), !phone, '額度讀取')
    assert.equal(text.includes('允許別台設備替這台切換帳號'), !phone)
  }, 'H')
})

test('#3186 手機看別支手機沒有「允許那支手機替這台登入」', async () => {
  await both('devices', (m, text, phone) => assert.equal(text.includes(KNOWN_TEXT.loginOk), !phone), 'P')
})

test('#3186 手機不在本機跑 AI：帳號控制器定時與事件路徑都不叫本機指令，電腦照叫', async () => {
  const run = async local => {
    const asked = []
    const accounts = createAccountsUi({ invoke: async c => { asked.push(c); return null }, reactive: x => x, local, log: () => {} })
    await accounts.refresh(); await accounts.refreshQuota(); await accounts.report(); await accounts.readIncoming(); await accounts.loadTrust()
    return asked
  }
  assert.deepEqual(await run(false), [])
  const desk = await run(true)
  for (const c of ['claude_accounts_list', 'claude_quota_state', 'acct_remote_report', 'acct_remote_pending', 'acct_remote_allow_get']) assert.ok(desk.includes(c), c)
})

test('#3186 手機不出新手引導卡，也沒有「顯示新手引導」那一行', () => {
  const empty = { conn: 'on', rosterLoaded: true, query: '', localWindows: 0 }
  assert.equal(guideVisible(empty), true)
  assert.equal(guideVisible({ ...empty, hosts: false }), false)
  assert.equal(guideReshowVisible({ ...empty, hidden: true }), true)
  assert.equal(guideReshowVisible({ ...empty, hidden: true, hosts: false }), false)
})

test('#3186 開新夥伴：手機的設備清單沒有手機自己，也不能被預選', () => {
  const friends = [{ id: 'a', node: 'M1', device: '辦公室', status: 'online' }]
  const keys = hosts => launchDeviceRows(friends, { selfNode: 'P', hosts }).map(r => r.key)
  assert.deepEqual(keys(true), ['P', 'M1'])
  assert.deepEqual(keys(false), ['M1'])
  const ctx = { selfNode: 'P', partnerModels: [{ installed: true }], remoteLaunchers: {} }
  assert.equal(launchDisableReason('P', ctx), '')
  assert.notEqual(launchDisableReason('P', { ...ctx, hosts: false }), '')
})

test('#3186 手機沒有啟動設定傳輸：偵測與讀寫啟動設定在叫之前就停下', () => {
  const js = jsSource('ui/pages/list/launch-state.mjs')
  for (const head of ['refreshCliTools = singleFlight\\(async \\(\\) => \\{', 'function loadLaunchPrefs\\(\\) \\{', 'function saveLaunchPrefs\\(\\) \\{', 'refreshCliStatus = async \\(force = false\\) => \\{']) {
    assert.match(js, new RegExp(`${head}\\s*if \\(!launchSetupApi\\) return\\s`), head)
  }
})

const GATES = {
  'ui/pages/list/use-devices-voice.mjs': [
    'local: caps.hostAgents,', 'if (caps.localSpeech) void refreshVoice()', 'if (caps.hostAgents) void agentInstall.load()',
    'const guideCtx = q => ({ hosts: caps.hostAgents,',
  ],
  'ui/lib/account/login-panel.mjs': ['if (!props.autostart) return;'],
  'ui/lib/roster/narrow-profile.mjs': ['<logout-panel :autostart="autostart"'],
  'ui/lib/settings/settings-panel.mjs': [':me-av="meAv" :autostart="caps.autostart"', '<logout-panel :autostart="caps.autostart" :before-logout="st.releasePush">'],
  'ui/pages/list/ads-terms.mjs': ['if (isPhone) return\n  if (info.shot) return'],
  'ui/pages/list/chat-open.mjs': [
    'caps.localSpeech ? await voiceApi.cfgGet()', 'if (caps.tray) void trayApi.setUnread(n)', 'if (caps.tray) void trayApi.setNowPlaying(on)',
  ],
  'ui/pages/list/core-roster.mjs': ['if (!info.shot && caps.bridge) {\n  void rosterFailWatch.refresh()'],
  'ui/pages/list/launch-state.mjs': [
    'if (caps.bridge) void logViewApi.relayLogPaths()', 'export async function refreshKnown() {\n  if (isPhone) return', 'if (!piLocalApi) return',
  ],
  'ui/pages/list/list.js': ['if (caps.quotaReader) void quotaReaders.load()'],
  'ui/pages/list/list.html': ['<template v-if="caps.hostAgents"><span class="me-this">', '<template v-if="caps.desktopWindow"><li>'],
  'ui/pages/list/partner-dialog.mjs': ['hosts: caps.hostAgents, selfNode: info.node, partnerModels', 'launchDeviceRows(friends.value, { hosts: caps.hostAgents,'],
  'ui/pages/list/startup-prefs.mjs': [
    'if (caps.tray) {\n    await settingsApi.setCloseToTray', 'caps.autostart && await autostartApi.supported()', 'if (caps.guard) settingsApi.guardGet()',
    'if (caps.bridge) applyBridgeStatus(await bridgeApi.status())', 'if (!caps.shellSelfUpdate) return',
  ],
}

test('#3186 清單頁每一處手機守門都在：拿掉任何一條就紅', () => {
  const missing = Object.entries(GATES).flatMap(([file, gates]) => {
    const src = jsSource(file)
    return gates.filter(g => !src.includes(g)).map(g => `${file}：${g}`)
  })
  assert.deepEqual(missing, [])
})
