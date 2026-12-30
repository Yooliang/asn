import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AGENT_INSTALL_UI, FLAGS, agentInstallUiOn } from '../../ui/lib/core/flags.mjs'
import { GUIDE_VENDORS, guideRows, localVendorStates } from '../../ui/lib/device/new-computer-guide.mjs'
import { createNarrowGoto } from '../../ui/lib/roster/narrow-goto.mjs'
import { createNarrowFourth, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { createNarrowBack } from '../../ui/lib/roster/narrow-back.mjs'
import probe, { NARROW_INSTALL_TOOLS } from '../smoke/probes/narrowInstallGoto.mjs'
import { injectSource, tableFor } from '../smoke/smoke-inject.mjs'

const devicesVoice = readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const withHook = (on, fn) => {
  const had = Object.prototype.hasOwnProperty.call(globalThis, '__smokeAgentInstallUi')
  const old = globalThis.__smokeAgentInstallUi
  if (on) globalThis.__smokeAgentInstallUi = true; else delete globalThis.__smokeAgentInstallUi
  try { return fn() } finally { if (had) globalThis.__smokeAgentInstallUi = old; else delete globalThis.__smokeAgentInstallUi }
}

test('_6860_安裝入口旗標_正式版關_只有冒煙掛勾能打開', () => {
  assert.equal(AGENT_INSTALL_UI, false)
  withHook(false, () => assert.equal(agentInstallUiOn(), false))
  withHook(true, () => assert.equal(agentInstallUiOn(), true))
  const [f] = FLAGS.filter(x => x.value === AGENT_INSTALL_UI && x.via?.includes('agentInstallUiOn'))
  assert.equal(f.purpose, '「安裝並登入」入口總開關')
  assert.ok(f.readers.includes('ui/pages/list/use-devices-voice.mjs'))
})

test('_6860_名單頁的引導卡經掛勾決定有沒有「安裝並登入」', () => {
  assert.match(devicesVoice, /guideRows\(\{ states: guideStates\.value, installUi: agentInstallUiOn\(\), installAvail:/)
  const installed = Object.fromEntries(GUIDE_VENDORS.map(v => [v.key, NARROW_INSTALL_TOOLS.tools.find(t => t.id === v.tool)?.binary_found === true]))
  const states = localVendorStates({ detected: true, accountsReady: true, installed, accounts: {} })
  const installAvail = Object.fromEntries(NARROW_INSTALL_TOOLS.tools.map(t => [t.id, t.install_available === true]))
  const claudeAction = on => withHook(on, () => guideRows({ states, installUi: agentInstallUiOn(), installAvail }).find(r => r.key === 'claude').action)
  assert.equal(claudeAction(false), null)
  assert.equal(claudeAction(true), 'install')
})

function fakeHistory() {
  const entries = [null]
  let index = 0
  const queue = []
  const h = {
    get state() { return entries[index] },
    onpop: () => {},
    pushState(state) { entries.splice(index + 1); entries.push(state); index++ },
    replaceState(state) { entries[index] = state },
    go(d) { queue.push(() => { index += d; h.onpop(entries[index]) }) },
    back() { h.go(-1) },
    async flush() { do { while (queue.length) queue.shift()(); await new Promise(r => setImmediate(r)) } while (queue.length) },
  }
  return h
}

function guideActRig({ narrow }) {
  const env = { column: 'list' }
  const history = fakeHistory()
  const st = narrowFourthState()
  const setSt = { acctTab: 'accounts' }
  const calls = []
  const col = () => (narrow ? env.column : '')
  const back = createNarrowBack({ history, isNarrow: () => narrow, column: col, hasChat: () => true, showList: () => { env.column = 'list' }, showChat: () => { env.column = 'chat' } })
  const fourth = createNarrowFourth({ history, st, isNarrow: () => narrow, column: col, showList: () => { env.column = 'list' } })
  history.onpop = s => { back.onPop(s); fourth.onPop(s) }
  const narrowGoto = createNarrowGoto({
    column: col, back: () => back.back(), settled: () => back.whenSettled(), fourth, st, setSt,
    openWide: (kind, key) => calls.push(['wide', kind, key]), showNoticeTab: () => calls.push(['tab']), shown: async () => calls.push(['shown']),
    hasDevice: () => false,
  })
  const body = devicesVoice.match(/^ {4}async function guideAct\(row\) \{[\s\S]*?\n {4}\}/m)[0]
  const guideAct = new Function('GUIDE_VENDORS', 'guideMsg', 'openGuideWindow', 'agentInstall', 'cliLoginApi', 'narrowGoto', `${body}\nreturn guideAct`)(
    GUIDE_VENDORS, { value: '' }, key => calls.push(['open', key]),
    { ask: async () => { calls.push(['ask']) }, openTerminal: async () => '' }, { login: async () => {} }, narrowGoto,
  )
  return { env, history, st, setSt, calls, fourth, guideAct }
}

test('_6860_窄版按「安裝並登入」先問安裝_再在名單欄開設備內頁_不開右邊窗格_返回回得去', async () => {
  const t = guideActRig({ narrow: true })
  const p = t.guideAct({ key: 'claude', action: 'install' })
  await t.history.flush(); await p; await t.history.flush()
  assert.deepEqual(t.calls, [['ask']])
  assert.equal(t.st.viewing, true)
  assert.equal(t.st.fourth.page.kind, 'acct')
  assert.equal(t.setSt.acctTab, 'devices')
  t.fourth.back()
  await t.history.flush()
  assert.equal(t.st.viewing, false)
  assert.equal(t.st.fourth, null)
})

test('_6860_寬版按「安裝並登入」照舊交給右邊窗格的設備頁', async () => {
  const t = guideActRig({ narrow: false })
  await t.guideAct({ key: 'claude', action: 'install' })
  assert.deepEqual(t.calls, [['ask'], ['wide', 'setting', 'devices']])
  assert.equal(t.st.fourth, null)
})

test('_6860_冒煙情境_360寬_打開掛勾_Claude可安裝_探測檢查名單欄內頁與返回', () => {
  const [sc] = probe.scenarios
  assert.equal(probe.key, 'narrowInstallGoto')
  assert.equal(sc.width, 360)
  assert.equal(sc.page, 'pages/list/list.html')
  assert.deepEqual(sc.probe, { narrowInstallGoto: true })
  const table = tableFor(sc)
  assert.equal(table.__agentInstallUi, true)
  assert.equal(JSON.parse(table.store_load.values.me).winMode, 'merged', '截圖比對會清掉本機設定，窄版要明講整合模式，不然按鈕會走分開視窗的 open_panel')
  assert.equal(table.store_load.values.onboard, JSON.stringify({ done: true }))
  const claude = table.ai_cli_detect.tools.find(x => x.id === 'claude')
  assert.equal(claude.binary_found, false)
  assert.equal(claude.install_available, true)
  assert.equal(probe.table({ state: { signedIn: true } }, table), undefined)
  assert.ok(injectSource({ __agentInstallUi: true }).includes('if (T.__agentInstallUi) globalThis.__smokeAgentInstallUi = true;'))
  const src = probe.source(sc.probe)
  for (const piece of ['安裝並登入', "getAttribute('data-kind') === 'acct'", '.chat-stack .set-pane', 'noScroll()', 'aria-label="返回"']) assert.ok(src.includes(piece), piece)
})
