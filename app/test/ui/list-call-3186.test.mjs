import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'
import { cases } from '../partner-menu-cases.mjs'
import { createHangUpOnBack, createPhoneCallApi } from '../../ui/lib/mobile/phone-call.mjs'
import { createNarrowBack } from '../../ui/lib/roster/narrow-back.mjs'
import { CALL_MARKER } from '../../ui/lib/call/call-session.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { useNarrowChat } = await import('../../ui/pages/list/use-narrow-chat.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')

function fakeHistory() {
  const stack = [null], on = { pop: () => {} }
  let at = 0
  const go = n => { const to = at + n; if (to < 0 || to >= stack.length) return; at = to; on.pop(stack[at]) }
  return {
    on, go,
    get state() { return stack[at] },
    get depth() { return at + 1 },
    pushState: s => { stack.splice(at + 1, stack.length, s); at++ },
    back: () => go(-1),
    forward: () => go(1),
  }
}

function rig(V, history) {
  const went = []
  const nav = V.reactive({ sheet: '' })
  const back = createNarrowBack({ history, isNarrow: () => true, column: () => 'chat', hasChat: () => true, showList: () => went.push('list'), showChat: () => went.push('chat'), setSheet: s => { nav.sheet = s } })
  const hangUpOnBack = createHangUpOnBack({ history, blocked: () => nav.sheet !== '' || back.busy(), ensureRecord: () => back.enter() })
  history.on.pop = state => { if (hangUpOnBack.swallow()) return; back.onPop(state) }
  return { went, nav, back, hangUpOnBack }
}

function fakePhone() {
  const awake = [], calls = []
  let handler = null
  const call = {
    available: () => true, micState: () => 'granted', requestMic() {}, listen: () => calls.push('listen'), stopListen() {},
    speak() {}, stopSpeak() {}, end: () => calls.push('end'), onEvent: f => { handler = f; return () => { handler = null } },
  }
  return { awake, calls, emit: e => handler?.(e), shell: { call, keepAwake: on => awake.push(on) } }
}

const settle = async m => { for (let i = 0; i < 4; i++) await m.nextTick() }

function pane({ props = {}, entered = true } = {}) {
  const history = fakeHistory(), phone = fakePhone(), sent = [], silenced = []
  let r = null, P = null
  const m = mountComponent(ChatPane, V => {
    r = rig(V, history)
    if (entered) r.back.enter()
    P = V.reactive({
      friend: { id: 'M1/p1', node: 'M1', agent: 'a', nick: '阿藍', engine: 'claude', status: 'idle' },
      log: [], noBar: true, phone: true, active: false, viewActive: true,
      speakApi: { state: { tts: { key: '', phase: 'idle' } }, speak() {}, stop: () => silenced.push('stop') },
      callApi: createPhoneCallApi({
        shell: phone.shell, reactive: V.reactive, log: () => {}, holdBack: r.hangUpOnBack.hold,
        send: async (...a) => { sent.push(a); return { ok: true } },
      }),
      ...props,
    })
    return P
  }, { globals: { history } })
  return { ...r, history, m, P, phone, sent, silenced }
}

const dial = async p => {
  await settle(p.m)
  await p.m.trigger(p.m.find('[aria-label="通話"]'), 'click')
  await settle(p.m)
}
const inCall = p => !!p.m.find('.callview', p.m.document.body)
const states = p => p.m.emitted('call-state').map(a => a[0])

test('#3186 l1 窄版對話窗格拿到通話介面就有通話鈕：按了蓋上通話畫面、螢幕常亮、停掉正在念的那一則，不佔抽屜的返回記錄', async () => {
  const p = pane()
  try {
    await dial(p)
    assert.ok(p.m.find('.callview.mobile', p.m.document.body))
    assert.deepEqual(p.phone.awake, [true])
    assert.deepEqual(p.silenced, ['stop'])
    assert.deepEqual(states(p), [true])
    assert.equal(p.nav.sheet, '')
  } finally { p.m.unmount() }
})

