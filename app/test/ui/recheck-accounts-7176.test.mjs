import test from 'node:test'
import assert from 'node:assert/strict'
import { nextTick, reactive, watch } from 'vue'
import { closeChatTab, openChatTab } from '../../ui/lib/roster/ctabs.mjs'
import { panelItem, panelTabId, panelTitle } from '../../ui/lib/settings/panels.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { GUIDE_VENDORS, guideRows, localVendorStates } from '../../ui/lib/device/new-computer-guide.mjs'
import { rosterView, unreportedLogins } from '../../ui/lib/account/account-roster.mjs'
import { normalizeCatKey } from '../../ui/lib/settings/settings-cats.mjs'

const codexRow = codex => guideRows({ states: localVendorStates({ detected: true, accountsReady: true, installed: { codex: true }, accounts: { codex: codex ? [{ email: codex.email, current: true }] : [] } }) }).find(r => r.key === 'codex')

function setup() {
  let login = null
  const api = { list: async () => [], current: async () => null, grokList: async () => [], codexCurrent: async () => login, modReport: async () => null, loginFailed: async () => false, quotaState: async () => null }
  return { accounts: createAccountsUi({ api, reactive: x => x, log: () => {}, rosterOn: false }), signIn: () => { login = { email: 'me@example.com' } } }
}
const lift = (file, from, to, deps) => {
  const src = jsSource(file)
  const at = src.indexOf(from)
  assert.ok(at > 0, from)
  const body = src.slice(at, src.indexOf(to, at) + to.length)
  return new Function(...Object.keys(deps), `${body}; return ${from.match(/const (\w+)/)[1]}`)(...Object.values(deps))
}

test('#7176 引導卡「重新檢查」：Codex 登入好就變成「開一個視窗」，查完按鈕才恢復', async () => {
  const { accounts, signIn } = setup()
  await accounts.refresh()
  assert.equal(codexRow(accounts.state.codex).action, 'login')
  const guideRechecking = { value: false }, seen = []
  const guideRecheck = lift('ui/pages/list/use-devices-voice.mjs', 'const guideRecheck = async () => {', '= false } }', { guideRechecking, refreshCliTools: async () => { seen.push(guideRechecking.value) }, accounts })
  signIn()
  await guideRecheck()
  assert.deepEqual(seen, [true])
  assert.equal(guideRechecking.value, false)
  assert.equal(codexRow(accounts.state.codex).action, 'open')
})

test('#7176 進設備頁、帳號頁：重讀這台的帳號；進別頁不讀', async () => {
  for (const [page, want] of [['devices', 'me@example.com'], ['accounts', 'me@example.com'], ['look', undefined]]) {
    const { accounts, signIn } = setup()
    await accounts.refresh()
    const settingShown = lift('ui/pages/list/list.js', 'const settingShown = k => {', '\n    }', { normalizeCatKey, taskMgr: { close() {} }, advancedVendorOf: () => '', refreshCliStatus: () => {}, loadPiSetup: () => {}, SECURITY_KEY: 'security', accounts })
    signIn()
    settingShown(page)
    await new Promise(r => setTimeout(r, 5))
    assert.equal(accounts.state.codex?.email, want, page)
  }
})

