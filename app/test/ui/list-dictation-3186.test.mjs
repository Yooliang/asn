import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'
import { createPhoneDictApi, createVoiceHold } from '../../ui/lib/mobile/phone-dictation.mjs'
import { createNarrowBack } from '../../ui/lib/roster/narrow-back.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')

function fakeHistory() {
  const stack = [null], on = { pop: () => {} }
  return {
    stack, on,
    get state() { return stack.at(-1) },
    pushState: s => stack.push(s),
    back() { stack.pop(); on.pop(stack.at(-1)) },
  }
}

function rig(V, history) {
  const went = []
  const nav = V.reactive({ sheet: '' })
  const back = createNarrowBack({ history, isNarrow: () => true, column: () => 'chat', hasChat: () => true, showList: () => went.push('list'), showChat: () => went.push('chat'), setSheet: s => { nav.sheet = s } })
  history.on.pop = state => back.onPop(state)
  back.enter()
  const hold = createVoiceHold({ nav, push: record => back.pushSheet(record), gate: { busy: back.busy, whenSettled: back.whenSettled } })
  return { went, hold }
}

function mounted() {
  const history = fakeHistory()
  let r = null
  const m = mountComponent({ setup() { r = rig(globalThis.Vue, history); return () => globalThis.Vue.h('i') } }, {}, { globals: { history } })
  return { ...r, history, stack: history.stack, m }
}

const settle = async m => { for (let i = 0; i < 4; i++) await m.nextTick() }

const shell = (awake = []) => ({
  call: { available: () => true, micState: () => 'granted', requestMic() {}, listen() {}, stopListen() {}, end() {}, onEvent: () => () => {} },
  keepAwake: on => awake.push(on),
})

test('#3186 l2 語音畫面開著時按返回只收語音畫面，對話留著', async () => {
  const r = mounted()
  try {
    let closed = 0
    const release = r.hold(() => { closed++; release() })
    assert.equal(r.stack.length, 3)
    await settle(r.m)
    r.history.back()
    await settle(r.m)
    assert.equal(closed, 1)
    assert.equal(r.stack.length, 2, '返回鍵收掉的那一筆不再退第二次')
    assert.deepEqual(r.went, ['chat'])
  } finally { r.m.unmount() }
})

test('#3186 l2 按鈕收畫面時把推的那一筆退掉，不觸發收起第二次', async () => {
  const r = mounted()
  try {
    let closed = 0
    const release = r.hold(() => { closed++ })
    await settle(r.m)
    release()
    await settle(r.m)
    assert.equal(r.stack.length, 2)
    assert.equal(closed, 0)
    assert.deepEqual(r.went, ['chat'])
  } finally { r.m.unmount() }
})

test('#3186 l2 沒有語音辨識服務就不給', () => {
  assert.equal(createPhoneDictApi({ shell: null, reactive: x => x }), null)
  assert.equal(createPhoneDictApi({ shell: { call: { available: () => false } }, reactive: x => x }), null)
})

function pane(props, sh) {
  const history = fakeHistory()
  let r = null, P = null
  const m = mountComponent(ChatPane, V => {
    r = rig(V, history)
    P = V.reactive({
      friend: { id: 'M1/p1', node: 'M1', agent: 'a', nick: '阿藍', engine: 'claude', status: 'idle' },
      log: [], noBar: true, phone: true, ...props,
      dictApi: { ...createPhoneDictApi({ shell: sh, reactive: V.reactive }), holdBack: r.hold },
    })
    return P
  }, { globals: { history } })
  return { ...r, history, stack: history.stack, m, P }
}

test('#3186 l2 窄版對話窗格拿到這份介面就有聽寫鈕與語音畫面', async () => {
  const awake = []
  const { m, history, stack, went } = pane({ active: true }, shell(awake))
  try {
    await settle(m)
    const mic = m.find('[aria-label="語音輸入"]')
    assert.ok(mic)
    await m.trigger(mic, 'click')
    await settle(m)
    assert.ok(m.find('.voice-screen', m.document.body))
    assert.deepEqual(awake, [true])
    history.back()
    await settle(m)
    assertNoEl(m.document.body, '.voice-screen')
    assert.deepEqual(awake, [true, false])
    assert.equal(stack.length, 2)
    assert.deepEqual(went, ['chat'])
  } finally { m.unmount() }
})

test('#3186 l2 語音開著時這一格不再是正在看的那位：畫面關、聽寫停、不寄出、字留在原本那位', async () => {
  const awake = [], calls = []
  let heard = null
  const sh = shell(awake)
  sh.call.onEvent = f => { heard = f; return () => { heard = null } }
  sh.call.stopListen = () => calls.push('stopListen')
  const { m, P, stack } = pane({ active: false, viewActive: true }, sh)
  try {
    await settle(m)
    await m.trigger(m.find('[aria-label="語音輸入"]'), 'click')
    await settle(m)
    heard({ t: 'partial', text: '只給阿藍的話' })
    await settle(m)
    assert.ok(m.find('.voice-screen', m.document.body))
    P.viewActive = false
    await settle(m)
    assertNoEl(m.document.body, '.voice-screen')
    assert.ok(calls.includes('stopListen'), '聽寫要真的停')
    assert.deepEqual(awake, [true, false])
    assert.equal(stack.length, 2, '返回記錄一併收掉')
    assert.deepEqual(m.emitted('send'), [])
    assert.equal(m.find('textarea').value, '只給阿藍的話。')
  } finally { m.unmount() }
})

test('#3186 l2 清單頁窄版有接上：只有手機給介面、接上窄版抽屜的返回記錄、傳進對話窗格、載入樣式', () => {
  assert.match(read('pages/list/chat-open.mjs'), /export const phoneDict = caps\.shellVoice \? createPhoneDictApi\(\{ shell: phoneShell, reactive,/)
  assert.match(read('pages/list/use-narrow-chat.mjs'), /const dictApi = dict && sheetNav \? \{ \.\.\.dict, holdBack: createVoiceHold\(sheetNav\) \} : dict/)
  assert.match(read('pages/list/use-narrow-chat.mjs'), /speakApi: voice, dictApi, usageBar/)
  assert.match(read('pages/list/list.js'), /sheetNav: \{ nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate \}[^\n]+dict: phoneDict/)
  assert.match(read('pages/list/list.html'), /parts\/voice-screen\.css/)
})
