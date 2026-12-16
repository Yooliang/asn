import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Window } from 'happy-dom'
import { cases } from '../partner-menu-cases.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { styleCss } from '../helpers/ui-css.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { useNarrowChat } = await import('../../ui/pages/list/use-narrow-chat.mjs')
const { reactive, ref, computed, nextTick } = probe.Vue
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')

function layers(shell, skin = 'aero') {
  const doc = new Window({ url: 'http://localhost/' }).document
  const style = doc.createElement('style'); style.textContent = styleCss(); doc.head.appendChild(style)
  doc.documentElement.dataset.skin = skin
  doc.body.innerHTML = `<div class="shell merged narrow-frame ${shell}"><div class="pane list-pane"><div class="m-tabs"></div><div class="body"></div></div><section class="chat-area"></section></div>`
  const of = sel => doc.defaultView.getComputedStyle(doc.querySelector(sel))
  return { chat: of('.chat-area'), body: of('.list-pane > .body'), tabs: of('.m-tabs') }
}

test('#4516 窄版：沒在看的那一層照樣排版、只是看不見，手指一動不用當場排版', () => {
  const list = layers('only-list'), chat = layers('only-chat')
  for (const [name, s] of [['名單畫面的聊天區', list.chat], ['對話畫面的名單本體', chat.body]]) {
    assert.equal(s.display, 'flex', name)
    assert.equal(s.visibility, 'hidden', name)
    assert.equal(s.position, 'absolute', name)
    assert.equal(s.top, '32px', name)
  }
  assert.notEqual(chat.tabs.display, 'none')
  for (const skin of ['modern', 'line']) assert.equal(layers('only-list', skin).chat.top, skin === 'line' ? '0px' : '40px', skin)
  assert.equal(layers('only-list nsw-chat-peek').chat.visibility, 'visible')
  assert.equal(layers('only-chat nsw-chat-peek').body.visibility, 'visible')
})

test('#4516 窄版不在對話畫面時聊天區已經是手機樣式，但不算正在看', async () => {
  const c = new Map(cases().map(x => [x.name, x])).get('claude|idle|P|ok')
  const paneOnly = ref('list')
  let refreshed = 0
  const n = useNarrowChat({
    ui: reactive({ active: c.friend.id }), paneOnly, mergedTabs: ref([c.friend]), skin: ref('line'), askBox: ref(null), paneOf: () => null,
    opsCtx: computed(() => c.ctx), refreshOpsCtx: () => { refreshed++ }, runOp: () => {}, openGroup: () => {}, voice: { state: { mic: { phase: 'idle' }, tts: { error: '' } }, speak() {} }, isPhone: true,
  })
  assert.equal(n.friend.value?.id, c.friend.id)
  assert.equal(n.stackClass.value['m-chat'], true)
  assert.equal(n.on.value, false)
  n.shakeFor(c.friend.id)
  assert.ok(!n.stackClass.value.shake)
  assert.equal(refreshed, 0)
  paneOnly.value = 'chat'; await nextTick()
  assert.equal(refreshed, 1)
  n.openOps(); paneOnly.value = 'list'; await nextTick()
  assert.equal(n.opsOpen.value, false)
  paneOnly.value = ''; await nextTick()
  assert.equal(n.friend.value, null)
  assert.equal(n.stackClass.value, null)
})

test('#4516 聊天區模板看的是「有沒有要顯示的夥伴」，不是「是不是正在對話畫面」', () => {
  const html = read('pages/list/list.html')
  assert.match(html, /<section class="chat-area" :class="\{ 'm-body': narrow\.friend \}"/)
  assert.match(html, /<div class="tabbar" role="tablist" v-if="!narrow\.friend && paneOnly !== 'list'"/)
  assert.match(html, /<template v-if="narrow\.friend">\s*<asn-phone-chat-head /)
})

test('#4516 拖動中不在最外層寫每次都變的樣式變數', () => {
  assert.doesNotMatch(read('pages/list/use-devices-voice.mjs'), /--nsw-x/)
})

test('#4516 清新外觀的對話畫面：名單窗格不當定位基準（它高度是 0），滑出去時名單本體鋪到底', () => {
  const view = (skin, extra = '') => {
    const doc = new Window({ url: 'http://localhost/' }).document
    const style = doc.createElement('style'); style.textContent = styleCss() + read('themes/line/line.css'); doc.head.appendChild(style)
    doc.documentElement.dataset.skin = skin
    doc.body.innerHTML = `<div class="shell merged narrow-frame only-chat nsw-chat-peek" ${extra}><div class="pane list-pane"><div class="m-tabs"></div><div class="body"></div></div><section class="chat-area"></section></div>`
    const of = sel => doc.defaultView.getComputedStyle(doc.querySelector(sel))
    return { pane: of('.list-pane'), body: of('.list-pane > .body') }
  }
  const line = view('line', 'data-line-chat=""')
  assert.equal(line.pane.position, 'static')
  assert.equal(line.body.bottom, '0px')
  assert.equal(view('line').body.bottom, '58px')
})
