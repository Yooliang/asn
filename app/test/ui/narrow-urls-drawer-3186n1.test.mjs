import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { chatNav, initialNav } from '../../ui/lib/mobile/mobile.mjs'
import { createMobileNav } from '../../ui/lib/mobile/mobile-nav.mjs'
import { makeHost, setHost, host as originalHost } from '../../ui/lib/core/host.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { AsnUrlsDrawer } = await import('../../ui/parts/urls-drawer.mjs')
const { useNarrowChat } = await import('../../ui/pages/list/use-narrow-chat.mjs')
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const A = 'https://claude.ai/oauth/authorize?code=true&state=s'
const B = 'https://platform.claude.com/code/session_01AbCdEf'
const screen = (...urls) => ({ text: urls.map((u, i) => `步驟 ${i + 1}\r\n  ${u}\r\n`).join('\r\n'), cols: 200 })
const FRIEND = { id: 'M2/p1', node: 'M2', agent: 'a', nick: '小乙', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20), device: '家用機' }

const html = read('ui/pages/list/list.html')
const DRAWER_TAG = html.match(/<asn-urls-drawer [^>]*><\/asn-urls-drawer>/)?.[0] ?? ''
const PANE_TAG = html.match(/<chat-pane [^]*?<\/chat-pane>/)?.[0] ?? ''
const URLS_OPEN_ATTR = PANE_TAG.match(/@urls-open="[^"]*"/)?.[0] ?? ''

function makeRig(V) {
  const entries = [{ state: initialNav() }]; let idx = 0; const queue = []
  const history = {
    pushState(s) { entries.splice(idx + 1); entries.push({ state: structuredClone(s) }); idx = entries.length - 1 },
    replaceState(s) { entries[idx] = { state: structuredClone(s) } },
    back() { queue.push(-1) },
    go(d) { if (d) queue.push(d) },
  }
  const nav = V.reactive(initialNav()), st = { fourth: null }
  const gate = createMobileNav({ history, nav, st })
  const flush = () => { while (queue.length) { const d = queue.shift(); const to = Math.max(0, Math.min(entries.length - 1, idx + d)); if (to === idx) continue; idx = to; gate.onPop(structuredClone(entries[idx].state)) } }
  gate.go(chatNav())
  return { nav, gate, history, flush, depth: () => idx, pending: () => queue.length, press: () => { history.back(); flush() } }
}

let R = null, narrowApi = null, paneRef = null
const Host = {
  components: { ChatPane, AsnUrlsDrawer },
  setup() {
    const V = globalThis.Vue
    const chatPaneEl = V.ref(null); paneRef = chatPaneEl
    const ui = V.reactive({ active: FRIEND.id })
    const narrow = V.reactive(useNarrowChat({
      ui, paneOnly: V.ref('chat'), mergedTabs: V.ref([FRIEND]), skin: V.ref('aero'), askBox: V.ref(null), paneOf: () => chatPaneEl.value,
      opsCtx: V.computed(() => ({})), refreshOpsCtx: () => {}, runOp: () => {}, openGroup: () => {}, isPhone: true,
      sheetNav: { nav: R.nav, push: sheet => R.gate.go({ tab: R.nav.tab, sheet }), gate: R.gate },
    }))
    narrowApi = narrow
    const hub = { subscribe: () => () => {}, readyFor: async () => {}, emit() {} }
    const remoteViewApi = { available: async () => true, start: async () => ({ id: 'rv1', expires_s: 9999 }), stop: async () => {}, pause: async () => {} }
    return { narrow, hub, remoteViewApi, friend: FRIEND, chatPaneEl }
  },
  template: `<div class="host"><chat-pane ref="chatPaneEl" :friend="friend" :log="[]" :no-bar="true" self-node="M1" :remote-view-api="remoteViewApi" :event-hub="hub" :view-active="true" ${URLS_OPEN_ATTR} v-bind="narrow.paneProps"></chat-pane>${DRAWER_TAG}</div>`,
}

async function setup(...urls) {
  const opens = []
  setHost(makeHost({ core: { invoke: async (cmd, args) => { if (cmd === 'open_link') opens.push(args.url) } } }))
  globalThis.Terminal = class { attachCustomWheelEventHandler() {} open() {} onData() {} write() {} dispose() {} }
  R = makeRig(probe.Vue)
  Object.defineProperty(globalThis, 'history', { value: R.history, configurable: true, writable: true })
  const m = mountComponent(Host)
  await settle(m)
  paneRef.value.remoteOn = true; await settle(m)
  paneRef.value.onRemoteScreen(screen(...urls)); await settle(m)
  const end = () => { m.unmount(); delete globalThis.history; delete globalThis.Terminal; setHost(originalHost) }
  return { m, opens, end }
}
const rows = m => m.findAll('.m-ops-item')
const tapLong = async m => { await m.trigger(m.find('.m-term-login'), 'click'); await settle(m) }

