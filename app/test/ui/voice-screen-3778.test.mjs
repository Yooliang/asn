import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'
import { createMobileDictation, DICT_NOTES, DICT_LEVELS } from '../../ui/lib/mobile/mobile-dictation.mjs'
import { RELISTEN_MS } from '../../ui/lib/mobile/mobile-call.mjs'
import { normalizeNav, chatNav } from '../../ui/lib/mobile/mobile.mjs'
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { voiceStatus, voiceBars, VOICE_TEXT, VOICE_QUIET_LEVEL, VOICE_QUIET_SAMPLES } = await import('../../ui/parts/voice-screen.mjs')

function fakeNative() {
  let fn = null
  const calls = []
  return {
    calls,
    available: () => true,
    micState: () => 'granted',
    requestMic() {},
    listen() { calls.push('listen') },
    stopListen() { calls.push('stopListen') },
    end() { calls.push('end') },
    onEvent(f) { fn = f; return () => { fn = null } },
    emit: e => fn?.(e),
  }
}

const settle = async m => { for (let i = 0; i < 6; i++) await m.nextTick() }
const friend = (id = 'M1/p1') => ({ id, node: 'M1', agent: 'a', nick: '阿藍', engine: 'claude', status: 'idle', partnerId: 'p_' + id.slice(-1).repeat(20) })

async function phonePane() {
  const native = fakeNative()
  const hold = { onBack: null, released: 0, awake: [] }
  let P = null, d = null
  const m = mountComponent(ChatPane, V => (P = V.reactive({
    friend: friend(), log: [], noBar: true, phone: true, active: true,
    dictApi: {
      newDictation: ({ hints, onText } = {}) => (d = createMobileDictation({ hints, onText, native, reactive: V.reactive, setTimer: (f, ms) => { if (ms === RELISTEN_MS) queueMicrotask(f); return 0 }, clearTimer: () => {} })),
      holdBack: onBack => { hold.onBack = onBack; return () => { hold.released++ } },
      keepAwake: on => hold.awake.push(on),
    },
  })))
  await settle(m)
  const box = () => m.find('textarea')
  const screen = sel => m.find(sel ? `.voice-screen ${sel}` : '.voice-screen', m.document.body)
  const click = async el => { await m.trigger(el, 'click'); await settle(m) }
  const type = async text => { await m.trigger(box(), 'input', { value: text }); await settle(m) }
  const press = () => click(m.find('[aria-label="語音輸入"]'))
  const emit = async e => { native.emit(e); await settle(m) }
  const typing = () => m.document.activeElement === box()
  const assertStopped = why => {
    assert.equal(d.state.phase, 'idle', `${why}：辨識要停`)
    assert.ok(native.calls.includes('stopListen'), `${why}：麥克風要真的停`)
    assert.equal(native.calls.at(-1), 'end', `${why}：外殼的辨識器要放掉`)
  }
  return { m, P: () => P, d: () => d, native, hold, box, screen, click, type, press, emit, typing, assertStopped }
}

const withPane = fn => async () => {
  const p = await phonePane()
  try { await fn(p) } finally { p.m.unmount() }
}

test('#3778 按麥克風開整個畫面：原有的字帶進來、邊講邊出字、輸入框不聚焦、螢幕常亮', withPane(async p => {
  await p.type('請問')
  p.box().focus()
  await p.press()
  assert.ok(p.screen(), '要有語音畫面')
  assert.equal(p.screen().getAttribute('role'), 'dialog')
  assert.equal(p.typing(), false, '鍵盤不能跳出來')
  assert.deepEqual(p.hold.awake, [true])
  await p.emit({ t: 'partial', text: '明天幾點' })
  assert.equal(p.screen('.voice-text p').textContent, '請問明天幾點')
  assert.equal(p.screen('.voice-partial').textContent, '明天幾點')
  await p.emit({ t: 'result', text: '明天幾點開會' })
  assert.equal(p.screen('.voice-partial').textContent, '')
  assert.equal(p.box().value, '請問明天幾點開會')
  assert.equal(p.typing(), false)
}))

