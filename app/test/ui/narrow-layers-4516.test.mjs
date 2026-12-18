import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Window } from 'happy-dom'
import { cases } from '../partner-menu-cases.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { styleCss } from '../helpers/ui-css.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'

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

test('#4516 #4954 窄版：兩層一直排在原位，切畫面只換看不看得見，不換定位也不換排版', () => {
  const keys = ['display', 'position', 'top', 'bottom', 'left', 'right']
  for (const skin of ['aero', 'modern', 'line']) {
    const list = layers('only-list', skin), chat = layers('only-chat', skin)
    for (const k of keys) {
      assert.equal(list.chat[k], chat.chat[k], `${skin} 聊天區 ${k}`)
      assert.equal(list.body[k], chat.body[k], `${skin} 名單本體 ${k}`)
    }
    assert.equal(list.chat.position, 'absolute', skin)
    assert.equal(list.chat.display, 'flex', skin)
    assert.equal(list.chat.top, skin === 'line' ? '0px' : skin === 'modern' ? '40px' : '32px', skin)
    assert.equal(list.chat.visibility, 'hidden', skin)
    assert.equal(chat.chat.visibility, 'visible', skin)
    assert.equal(chat.body.visibility, 'hidden', skin)
    assert.notEqual(chat.tabs.display, 'none', skin)
    assert.notEqual(chat.tabs.visibility, 'hidden', skin)
  }
  assert.equal(layers('only-list nsw-chat-peek').chat.visibility, 'visible')
  assert.equal(layers('only-chat nsw-chat-peek').body.visibility, 'visible')
})

test('#4516 窄版不在對話畫面時聊天區已經是手機樣式，但不算正在看', async () => {
  const c = new Map(cases().map(x => [x.name, x])).get('claude|idle|P|ok')
  const paneOnly = ref('list')
  let refreshed = 0
  const n = useNarrowChat({
    ui: reactive({ active: c.friend.id }), paneOnly, mergedTabs: ref([c.friend]), skin: ref('line'), askBox: ref(null), paneOf: () => null,
    opsCtx: computed(() => c.ctx), refreshOpsCtx: () => { refreshed++ }, runOp: () => {}, openGroup: () => {}, voice: { state: { mic: { phase: 'idle' }, tts: { error: '' } }, speak() {} }, isPhone: true, caps: capsAndroid,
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

test('#4516 #4954 清新外觀的對話畫面：底部分頁列只藏不拆，對話鋪到底；手指拖著往回滑時分頁列跟名單一起露出', () => {
  const view = (cls, extra = '') => {
    const doc = new Window({ url: 'http://localhost/' }).document
    const style = doc.createElement('style'); style.textContent = styleCss() + read('themes/line/line.css'); doc.head.appendChild(style)
    doc.documentElement.dataset.skin = 'line'
    doc.body.innerHTML = `<div class="shell merged narrow-frame ${cls}" ${extra}><div class="pane list-pane"><div class="m-tabs"></div><div class="body"></div></div><section class="chat-area"></section></div>`
    const of = sel => doc.defaultView.getComputedStyle(doc.querySelector(sel))
    return { tabs: of('.m-tabs'), chat: of('.chat-area') }
  }
  const line = view('only-chat', 'data-line-chat=""')
  assert.notEqual(line.tabs.display, 'none')
  assert.equal(line.tabs.visibility, 'hidden')
  assert.equal(line.chat.bottom, '0px')
  assert.equal(view('only-chat nsw-chat-peek', 'data-line-chat=""').tabs.visibility, 'hidden')
  assert.equal(view('only-chat nsw-chat-peek nsw-drag', 'data-line-chat=""').tabs.visibility, 'visible')
  assert.equal(view('only-chat').chat.bottom, '58px')
})

test('#4954 對話畫面的聊天區平常不另起疊層：裡面的遮罩與選單要蓋得住上方分頁列；只有滑動預覽時才墊高', () => {
  assert.ok(['', 'auto'].includes(layers('only-chat').chat.zIndex))
  assert.equal(layers('only-chat nsw-chat-peek').chat.zIndex, '2')
  assert.equal(layers('only-list nsw-chat-peek').chat.zIndex, '2')
})

test('#4954 滑動預覽時看到的就是放開後的樣子：現代外觀輸入列的排法、對話區底色，預覽與對話頁一致', () => {
  const view = (skin, cls) => {
    const doc = new Window({ url: 'http://localhost/' }).document
    const style = doc.createElement('style'); style.textContent = styleCss() + read('themes/modern/modern.css'); doc.head.appendChild(style)
    doc.documentElement.dataset.skin = skin
    doc.body.innerHTML = `<div class="shell merged narrow-frame ${cls}"><div class="pane list-pane"><div class="m-tabs"></div><div class="body"></div></div><section class="chat-area"><div class="compose-main"></div></section></div>`
    const of = sel => doc.defaultView.getComputedStyle(doc.querySelector(sel))
    return { compose: of('.compose-main'), chat: of('.chat-area') }
  }
  const peek = view('modern', 'only-list nsw-chat-peek'), landed = view('modern', 'only-chat')
  assert.equal(peek.compose.flexWrap, landed.compose.flexWrap)
  const back = view('aero', 'only-chat nsw-chat-peek').chat.backgroundColor
  assert.ok(back && back !== 'rgba(0, 0, 0, 0)' && back !== 'transparent', back)
  assert.equal(back, view('aero', 'only-list nsw-chat-peek').chat.backgroundColor)
})
