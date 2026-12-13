import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { rigHub } from '../helpers/rig-hub.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
const { TERM_SEND_BLOCKED, composePlaceholder, composeRemoteHint, composeTermHint, isTermComposeHint } = await import('../../ui/lib/chat/compose.mjs')
const { FRAME_EVENT } = await import('../../ui/lib/term/term-remote.mjs')

const settle = async m => { for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const PID_A = 'p_' + 'a'.repeat(20)
const REMOTE = (o = {}) => ({ id: 'M2/' + PID_A, node: 'M2', device: '辦公室', agent: 'demo', nick: 'demo', engine: 'claude', status: 'idle', partnerId: PID_A, ...o })
const LOCAL = (o = {}) => ({ id: 'M1/' + PID_A, node: 'M1', device: '這台電腦', agent: 'demo', nick: 'demo', engine: 'claude', status: 'idle', partnerId: PID_A, ...o })
const hintOf = m => { const t = m.find('.compose-row textarea'); return t.getAttribute('placeholder') ?? t.placeholder }
const barOf = m => m.find('.typing')?.textContent || ''

let cp = null
const Shell = { inheritAttrs: false, render() { return globalThis.Vue.h(ChatPane, { ...this.$attrs, ref: el => { cp = el } }) } }
globalThis.Terminal = class { attachCustomWheelEventHandler() {} open() {} onData() {} write() {} dispose() {} resize() {} focus() {} clear() {} reset() {} loadAddon() {} get buffer() { return { active: { cursorY: 0, baseY: 0, length: 0 } } } }
test.after(() => { delete globalThis.Terminal })

const remoteApis = () => ({
  remoteViewApi: { available: async () => true, start: async () => ({ id: 'rv1', expires_s: Math.floor(Date.now() / 1000) + 600 }), stop: async () => {}, pause: async () => {} },
  remoteInputApi: { start: async () => ({ id: 'ri1', expires_s: Math.floor(Date.now() / 1000) + 600 }), stop: async () => {}, send: async () => {}, pause: async () => {} },
})

test('#3905 提示字認得出來：終端兩句算終端模式，對話提示字不算', () => {
  assert.equal(isTermComposeHint(composeTermHint('demo', '辦公室')), true)
  assert.equal(isTermComposeHint(composeTermHint('demo')), true)
  assert.equal(isTermComposeHint(composeRemoteHint('demo', '辦公室')), true)
  assert.equal(isTermComposeHint(composePlaceholder('merged')), false)
  assert.equal(isTermComposeHint(''), false)
  assert.equal(isTermComposeHint(undefined), false)
  assert.match(TERM_SEND_BLOCKED, /沒有送出/)
  assert.match(TERM_SEND_BLOCKED, /留在輸入框/)
})

test('#3905 看別台終端打字結束後畫面還在終端：送出不寄信、字留在框裡、底部條說明', async () => {
  const rh = rigHub()
  const sent = []
  const m = mountComponent(Shell, V => V.reactive({ friend: REMOTE(), log: [], selfNode: 'M1', noBar: false, ...remoteApis(), eventHub: rh.hub, viewActive: null, onSend: (...a) => sent.push(a) }))
  try {
    await settle(m)
    cp.remoteOn = true; await settle(m)
    cp.remoteTyping = true; await settle(m)
    rh.fire(FRAME_EVENT, { id: 'ri1', text: '測試通過', meta: { cols: 80, rows: 24 } }); await settle(m)
    assert.equal(hintOf(m), '直接輸入至終端 demo（辦公室）')
    cp.draft = '不要寄成信'
    cp.typingEndedNote = '已結束打字'; await settle(m)
    assert.equal(cp.remoteShown, true, '畫面還停在終端')
    assert.equal(cp.termCompose, false, '打字已結束，輸入框不再直接打進終端')
    cp.send(); await settle(m)
    assert.deepEqual(sent, [], '不准寄成信')
    assert.equal(cp.draft, '不要寄成信', '字留在輸入框裡')
    assert.match(barOf(m), /沒有送出/, '底部條說明沒有送出')
  } finally { m.unmount() }
})

test('#3905 本機終端切換當下提示字還沒換、模式先掉：送出不寄信、字留在框裡', async () => {
  const rh = rigHub()
  const sent = []
  const termViewApi = { state: async () => ({ state: 'ok' }), available: async () => true, notices: async () => [], input: async () => ({}) }
  const m = mountComponent(Shell, V => V.reactive({ friend: LOCAL(), log: [], selfNode: 'M1', noBar: false, termViewApi, eventHub: rh.hub, viewActive: null, onSend: (...a) => sent.push(a) }))
  try {
    await settle(m)
    cp.toggleTerm(); await settle(m)
    assert.equal(cp.termShown, true)
    assert.equal(hintOf(m), '直接輸入至終端 demo')
    cp.draft = '切換當下這一句'
    cp.termViewOn = false
    assert.equal(cp.termCompose, false, '模式已掉回對話')
    assert.equal(hintOf(m), '直接輸入至終端 demo', '畫面上的提示字還沒換掉，使用者看到的仍是直接輸入至終端')
    cp.send(); await settle(m)
    assert.deepEqual(sent, [], '不准寄成信')
    assert.equal(cp.draft, '切換當下這一句', '字留在輸入框裡')
    assert.match(barOf(m), /沒有送出/, '底部條說明沒有送出')
  } finally { m.unmount() }
})

test('#3905 一般對話畫面照舊寄信，不被終端守門擋住', async () => {
  const rh = rigHub()
  const sent = []
  const m = mountComponent(Shell, V => V.reactive({ friend: REMOTE(), log: [], selfNode: 'M1', noBar: false, ...remoteApis(), eventHub: rh.hub, viewActive: null, onSend: (...a) => sent.push(a) }))
  try {
    await settle(m)
    assert.equal(cp.remoteShown, false)
    assert.equal(cp.termCompose, false)
    cp.draft = '一般訊息'
    cp.send(); await settle(m)
    assert.deepEqual(sent, [['一般訊息']])
    assert.equal(cp.draft, '')
  } finally { m.unmount() }
})