test('#3186 l1 通話中按返回＝掛斷、留在對話；掛斷之後再按一次才回名單', async () => {
  const p = pane()
  try {
    await dial(p)
    p.history.back()
    await settle(p.m)
    assertNoEl(p.m.document.body, '.callview')
    assert.deepEqual(p.phone.awake, [true, false])
    assert.equal(p.history.depth, 2)
    assert.equal(p.went.includes('list'), false)
    p.history.back()
    await settle(p.m)
    assert.equal(p.went.at(-1), 'list')
  } finally { p.m.unmount() }
})

test('#3186 l1 底下沒有推過記錄時，通話開始會補一筆，返回鍵才到得了網頁', async () => {
  const p = pane({ entered: false })
  try {
    await settle(p.m)
    assert.equal(p.history.depth, 1)
    await dial(p)
    assert.equal(p.history.depth, 2)
    p.history.back()
    await settle(p.m)
    assertNoEl(p.m.document.body, '.callview')
    assert.equal(p.history.depth, 2)
  } finally { p.m.unmount() }
})

test('#3186 l1 通話中跳出抽屜：返回先收抽屜、通話繼續；再按才掛斷', async () => {
  const p = pane()
  try {
    await dial(p)
    assert.equal(p.back.pushSheet('secret-ask'), true)
    p.history.back()
    await settle(p.m)
    assert.equal(p.nav.sheet, '')
    assert.equal(inCall(p), true)
    p.history.back()
    await settle(p.m)
    assert.equal(inCall(p), false)
    assert.equal(p.went.includes('list'), false)
  } finally { p.m.unmount() }
})

test('#3186 l1 按畫面上的掛斷之後，返回鍵照原本的走', async () => {
  const p = pane()
  try {
    await dial(p)
    await p.m.trigger(p.m.findByText('掛斷', 'button', p.m.document.body), 'click')
    await settle(p.m)
    assert.equal(inCall(p), false)
    p.history.back()
    await settle(p.m)
    assert.equal(p.went.at(-1), 'list')
  } finally { p.m.unmount() }
})

test('#3186 l1 講的話寄給這一格那位', async () => {
  const p = pane()
  try {
    await dial(p)
    p.phone.emit({ t: 'result', text: '幫我看一下' })
    await settle(p.m)
    assert.deepEqual(p.sent, [['M1/p1', `${CALL_MARKER}\n幫我看一下`, { voice: true }]])
  } finally { p.m.unmount() }
})

test('#3186 l1 換到別位（這一格不再是正在看的那位）就掛斷', async () => {
  const p = pane()
  try {
    await dial(p)
    p.P.viewActive = false
    await settle(p.m)
    assert.equal(inCall(p), false)
    assert.ok(p.phone.calls.includes('end'))
    assert.deepEqual(p.phone.awake, [true, false])
    assert.deepEqual(states(p), [true, false])
  } finally { p.m.unmount() }
})

test('#3186 l1 通話中窗格被關掉：名單收到通話結束、螢幕常亮關掉、返回鍵不再被通話攔住', async () => {
  const p = pane()
  let gone = false
  try {
    await dial(p)
    p.m.unmount()
    gone = true
    assert.deepEqual(states(p), [true, false])
    assert.deepEqual(p.phone.awake, [true, false])
    assert.equal(p.hangUpOnBack.swallow(), false)
  } finally { if (!gone) p.m.unmount() }
})

test('#3186 l1 掛斷後畫面還沒更新窗格就被關掉：常亮、返回攔截、名單的通話中照樣收回', async () => {
  const p = pane()
  let gone = false
  try {
    await dial(p)
    p.m.findByText('掛斷', 'button', p.m.document.body).click()
    p.m.unmount()
    gone = true
    assert.deepEqual(states(p), [true, false])
    assert.deepEqual(p.phone.awake, [true, false])
    assert.equal(p.hangUpOnBack.swallow(), false)
  } finally { if (!gone) p.m.unmount() }
})

test('#3186 l1 手機沒有通話要用的外殼就不給介面', () => {
  assert.equal(createPhoneCallApi({ shell: null }), null)
  assert.equal(createPhoneCallApi({ shell: { call: { available: () => false } } }), null)
})