test('接線標記：list.html 掛了網址抽屜與 @urls-open，抽屜走共用外殼（不是手寫的 m-ops）', () => {
  assert.ok(DRAWER_TAG.includes('narrow.urlsOpen && narrow.urlsView'), '抽屜標記有取到')
  assert.equal(URLS_OPEN_ATTR, '@urls-open="narrow.openUrls"')
  assert.match(read('ui/parts/urls-drawer.mjs'), /<asn-dialog layout="stack"/)
})

test('清單頁窄版：畫面上有兩個網址時按長鈕，升起抽屜、一列一個網址、有取消；沒按之前沒有抽屜', async () => {
  const t = await setup(A, B)
  try {
    assert.equal(paneRef.value.urlRow.kind, 'many')
    assertNoEl(t.m, '.m-ops', '還沒按之前抽屜沒開')
    await tapLong(t.m)
    assert.equal(narrowApi.urlsOpen, true)
    assert.equal(t.m.find('.m-ops-h').textContent, '要開哪個連結？')
    assert.deepEqual(rows(t.m).map(r => r.textContent), ['claude.ai/oauth/authorize', 'platform.claude.com/code/session_01AbCdEf'])
    assert.equal(t.m.find('.m-ops-cancel').textContent, '取消')
    assert.equal(R.nav.sheet, 'linkpick'); assert.equal(R.depth(), 2, '開抽屜多一筆記錄')
    assert.deepEqual(t.opens, [], '開抽屜不會開網址')
  } finally { t.end() }
})

test('點某一列：開的是那一個網址（走 open_link）、抽屜收起、記錄退回一筆、只開一次', async () => {
  const t = await setup(A, B)
  try {
    await tapLong(t.m)
    await t.m.trigger(rows(t.m)[1], 'click')
    assert.equal(rows(t.m).length, 0, '點下去抽屜馬上收起，沒有第二次點的機會')
    assert.deepEqual(t.opens, [B])
    assert.equal(R.pending(), 1, '只叫退一筆')
    R.flush(); await settle(t.m)
    assertNoEl(t.m, '.m-ops'); assert.deepEqual([R.nav.sheet, R.nav.chat, R.depth()], ['', true, 1], '還在同一個對話')
  } finally { t.end() }
})

test('取消鈕與系統返回鍵：只收抽屜、不開網址、留在對話', async () => {
  const t = await setup(A, B)
  try {
    await tapLong(t.m)
    await t.m.trigger(t.m.find('.m-ops-cancel'), 'click')
    R.flush(); await settle(t.m)
    assertNoEl(t.m, '.m-ops'); assert.deepEqual([R.nav.sheet, R.nav.chat, R.depth()], ['', true, 1])
    await tapLong(t.m)
    R.press(); await settle(t.m)
    assertNoEl(t.m, '.m-ops'); assert.deepEqual([R.nav.sheet, R.nav.chat, R.depth()], ['', true, 1])
    assert.deepEqual(t.opens, [])
  } finally { t.end() }
})

test('只有一個網址：按長鈕直接開、不升起抽屜', async () => {
  const t = await setup(A)
  try {
    assert.equal(paneRef.value.urlRow.kind, 'one')
    await tapLong(t.m)
    assertNoEl(t.m, '.m-ops'); assert.deepEqual(t.opens, [A]); assert.equal(R.depth(), 1)
  } finally { t.end() }
})

test('窄版瀏覽記錄：在對話那一筆上再推一筆抽屜記錄、返回只退掉抽屜；沒進對話就不推', async () => {
  const { createNarrowBack } = await import('../../ui/lib/roster/narrow-back.mjs')
  const entries = [{ state: null }]; let idx = 0
  const history = {
    get state() { return entries[idx].state },
    pushState(s) { entries.splice(idx + 1); entries.push({ state: structuredClone(s) }); idx = entries.length - 1 },
    back() { idx -= 1; queueMicrotask(() => back.onPop(entries[idx].state)) },
  }
  const seen = []
  const back = createNarrowBack({ history, isNarrow: () => true, column: () => 'chat', hasChat: () => true, showList() {}, showChat() {}, setSheet: r => seen.push(r) })
  assert.equal(back.pushSheet('linkpick'), false, '還沒進對話，不推')
  back.enter()
  assert.equal(back.pushSheet('linkpick'), true)
  assert.deepEqual([entries.length, seen], [3, ['linkpick']])
  history.back()
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(seen, ['linkpick', ''])
  assert.equal(back.pushed(), true, '退掉的是抽屜那一筆，對話那一筆還在')
})
