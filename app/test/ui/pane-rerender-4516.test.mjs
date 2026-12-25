import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { useDeskAsk } = await import('../../ui/pages/list/use-desk-ask.mjs')
probe.unmount()

const read = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8')
const PANE_TAG = read('pages/list/list.html').match(/<chat-pane v-for="t in mergedTabs"[\s\S]*?<\/chat-pane>/)[0]
const friendOf = id => ({ id, node: 'M1', agent: id, nick: id, engine: 'claude', status: 'idle' })
const noop = () => {}
const NAMES = ['a', 'g_1']

function openList() {
  const renders = {}, nodes = {}
  let s = null
  const Pane = {
    props: ChatPane.props,
    emits: ChatPane.emits,
    render() {
      renders[this.friend.id] = (renders[this.friend.id] ?? 0) + 1
      return globalThis.Vue.h('div', { class: 'pane', ref: el => { if (el) nodes[this.friend.id] = el } }, String((this.log?.length ?? 0) + (this.roomCards?.length ?? 0)))
    },
  }
  const Page = {
    components: { ChatPane: Pane },
    template: `<div><i>{{ tick }}</i>${PANE_TAG}</div>`,
    setup() {
      const { reactive, ref, computed, toRefs } = globalThis.Vue
      const tabs = [friendOf('M1/a'), friendOf('r:g_1')]
      s = reactive({ tick: 0, view: 'chat', ui: { active: 'M1/a', mode: 'merged', toolbar: true }, logs: {}, askBox: null, askBody: null })
      const desk = useDeskAsk({ view: ref('list'), paneOnly: ref(''), pendingRows: ref([]), ui: s.ui, friends: ref([]), selfNode: 'n', signedIn: () => true, say: noop, hub: { on: noop, emit: noop } })
      const still = {
        me: {}, meAv: '', eventHub: {}, skin: 'aero', voice: null, paneNames: () => NAMES, selfNode: 'n', lookNow: {}, paneOnly: '', sideFolded: false, sideLocked: false,
        chatBarApi: {}, termViewApi: {}, remoteViewApi: {}, remoteInputApi: {}, remotePiModelsFor: noop, beingViewed: [], listScreen: {}, peerVerify: null,
        hub: reactive({ st: { cards: {}, readErr: {} }, cardViewOf: () => null }), photoApi: {}, shotApi: {}, usageApi: {}, usageAccount: '', compactLimit: 0, opRunner: { hold: noop, release: noop },
        narrow: { viewActive: () => true, paneProps: {}, openUsage: noop, openUrls: noop, onViewer: noop },
        openMember: noop, backToList: noop, stopBeingViewed: noop, opNoteOf: () => '', opRun: { handing: {} }, avOf: () => '', openGroupMenu: noop, decideCard: noop, submitCard: noop, skipCard: noop, retryRoom: noop, loadOlder: noop,
        setPaneCall: noop, sendTo: noop, nudgeTo: noop, addBarRecord: noop, sendAttachTo: noop, toggleDp: noop, openAskTerm: noop,
      }
      return { ...toRefs(s), ...still, wideLogs: reactive({}), mergedTabs: computed(() => tabs), paneRef: desk.paneRef }
    },
  }
  const realInterval = globalThis.setInterval
  globalThis.setInterval = () => 0
  let m
  try { m = mountComponent(Page) } finally { globalThis.setInterval = realInterval }
  const settle = async () => { await m.Vue.nextTick(); await m.Vue.nextTick() }
  const during = async change => {
    for (const k of Object.keys(renders)) delete renders[k]
    change()
    await settle()
    return { ...renders }
  }
  return { m, s, during, nodes }
}

test('#4516 名單頁別處變動（點設定再返回）時，對話窗一次都不重畫', async () => {
  const p = openList()
  assert.deepEqual(await p.during(() => { p.s.tick++ }), {})
  assert.deepEqual(await p.during(() => { p.s.tick++ }), {})
  p.m.unmount()
})

test('#4516 對話來了新訊息：只有那一個分頁重畫', async () => {
  const p = openList()
  assert.deepEqual(await p.during(() => { p.s.logs['M1/a'] = [{ k: 'them', text: '到了' }] }), { 'M1/a': 1 })
  assert.equal(p.nodes['M1/a'].textContent, '1')
  assert.deepEqual(await p.during(() => { p.s.logs['M1/a'] = [...p.s.logs['M1/a'], { k: 'me', text: '收到' }] }), { 'M1/a': 1 })
  assert.equal(p.nodes['M1/a'].textContent, '2')
  p.m.unmount()
})

test('#4516 切換分頁：藏起來的掛上 pane-off（真的藏住），選項框只跟著目前分頁', async () => {
  const p = openList()
  const off = () => Object.fromEntries(Object.entries(p.nodes).map(([id, el]) => [id, el.classList.contains('pane-off')]))
  assert.deepEqual(off(), { 'M1/a': false, 'r:g_1': true })
  await p.during(() => { p.s.ui.active = 'r:g_1' })
  assert.deepEqual(off(), { 'M1/a': true, 'r:g_1': false })
  assert.deepEqual(await p.during(() => { p.s.askBox = { title: '等待選擇' } }), { 'r:g_1': 1 })
  await p.during(() => { p.s.view = 'home' })
  assert.deepEqual(off(), { 'M1/a': true, 'r:g_1': true })
  assert.match(read('parts/style-shell.css'), /\.pane\.pane-off\{display:none !important\}/)
  p.m.unmount()
})

test('#4516 對話窗收到 ask-box 就畫出框，按鈕送出 ask-open', async () => {
  const m = mountComponent(ChatPane, V => V.reactive({ friend: friendOf('M1/a'), log: [], askBox: { title: '等待選擇', open: '開啟終端選擇' } }))
  await m.Vue.nextTick()
  m.trigger(m.find('.asn-askbox-go'), 'click')
  assert.equal(m.emitted('ask-open').length, 1)
  m.unmount()
})
