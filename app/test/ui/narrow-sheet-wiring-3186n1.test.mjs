import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { makeHost, setHost, host as originalHost } from '../../ui/lib/core/host.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const opens = []
setHost(makeHost({
  core: {
    invoke: async (cmd, args) => {
      if (cmd === 'startup_info') return { node: 'M1', window_name: 'w', old_names: [], poll_ms: 1000, roster_ms: 1000, version: '0.0.0', platform: 'windows', shot: true }
      if (cmd === 'open_link') opens.push(args.url)
      return null
    },
  },
}))
const realInterval = globalThis.setInterval
globalThis.setInterval = (...a) => { const t = realInterval(...a); t?.unref?.(); return t }

const entries = [{ state: null }]
let idx = 0
const queue = []
const fakeHistory = {
  get state() { return entries[idx].state },
  pushState(s) { entries.splice(idx + 1); entries.push({ state: structuredClone(s) }); idx = entries.length - 1 },
  replaceState(s) { entries[idx] = { state: structuredClone(s) } },
  back() { queue.push(-1) },
  go(d) { if (d) queue.push(d) },
}
Object.defineProperty(window, 'history', { value: fakeHistory, configurable: true })
Object.defineProperty(globalThis, 'history', { value: fakeHistory, configurable: true, writable: true })
const flush = () => {
  while (queue.length) {
    const to = Math.max(0, Math.min(entries.length - 1, idx + queue.shift()))
    if (to === idx) continue
    idx = to
    window.dispatchEvent(Object.assign(new window.Event('popstate'), { state: structuredClone(entries[idx].state) }))
  }
}

const roster = await import('../../ui/pages/list/core-roster.mjs')
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { AsnUrlsDrawer } = await import('../../ui/parts/urls-drawer.mjs')
const { useNarrowChat } = await import('../../ui/pages/list/use-narrow-chat.mjs')
const { ui, win, pane, narrowBack, narrowFourth, narrowFourthSt, narrowSheetNav, narrowSheetGate, pushNarrowSheet } = roster
globalThis.setInterval = realInterval