test('#3778 直接送出：只送一次，畫面收掉、螢幕常亮解除', withPane(async p => {
  await p.press()
  assert.equal(p.screen('.voice-send').disabled, true, '沒有字不能送')
  await p.emit({ t: 'partial', text: '我到了' })
  const send = p.screen('.voice-send')
  send.click()
  send.click()
  await settle(p.m)
  assert.deepEqual(p.m.emitted('send'), [['我到了']])
  assert.equal(p.screen(), null)
  assert.equal(p.box().value, '')
  assert.equal(p.d().state.phase, 'idle')
  assert.equal(p.hold.released, 1)
  assert.deepEqual(p.hold.awake, [true, false])
}))

test('#3778 回去編輯：字回到輸入框，這時才聚焦', withPane(async p => {
  await p.press()
  await p.emit({ t: 'partial', text: '改一下再送' })
  await p.click(p.screen('.voice-edit'))
  assert.equal(p.screen(), null)
  assert.equal(p.box().value, '改一下再送')
  assert.equal(p.typing(), true)
  assert.equal(p.m.emitted('send').length, 0)
}))

test('#3778 打到一半按語音：原本的字帶進來接著講，「送出」整段一起送', withPane(async p => {
  await p.type('先打的，')
  await p.press()
  assert.equal(p.screen('.voice-text p').textContent, '先打的，')
  assert.equal(p.screen('.voice-send').disabled, false, '只有原本打的字也能送')
  await p.emit({ t: 'partial', text: '後面講的' })
  await p.click(p.screen('.voice-send'))
  assert.deepEqual(p.m.emitted('send'), [['先打的，後面講的']])
  assert.equal(p.box().value, '')
}))

test('#3778 打到一半按語音：「編輯」整段帶回輸入框', withPane(async p => {
  await p.type('先打的，')
  await p.press()
  await p.emit({ t: 'result', text: '後面講的' })
  await p.click(p.screen('.voice-edit'))
  assert.equal(p.box().value, '先打的，後面講的')
  assert.equal(p.m.emitted('send').length, 0)
}))

for (const [name, close, kept] of [
  ['編輯', p => p.click(p.screen('.voice-edit')), '整段話'],
  ['送出', p => p.click(p.screen('.voice-send')), ''],
  ['返回鍵', async p => { p.hold.onBack(); await settle(p.m) }, '整段話'],
  ['換夥伴', async p => { p.P().friend = friend('M1/p2'); await settle(p.m) }, null],
  ['切走分頁', async p => { p.P().active = false; await settle(p.m) }, '整段話'],
]) {
  test(`#3778 ${name}之後麥克風真的停了，晚到的字不寫進輸入框`, withPane(async p => {
    await p.press()
    await p.emit({ t: 'partial', text: '整段話' })
    assert.equal(p.d().state.phase, 'listening')
    await close(p)
    assert.equal(p.screen(), null)
    p.assertStopped(name)
    if (kept !== null) assert.equal(p.box().value, kept)
    const left = p.box().value
    await p.emit({ t: 'partial', text: '晚到的字' })
    await p.emit({ t: 'result', text: '晚到的字' })
    assert.equal(p.box().value, left)
  }))
}

test('#3778 兩顆鈕只寫兩個字', withPane(async p => {
  await p.press()
  assert.equal(p.screen('.voice-edit').textContent.trim(), '編輯')
  assert.equal(p.screen('.voice-send').textContent.trim(), '送出')
}))

test('#3778 返回鍵：只收畫面、字帶回輸入框、不送出、不跳鍵盤', withPane(async p => {
  await p.press()
  await p.emit({ t: 'partial', text: '講到一半' })
  p.hold.onBack()
  await settle(p.m)
  assert.equal(p.screen(), null)
  assert.equal(p.box().value, '講到一半')
  assert.equal(p.typing(), false)
  assert.equal(p.m.emitted('send').length, 0)
  assert.ok(p.native.calls.includes('stopListen'))
}))

test('#3778 切到別的程式或鎖屏：收畫面、字帶回輸入框', withPane(async p => {
  await p.press()
  await p.emit({ t: 'partial', text: '等一下' })
  await p.emit({ t: 'background' })
  assert.equal(p.screen(), null)
  assert.equal(p.box().value, '等一下')
  assert.equal(p.typing(), false)
  assert.deepEqual(p.hold.awake, [true, false])
}))