function settingsPage(mode) {
  const chat = jsSource('ui/pages/list/chat-open.mjs'), list = jsSource('ui/pages/list/list.js')
  const cut = (src, from, to) => { const at = src.indexOf(from); assert.ok(at >= 0, from); return src.slice(at, src.indexOf(to, at) + to.length) }
  const line = (src, from) => cut(src, from, '\n')
  const body = [
    line(chat, 'watch(() => ui.active === panelTabId'),
    cut(chat, 'export async function openPanel', '\n}'), cut(chat, 'export async function closePanel', '\n}'), line(chat, 'export const activateTab'),
    cut(list, 'const settingShown = k => {', '\n    }'), line(list, 'watch([() => ui.panel.setting'),
  ].join('\n').replace(/^export /gm, '')
  const ui = reactive({ mode, tabs: [], active: '', pinnedChat: [], panel: { setting: 'look', guide: '' } })
  const reads = { count: 0 }
  const none = () => {}
  const deps = {
    watch, ui, normalizeCatKey, panelItem, panelTabId, panelTitle, openChatTab, closeChatTab, heldForKey: () => false, sync: none, enterChatPane: none,
    shellApi: { showMain: async () => {} }, windowApi: { openPanel: async () => {}, closePanels: async () => {} }, emit: none, panelAim: { keep: none }, authWant: () => ({}), sizes: { merged: {}, setting: { w: 1, h: 1 } },
    replacePace: { wake: none }, launchersPace: { wake: none }, core: { markRead: none }, isRoomChat: () => false, openedRooms: new Set(),
    taskMgr: { close: none }, advancedVendorOf: () => '', refreshCliStatus: none, loadPiSetup: none, SECURITY_KEY: 'security', accounts: { openPage: async () => { reads.count++ }, refreshQuota: async () => {} },
  }
  const page = new Function(...Object.keys(deps), `${body}; return { openPanel, closePanel, activateTab }`)(...Object.values(deps))
  const after = async act => { const before = reads.count; await act(); await nextTick(); return reads.count - before }
  return { ui, after, ...page }
}

for (const mode of ['merged', 'split']) {
  test(`#7176 帳號頁、設備頁（${mode}）：關掉分頁再開同一頁、再點一次同一頁，都重讀一次`, async () => {
    for (const key of ['accounts', 'devices']) {
      const p = settingsPage(mode)
      assert.equal(await p.after(() => p.openPanel('setting', key)), 1, key + ' 第一次進')
      await p.closePanel('setting')
      await nextTick()
      assert.equal(await p.after(() => p.openPanel('setting', key)), 1, key + ' 關掉再開')
      assert.equal(await p.after(() => p.openPanel('setting', key)), 1, key + ' 再點一次')
      assert.equal(await p.after(() => p.openPanel('setting', 'look')), 0, '別頁不讀')
    }
  })
}

test('#7176 帳號頁：切到別的分頁再切回來就重讀；設定分頁停在別頁時不讀', async () => {
  const p = settingsPage('merged')
  await p.openPanel('setting', 'accounts')
  p.ui.tabs.push('chat-1')
  assert.equal(await p.after(() => p.activateTab('chat-1')), 0)
  assert.equal(await p.after(() => p.activateTab(panelTabId('setting'))), 1)
  await p.openPanel('setting', 'look')
  await p.activateTab('chat-1')
  assert.equal(await p.after(() => p.activateTab(panelTabId('setting'))), 0)
})

test('#7176 引導卡「重新檢查」：Claude 登入好、還沒進帳號庫，也變成「開一個視窗」', async () => {
  let login = null
  const api = { list: async () => [], current: async () => login, grokList: async () => [], codexCurrent: async () => null, modReport: async () => null, loginFailed: async () => false, quotaState: async () => null }
  const accounts = createAccountsUi({ api, reactive: x => x, log: () => {}, rosterOn: false })
  const guideStates = lift('ui/pages/list/use-devices-voice.mjs', 'const guideStates = computed(', '\n    }))', { computed: fn => fn, localVendorStates, cliTools: { value: { claude: {} } }, acctReady: { value: true }, GUIDE_VENDORS, cliInstalled: () => true, accounts, codexLine: () => '' })
  const action = () => guideRows({ states: guideStates() }).find(r => r.key === 'claude').action
  await accounts.refresh()
  assert.equal(action(), 'login')
  login = { email: 'me@example.com', plan: 'pro', current: true }
  await accounts.refresh()
  assert.equal(action(), 'open')
})