after(() => {
  setHost(originalHost)
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const A = 'https://claude.ai/oauth/authorize?code=true&state=s'
const B = 'https://platform.claude.com/code/session_01AbCdEf'
const screen = (...urls) => ({ text: urls.map((u, i) => `步驟 ${i + 1}\r\n  ${u}\r\n`).join('\r\n'), cols: 200 })
const FRIEND = { id: 'M2/p1', node: 'M2', agent: 'a', nick: '小乙', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20), device: '家用機' }

function goNarrow() {
  ui.mode = 'merged'
  win.width = 400
  ui.tabs = [FRIEND.id]
  ui.active = FRIEND.id
  pane.showList = false
}

let narrowApi = null
let paneRef = null
const Host = {
  components: { ChatPane, AsnUrlsDrawer },
  setup() {
    const V = globalThis.Vue
    const chatPaneEl = V.ref(null)
    paneRef = chatPaneEl
    const narrow = V.reactive(useNarrowChat({
      ui, paneOnly: V.ref('chat'), mergedTabs: V.ref([FRIEND]), skin: V.ref('aero'), askBox: V.ref(null), paneOf: () => chatPaneEl.value,
      opsCtx: V.computed(() => ({})), refreshOpsCtx: () => {}, runOp: () => {}, openGroup: () => {}, isPhone: true, caps: capsAndroid,
      sheetNav: { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate },
    }))
    narrowApi = narrow
    const hub = { subscribe: () => () => {}, readyFor: async () => {}, emit() {} }
    const remoteViewApi = { available: async () => true, start: async () => ({ id: 'rv1', expires_s: 9999 }), stop: async () => {}, pause: async () => {} }
    return { narrow, hub, remoteViewApi, friend: FRIEND, chatPaneEl }
  },
  template: `<div class="host"><chat-pane ref="chatPaneEl" :friend="friend" :log="[]" :no-bar="true" self-node="M1" :remote-view-api="remoteViewApi" :event-hub="hub" :view-active="true" @urls-open="narrow.openUrls" v-bind="narrow.paneProps"></chat-pane><asn-urls-drawer v-if="narrow.urlsOpen && narrow.urlsView" :view="narrow.urlsView" @pick="narrow.pickUrls" @close="narrow.closeUrls"></asn-urls-drawer></div>`,
}

async function setup() {
  globalThis.Terminal = class { attachCustomWheelEventHandler() {} open() {} onData() {} write() {} dispose() {} }
  const m = mountComponent(Host)
  await settle(m)
  paneRef.value.remoteOn = true; await settle(m)
  paneRef.value.onRemoteScreen(screen(A, B)); await settle(m)
  const end = () => { m.unmount(); delete globalThis.Terminal }
  return { m, end }
}
const tapLong = async m => { await m.trigger(m.find('.m-term-login'), 'click'); await settle(m) }

test('清單頁真的接法：進對話後開網址抽屜，瀏覽記錄多一筆 asnNarrowSheet、narrowSheetNav 記下；返回鍵只收抽屜、人還在對話', async () => {
  goNarrow()
  narrowBack.enter()
  flush()
  assert.equal(narrowBack.pushed(), true)
  const before = idx
  const t = await setup()
  try {
    await tapLong(t.m)
    assert.equal(idx, before + 1, '推了一筆')
    assert.equal(entries.at(-1).state.asnNarrowSheet, 'linkpick')
    assert.equal(narrowSheetNav.sheet, 'linkpick')
    assert.equal(narrowApi.urlsOpen, true)
    window.history.back(); flush(); await settle(t.m)
    assert.equal(narrowSheetNav.sheet, '', 'popstate 之後記錄清空')
    assertNoEl(t.m.document.body, '.m-ops', '抽屜收起')
    assert.deepEqual([narrowBack.pushed(), pane.showList], [true, false], '還在對話')
    assert.deepEqual(opens, [])
  } finally { t.end() }
})

test('從抽屜點某一列：開那個網址、記錄退一筆、人還在對話', async () => {
  goNarrow()
  const t = await setup()
  try {
    const before = idx
    await tapLong(t.m)
    assert.equal(idx, before + 1)
    await t.m.trigger(t.m.findAll('.m-ops-item', t.m.document.body)[1], 'click')
    flush(); await settle(t.m)
    assert.deepEqual(opens.slice(-1), [B])
    assert.equal(narrowSheetNav.sheet, '')
    assert.equal(idx, before, '退回抽屜之前那一筆')
    assert.equal(pane.showList, false)
  } finally { t.end() }
})

test('瀏覽記錄上沒有對話那一筆時（重開後直接在對話）：抽屜照樣有自己的記錄，返回鍵收得掉、不會被當成回名單', async () => {
  while (idx > 0) { fakeHistory.back(); flush() }
  entries.splice(1)
  goNarrow()
  assert.equal(narrowBack.pushed(), false)
  const t = await setup()
  try {
    await tapLong(t.m)
    assert.equal(narrowSheetNav.sheet, 'linkpick', '記錄有推')
    assert.equal(entries.at(-1).state.asnNarrowSheet, 'linkpick')
    window.history.back(); flush(); await settle(t.m)
    assertNoEl(t.m.document.body, '.m-ops', '返回鍵把抽屜收掉')
    assert.equal(pane.showList, false, '沒有把人退到名單')
  } finally { t.end() }
})

test('narrowSheetGate：回名單退記錄中、內頁退記錄中都算忙，退完才不忙；whenSettled 等兩邊', async () => {
  goNarrow()
  narrowBack.enter(); flush()
  assert.equal(narrowSheetGate.busy(), false)
  narrowBack.back()
  assert.equal(narrowSheetGate.busy(), true, '回名單的記錄還沒退完')
  flush()
  assert.equal(narrowSheetGate.busy(), false)
  pane.showList = true
  assert.equal(narrowFourth.open({ kind: 'setting', cat: 'me' }), true)
  assert.equal(narrowFourthSt.viewing, true)
  assert.equal(narrowFourth.leave(), true)
  assert.equal(narrowSheetGate.busy(), true, '內頁的記錄還沒退完')
  let settled = false
  void narrowSheetGate.whenSettled().then(() => { settled = true })
  await new Promise(r => setTimeout(r, 0))
  assert.equal(settled, false)
  flush()
  await new Promise(r => setTimeout(r, 0))
  assert.equal(narrowSheetGate.busy(), false)
  assert.equal(settled, true)
})