test('#3778 安靜很久畫面還在、還在聽，狀態改成「想好再說」', withPane(async p => {
  await p.press()
  assert.equal(p.screen('.voice-state').textContent, VOICE_TEXT.live)
  for (let i = 0; i < 30; i++) await p.emit({ t: 'error', kind: 'silence' })
  assert.ok(p.screen())
  assert.equal(p.d().state.phase, 'listening')
  for (let i = 0; i < DICT_LEVELS; i++) await p.emit({ t: 'level', v: 0.05 })
  assert.equal(p.screen('.voice-state').textContent, VOICE_TEXT.quiet)
  await p.emit({ t: 'level', v: 0.9 })
  assert.equal(p.screen('.voice-state').textContent, VOICE_TEXT.live)
  const bars = [...p.screen('.voice-wave').querySelectorAll('i')]
  assert.equal(bars.length, DICT_LEVELS)
  assert.equal(bars.at(-1).style.height, '44px')
}))

test('#3778 出錯：留在這一頁說明、講過的字還在；再講一次接在後面', withPane(async p => {
  await p.press()
  await p.emit({ t: 'partial', text: '前半段' })
  await p.emit({ t: 'error', kind: 'network' })
  assert.ok(p.screen(), '出錯不能自己關掉')
  assert.equal(p.screen('.asn-status.k-fail').textContent, DICT_NOTES.network)
  assert.equal(p.screen('.voice-state').textContent, VOICE_TEXT.stopped)
  assert.equal(p.screen('.voice-text p').textContent, '前半段')
  assert.equal(p.screen('.voice-wave'), null)
  await p.click(p.screen('.voice-retry'))
  assert.equal(p.d().state.phase, 'listening')
  await p.emit({ t: 'partial', text: '後半段' })
  assert.equal(p.box().value, '前半段後半段')
}))

test('#3778 換了夥伴：畫面收掉，上一位的話不寫進下一位', withPane(async p => {
  await p.press()
  await p.emit({ t: 'partial', text: '給第一位' })
  p.P().friend = friend('M1/p2')
  await settle(p.m)
  const left = p.box().value
  assert.equal(p.screen(), null)
  await p.emit({ t: 'partial', text: '晚到的字' })
  assert.equal(p.box().value, left)
}))

test('#3778 狀態與音波只看階段和音量', () => {
  const quiet = Array(DICT_LEVELS).fill(VOICE_QUIET_LEVEL - 0.01)
  assert.equal(voiceStatus({ phase: 'starting', levels: [] }), 'starting')
  assert.equal(voiceStatus({ phase: 'idle', levels: [] }), 'stopped')
  assert.equal(voiceStatus({ phase: 'listening', levels: [] }), 'live')
  assert.equal(voiceStatus({ phase: 'listening', levels: quiet }), 'quiet')
  assert.equal(voiceStatus({ phase: 'listening', levels: [...quiet.slice(1), VOICE_QUIET_LEVEL] }), 'live')
  assert.equal(voiceStatus({ phase: 'listening', levels: [1, ...quiet.slice(-VOICE_QUIET_SAMPLES)] }), 'quiet', '只看最近那一段')
  assert.deepEqual(voiceBars({ phase: 'listening', levels: quiet }), Array(DICT_LEVELS).fill(3))
  assert.deepEqual(voiceBars({ phase: 'listening', levels: [1] }).slice(-2), [4, 48])
})

test('#3778 重整或往前走回到語音那一筆記錄：回到對話頁，不重開語音畫面', () => {
  assert.deepEqual(normalizeNav({ tab: 'chats', sheet: 'voice', chat: true }), chatNav())
})

test('#4832 重新接上時狀態字換成重新接上中', () => {
  assert.equal(voiceStatus({ phase: 'listening', levels: [], reconnecting: true }), 'reconnect')
  assert.equal(voiceStatus({ phase: 'idle', levels: [], reconnecting: true }), 'stopped')
  assert.equal(VOICE_TEXT.reconnect, '重新接上中…')
})