const ME = 'P', NOW = '2026-12-25T00:00:00Z'
const entry = (vendor, account, node = ME, current = true) => ({ vendor, account, plan: 'plus', windows: [], nodes: [{ node, current, reported_at: NOW }] })
function desk({ local = true, listed = true } = {}) {
  const st = { codex: null, rows: [], count: { roster: 0, report: 0 }, reportFails: false, rosterFails: false, listed }
  const api = {
    list: async () => [], current: async () => null, grokList: async () => [], codexCurrent: async () => st.codex, modReport: async () => null, loginFailed: async () => false, quotaState: async () => null,
    roster: async () => { st.count.roster++; if (st.rosterFails) throw new Error('x'); return { now: NOW, accounts: st.rows } },
    remoteReport: async () => { st.count.report++; if (st.reportFails) throw new Error('x'); if (st.listed) st.rows = st.codex ? [entry('codex', st.codex.email)] : [] },
  }
  const accounts = createAccountsUi({ api, reactive: x => x, log: () => {}, local, selfNode: () => ME })
  const seen = () => (rosterView(accounts.state.roster)?.vendors.find(v => v.key === 'codex')?.accounts ?? []).map(a => a.account)
  return { st, seen, enter: async () => { const b = { ...st.count }; await accounts.openPage(); return { roster: st.count.roster - b.roster, report: st.count.report - b.report } } }
}
const CODEX = { email: 'two@codex.test', plan: 'plus', mode: 'chatgpt' }

test('#7176 帳號頁：登入 Codex 後再進去就看得到；先回報一次再重讀，之後進頁不再多問', async () => {
  const d = desk()
  assert.deepEqual(await d.enter(), { roster: 1, report: 0 })
  d.st.codex = CODEX
  assert.deepEqual(await d.enter(), { roster: 2, report: 1 })
  assert.deepEqual(d.seen(), ['two@codex.test'])
  assert.deepEqual(await d.enter(), { roster: 1, report: 0 })
})

test('#7176 帳號頁：後台一直沒收下也只回報一次；換了帳號再回報', async () => {
  const d = desk({ listed: false })
  d.st.codex = CODEX
  assert.deepEqual(await d.enter(), { roster: 2, report: 1 })
  assert.deepEqual(await d.enter(), { roster: 1, report: 0 })
  d.st.codex = { ...CODEX, email: 'three@codex.test' }
  assert.deepEqual(await d.enter(), { roster: 2, report: 1 })
})

test('#7176 帳號頁：回報沒送成，下次進頁再試；列表讀不到時不回報', async () => {
  const d = desk()
  d.st.codex = CODEX
  d.st.reportFails = true
  assert.deepEqual(await d.enter(), { roster: 1, report: 1 })
  d.st.reportFails = false
  d.st.rosterFails = true
  assert.equal((await d.enter()).report, 0)
  d.st.rosterFails = false
  assert.deepEqual(await d.enter(), { roster: 2, report: 1 })
  assert.deepEqual(d.seen(), ['two@codex.test'])
})

test('#7176 手機進帳號頁：只讀一次列表，不回報', async () => {
  const d = desk({ local: false })
  d.st.codex = CODEX
  assert.deepEqual(await d.enter(), { roster: 1, report: 0 })
})

test('#7176 還沒回報的登入：只算這台正在用、列表上這台沒在用的帳號', () => {
  const roster = { accounts: [entry('claude', 'a@x.test'), entry('grok', 'g@x.test', 'Q'), entry('codex', 'c@x.test', ME, false)] }
  const now = { list: [{ email: 'A@x.test', current: true }, { email: 'b@x.test', current: false }], grok: [{ email: 'g@x.test', current: true }], codex: { email: 'c@x.test' } }
  assert.deepEqual(unreportedLogins(roster, ME, now), ['grok\ng@x.test', 'codex\nc@x.test'])
  assert.deepEqual(unreportedLogins(roster, ME, { codex: { email: '', mode: 'api_key' } }), [])
  assert.deepEqual(unreportedLogins(null, ME, now), [])
  assert.deepEqual(unreportedLogins(roster, '', now), [])
})