test('#4446 通話介面把傳入的語音輸入語言交給通話：英文設定開始聽時用英文，中文設定用中文', async () => {
  for (const [lang, tag] of [['en', 'en-US'], ['zh', 'zh-TW']]) {
    const heard = []
    const call = {
      available: () => true, micState: () => 'granted', requestMic() {},
      listen: (...a) => heard.push(a), stopListen() {}, speak() {}, stopSpeak() {}, end() {},
      onEvent: () => () => {},
    }
    const api = createPhoneCallApi({
      shell: { call, keepAwake() {} }, send: async () => ({ ok: true }), log: () => {}, lang: () => lang,
    })
    const session = api.newCall({ hints: () => [], friendId: () => 'M1/p1' })
    try {
      assert.equal(await session.start(), true)
      assert.equal(heard.length, 1)
      assert.equal(heard[0][2], tag)
    } finally { await session.end() }
  }
})

function narrow({ skin, paneFace, call }) {
  const c = new Map(cases().map(x => [x.name, x])).get('claude|idle|P|ok')
  let n = null
  const m = mountComponent({
    setup() {
      const V = globalThis.Vue
      n = useNarrowChat({
        ui: V.reactive({ active: c.friend.id }), paneOnly: V.ref('chat'), mergedTabs: V.ref([c.friend]), skin: V.ref(skin), askBox: V.ref(null),
        paneOf: () => paneFace, opsCtx: V.computed(() => c.ctx), refreshOpsCtx: () => {}, runOp: () => {}, openGroup: () => {}, call, isPhone: true, caps: capsAndroid,
      })
      return () => V.h('i')
    },
  })
  return { n, m }
}

test('#3186 l1 LINE 外觀的通話鈕在標題列：窗格能通話才有、按了叫那一格開始；通話介面傳進窗格', () => {
  let dialled = 0
  const call = { marker: true }
  const able = narrow({ skin: 'line', call, paneFace: { showCallBtn: true, displayOnly: false, callActive: false, dictPhase: 'idle', startCall: () => { dialled++ } } })
  try {
    assert.deepEqual(able.n.head.value.call, { disabled: false })
    assert.equal(able.n.paneProps.value.callApi, call)
    able.n.startCall()
    assert.equal(dialled, 1)
  } finally { able.m.unmount() }
  const unable = narrow({ skin: 'line', call: null, paneFace: { showCallBtn: false, displayOnly: false, callActive: false, dictPhase: 'idle' } })
  try { assert.equal(unable.n.head.value.call, null) } finally { unable.m.unmount() }
})

test('#3186 l1 清單頁窄版有接上：只有手機給介面、返回鍵先問通話、傳進窗格、標題列的鈕有作用、手機通話中不另外自動念', () => {
  const open = read('pages/list/chat-open.mjs')
  assert.match(open, /export const phoneCall = caps\.shellVoice \? createPhoneCallApi\(\{ shell: phoneShell, send: \(id, text, opts\) => core\.send\(id, text, opts\),[^\n]+holdBack: narrowHangUpOnBack\.hold, lang: \(\) => phoneVoice\.cfg\(\)\.stt_lang \}\) : null/)
  assert.match(open, /isLocalCall: \(\) => isCallActive\(\) \|\| \(caps\.shellVoice && Object\.keys\(mergedCalls\)\.length > 0\)/)
  assert.match(read('pages/list/core-roster.mjs'), /addEventListener\('popstate', e => \{ if \(narrowHangUpOnBack\.swallow\(\)\) e\.stopImmediatePropagation\(\) \}\)\r?\nwindow\.addEventListener\('popstate', e => \{ narrowBack\.onPop/)
  assert.match(read('pages/list/core-roster.mjs'), /blocked: \(\) => narrowSheetNav\.sheet !== '' \|\| narrowSheetGate\.busy\(\), ensureRecord: \(\) => narrowBack\.hold\(\), restores: \(\) => narrowNow\(\)\.narrow/)
  assert.match(read('pages/list/list.js'), /dict: phoneDict, call: phoneCall,/)
  assert.match(read('pages/list/list.html'), /<asn-phone-chat-head [^\n]+@call="narrow\.startCall"/)
})
