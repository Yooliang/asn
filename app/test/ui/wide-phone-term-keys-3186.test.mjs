import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { rig } from '../helpers/narrow-sheet-rig.mjs'
import { makeHost, setHost, host as originalHost } from '../../ui/lib/core/host.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { AsnUrlsDrawer } = await import('../../ui/parts/urls-drawer.mjs')
const { useNarrowChat } = await import('../../ui/pages/list/use-narrow-chat.mjs')

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const A = 'https://claude.ai/oauth/authorize?code=true&state=s'
const B = 'https://platform.claude.com/code/session_01AbCdEf'
const screen = { text: `步驟 1\r\n  ${A}\r\n\r\n步驟 2\r\n  ${B}\r\n`, cols: 200 }
const FRIEND = { id: 'M2/p1', node: 'M2', agent: 'a', nick: '小乙', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20), device: '家用機' }
const OTHER = { ...FRIEND, id: 'M2/p2', agent: 'b', nick: '小丙', partnerId: 'p_' + 'b'.repeat(20) }

const html = read('ui/pages/list/list.html')
const DRAWER_TAG = html.match(/<asn-urls-drawer [^>]*><\/asn-urls-drawer>/)?.[0] ?? ''

let R = null, narrowApi = null, paneRef = null, tabs = null
const host = isPhone => ({
  components: { ChatPane, AsnUrlsDrawer },
  setup() {
    const V = globalThis.Vue
    const chatPaneEl = V.ref(null); paneRef = chatPaneEl
    const ui = V.reactive({ active: FRIEND.id }); tabs = ui
    const narrow = V.reactive(useNarrowChat({
      ui, paneOnly: V.ref(''), mergedTabs: V.ref([FRIEND, OTHER]), skin: V.ref('aero'), askBox: V.ref(null), paneOf: id => (id === FRIEND.id ? chatPaneEl.value : null),
      opsCtx: V.computed(() => ({})), refreshOpsCtx: () => {}, runOp: () => {}, openGroup: () => {}, isPhone, caps: isPhone ? capsAndroid : capsDesktop,
      sheetNav: R.sheetNav,
    }))
    narrowApi = narrow
    const hub = { subscribe: () => () => {}, readyFor: async () => {}, emit() {} }
    const remoteViewApi = { available: async () => true, start: async () => ({ id: 'rv1', expires_s: 9999 }), stop: async () => {}, pause: async () => {} }
    return { narrow, hub, remoteViewApi, friend: FRIEND, chatPaneEl }
  },
  template: `<div class="host"><chat-pane ref="chatPaneEl" :friend="friend" :log="[]" self-node="M1" :remote-view-api="remoteViewApi" :event-hub="hub" :view-active="true" v-bind="narrow.paneProps" @urls-open="narrow.openUrls"></chat-pane>${DRAWER_TAG}</div>`,
})

async function setup(isPhone = true) {
  const opens = []
  setHost(makeHost({ core: { invoke: async (cmd, args) => { if (cmd === 'open_link') opens.push(args.url) } } }))
  globalThis.Terminal = class { attachCustomWheelEventHandler() {} open() {} onData() {} write() {} dispose() {} }
  R = rig()
  R.env.column = ''
  const m = mountComponent(host(isPhone))
  await settle(m)
  paneRef.value.remoteOn = true; await settle(m)
  paneRef.value.onRemoteScreen(screen); await settle(m)
  const end = () => { m.unmount(); R.end(); delete globalThis.Terminal; setHost(originalHost) }
  return { m, opens, end }
}
const rows = m => m.findAll('.m-ops-item', m.document.body)

test('寬版手機看畫面時有按鍵列，兩個網址的長鈕按了升起清單，點一列開那一個', async () => {
  const t = await setup()
  try {
    assert.ok(t.m.find('.chatpane .m-term-keys'), '寬版手機要有按鍵列')
    assert.ok(t.m.find('.m-term-keys .k-enter'))
    await t.m.trigger(t.m.find('.m-term-login'), 'click'); await settle(t.m)
    assert.equal(narrowApi.urlsOpen, true)
    assert.equal(rows(t.m).length, 2)
    await t.m.trigger(rows(t.m)[1], 'click'); await settle(t.m)
    assert.deepEqual(t.opens, [B])
    assert.equal(rows(t.m).length, 0)
  } finally { t.end() }
})

test('寬版手機清單開著按系統返回，只收清單、不開網址', async () => {
  const t = await setup()
  try {
    await t.m.trigger(t.m.find('.m-term-login'), 'click'); await settle(t.m)
    assert.equal(R.nav.sheet, 'linkpick')
    R.press(); await settle(t.m)
    assert.equal(narrowApi.urlsOpen, false)
    assert.equal(rows(t.m).length, 0)
    assert.equal(R.nav.sheet, '')
    assert.ok(t.m.find('.m-term-keys'), '畫面和按鍵列還在')
    assert.deepEqual(t.opens, [])
  } finally { t.end() }
})

test('寬版手機清單開著時換分頁，清單收掉', async () => {
  const t = await setup()
  try {
    await t.m.trigger(t.m.find('.m-term-login'), 'click'); await settle(t.m)
    assert.equal(narrowApi.urlsOpen, true)
    tabs.active = OTHER.id; await settle(t.m)
    assert.equal(narrowApi.urlsOpen, false)
    assert.equal(rows(t.m).length, 0)
  } finally { t.end() }
})

test('電腦看畫面不放按鍵列', async () => {
  const t = await setup(false)
  try {
    assert.ok(paneRef.value.remoteShown, '電腦這邊畫面有開起來')
    assertNoEl(t.m, '.m-term-keys')
  } finally { t.end() }
})

test('清單抽屜掛在窄版夥伴段落外面，按鍵列樣式跟著對話框走', () => {
  const stack = html.slice(html.indexOf('<div class="chat-stack" :class="narrow.stackClass">'))
  const friendBlock = stack.slice(stack.indexOf('<template v-if="narrow.friend">'), stack.indexOf('</template>', stack.indexOf('<template v-if="narrow.friend">')))
  assert.ok(friendBlock.includes('asn-phone-chat-head'), '窄版夥伴段落有取到')
  assert.doesNotMatch(friendBlock, /asn-urls-drawer/)
  assert.ok(DRAWER_TAG)
  const css = read('ui/themes/base/mobile.css').split('\n').filter(l => /\.m-term-(keys|key|sub|copy|login|copied|count)\b/.test(l))
  assert.ok(css.length >= 10)
  for (const line of css) assert.doesNotMatch(line, /\.m-chat \.m-term-/, line.slice(0, 60))
})
