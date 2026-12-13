import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'
import { createPhoneDictApi, createOverlayBack } from '../../ui/lib/mobile/phone-dictation.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')

function fakeNav() {
  const stack = [null], seenByNav = []
  let overlay = null
  const history = {
    get state() { return stack.at(-1) },
    pushState: s => stack.push(s),
    back() {
      stack.pop()
      if (!overlay.take(stack.at(-1))) seenByNav.push(stack.at(-1))
    },
  }
  overlay = createOverlayBack(history)
  return { history, overlay, stack, seenByNav }
}

const shell = (awake = []) => ({
  call: { available: () => true, micState: () => 'granted', requestMic() {}, listen() {}, stopListen() {}, end() {}, onEvent: () => () => {} },
  keepAwake: on => awake.push(on),
})

test('#3186 l2 語音畫面開著時按返回只收語音畫面，導覽那一層收不到', () => {
  const { history, overlay, stack, seenByNav } = fakeNav()
  let closed = 0
  const release = overlay.hold(() => { closed++ })
  assert.equal(stack.length, 2)
  history.back()
  assert.equal(closed, 1)
  assert.deepEqual(seenByNav, [])
  release()
  assert.equal(stack.length, 1, '返回鍵收掉的那一筆不再退第二次')
  assert.equal(overlay.take(null), false, '收完之後的返回交回給導覽')
})

test('#3186 l2 按鈕收畫面時把推的那一筆退掉，不觸發收起第二次，導覽也收不到', () => {
  const { overlay, stack, seenByNav } = fakeNav()
  let closed = 0
  overlay.hold(() => { closed++ })()
  assert.equal(stack.length, 1)
  assert.equal(closed, 0)
  assert.deepEqual(seenByNav, [])
})

test('#3186 l2 浮層開著時別處疊了新的一筆：收畫面不亂退，之後的返回照常給導覽', () => {
  const { history, overlay, stack } = fakeNav()
  const release = overlay.hold(() => {})
  history.pushState({ asnNarrow: 'chat' }, '')
  release()
  assert.equal(stack.length, 3)
  assert.equal(overlay.take(null), false)
})

test('#3186 l2 沒有語音辨識服務就不給', () => {
  assert.equal(createPhoneDictApi({ shell: null, holdBack: () => null, reactive: x => x }), null)
  assert.equal(createPhoneDictApi({ shell: { call: { available: () => false } }, holdBack: () => null, reactive: x => x }), null)
})

test('#3186 l2 窄版對話窗格拿到這份介面就有聽寫鈕與語音畫面', async () => {
  const awake = [], { history, overlay, stack } = fakeNav()
  const m = mountComponent(ChatPane, V => V.reactive({
    friend: { id: 'M1/p1', node: 'M1', agent: 'a', nick: '阿藍', engine: 'claude', status: 'idle' },
    log: [], noBar: true, phone: true, active: true,
    dictApi: createPhoneDictApi({ shell: shell(awake), holdBack: overlay.hold, reactive: V.reactive }),
  }))
  try {
    for (let i = 0; i < 4; i++) await m.nextTick()
    const mic = m.find('[aria-label="語音輸入"]')
    assert.ok(mic)
    await m.trigger(mic, 'click')
    for (let i = 0; i < 4; i++) await m.nextTick()
    assert.ok(m.find('.voice-screen', m.document.body))
    assert.deepEqual(awake, [true])
    history.back()
    for (let i = 0; i < 4; i++) await m.nextTick()
    assertNoEl(m.document.body, '.voice-screen')
    assert.deepEqual(awake, [true, false])
    assert.equal(stack.length, 1)
  } finally { m.unmount() }
})

test('#3186 l2 語音開著時這一格不再是正在看的那位：畫面關、聽寫停、不寄出、字留在原本那位', async () => {
  const awake = [], calls = [], { history, overlay, stack } = fakeNav()
  let heard = null, P = null
  const sh = shell(awake)
  sh.call.onEvent = f => { heard = f; return () => { heard = null } }
  sh.call.stopListen = () => calls.push('stopListen')
  const m = mountComponent(ChatPane, V => (P = V.reactive({
    friend: { id: 'M1/p1', node: 'M1', agent: 'a', nick: '阿藍', engine: 'claude', status: 'idle' },
    log: [], noBar: true, phone: true, active: false, viewActive: true,
    dictApi: createPhoneDictApi({ shell: sh, holdBack: overlay.hold, reactive: V.reactive }),
  })))
  const wait = async () => { for (let i = 0; i < 4; i++) await m.nextTick() }
  try {
    await wait()
    await m.trigger(m.find('[aria-label="語音輸入"]'), 'click')
    await wait()
    heard({ t: 'partial', text: '只給阿藍的話' })
    await wait()
    assert.ok(m.find('.voice-screen', m.document.body))
    P.viewActive = false
    await wait()
    assertNoEl(m.document.body, '.voice-screen')
    assert.ok(calls.includes('stopListen'), '聽寫要真的停')
    assert.deepEqual(awake, [true, false])
    assert.equal(stack.length, 1, '返回記錄一併收掉')
    assert.deepEqual(m.emitted('send'), [])
    assert.equal(m.find('textarea').value, '只給阿藍的話')
  } finally { m.unmount() }
})

test('#3186 l2 清單頁窄版有接上：只有手機給介面、傳進對話窗格、導覽先問浮層、載入樣式', () => {
  assert.match(read('pages/list/chat-open.mjs'), /export const phoneDict = isPhone \? createPhoneDictApi\(\{ shell: phoneShell, holdBack: overlayBack\.hold,/)
  assert.match(read('pages/list/core-roster.mjs'), /if \(overlayBack\.take\(e\.state\)\) return; narrowBack\.onPop/)
  assert.match(read('pages/list/list.js'), /dict: phoneDict/)
  assert.match(read('pages/list/use-narrow-chat.mjs'), /dictApi: dict,/)
  assert.match(read('pages/list/list.html'), /parts\/voice-screen\.css/)
})
