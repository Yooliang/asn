// #2762：底部條不再寫「遠端打字・名字（機器）・含回答權限框」之後，「輸入的字會打到哪一台」改由輸入框的提示字講：
//   別台的終端（已進入打字）：直接輸入至終端 demo（辦公室）；本機的終端沒有機器名：直接輸入至終端 demo。句子是擁有者 2026-12-06 選定的。
// 電腦與手機是同一個 ChatPane，兩邊各跑一次；機器名只有一個來源（pane-compose.mjs 的 termMachine），「看…，送出即打字」那句與打字中這句都用它。
// 還原驗證（拿掉修正會紅燈）：把 composeTermHint 的機器名括號拿掉、或 pane-compose.mjs 打字中那一支不傳機器名、或把句子改回「輸入的字會直接打進…」，這支都會紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { rigHub } from '../helpers/rig-hub.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
// 模組要在真的 Vue 掛上之後才載入（它們載入當下就解構全域 Vue；ChatPane 已經載過，這裡拿到同一份）
const { composeRemoteHint, composeTermHint } = await import('../../ui/lib/chat/compose.mjs')
const { FRAME_EVENT } = await import('../../ui/lib/term/term-remote.mjs')

const settle = async m => { for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const PID_A = 'p_' + 'a'.repeat(20)
// 別台（M2）的夥伴「demo」，那台電腦叫「辦公室」；agent 是畫面上的夥伴名（termViewName）
const REMOTE = (o = {}) => ({ id: 'M2/' + PID_A, node: 'M2', device: '辦公室', agent: 'demo', nick: 'demo', engine: 'claude', status: 'idle', partnerId: PID_A, ...o })
// 本機（M1）的夥伴：名單會把「所屬電腦的名字」填在 device，本機也一樣（roster.mjs buildFriends），所以不能靠「機器名是不是空」判斷本機
const LOCAL = (o = {}) => ({ id: 'M1/' + PID_A, node: 'M1', device: '這台電腦', agent: 'demo', nick: 'demo', engine: 'claude', status: 'idle', partnerId: PID_A, ...o })
const hintOf = m => { const t = m.find('.compose-row textarea'); return t.getAttribute('placeholder') ?? t.placeholder }

let cp = null
const Shell = { inheritAttrs: false, render() { return globalThis.Vue.h(ChatPane, { ...this.$attrs, ref: el => { cp = el } }) } }
globalThis.Terminal = class { attachCustomWheelEventHandler() {} open() {} onData() {} write() {} dispose() {} resize() {} focus() {} clear() {} reset() {} loadAddon() {} get buffer() { return { active: { cursorY: 0, baseY: 0, length: 0 } } } }
test.after(() => { delete globalThis.Terminal })

const remoteApis = () => ({
  remoteViewApi: { available: async () => true, start: async () => ({ id: 'rv1', expires_s: Math.floor(Date.now() / 1000) + 600 }), stop: async () => {}, pause: async () => {} },
  remoteInputApi: { start: async () => ({ id: 'ri1', expires_s: Math.floor(Date.now() / 1000) + 600 }), stop: async () => {}, send: async () => {}, pause: async () => {} },
})

// 看別台：remoteOn → 還沒打字（phase 在等）→ 收到第一幅畫面進入打字
async function mountRemote({ phone, friend }) {
  const rh = rigHub()
  const m = mountComponent(Shell, V => V.reactive({ friend, log: [], selfNode: 'M1', noBar: phone, ...remoteApis(), eventHub: rh.hub, viewActive: phone ? true : null }))
  await settle(m)
  cp.remoteOn = true; await settle(m)
  return { m, rh }
}
const startTyping = async (m, rh) => { cp.remoteTyping = true; await settle(m); rh.fire(FRAME_EVENT, { id: 'ri1', text: '測試通過', meta: { cols: 80, rows: 24 } }); await settle(m) }

// ---- 純函式：三種寫法 ----
test('新句型：有機器名接全形括號（前面沒空格）、沒機器名只寫名字、名字空退回「這位夥伴」', () => {
  assert.equal(composeTermHint('demo', '辦公室'), '直接輸入至終端 demo（辦公室）')
  assert.equal(composeTermHint('demo'), '直接輸入至終端 demo')
  assert.equal(composeTermHint('demo', ''), '直接輸入至終端 demo')
  assert.equal(composeTermHint('', '辦公室'), '直接輸入至終端 這位夥伴（辦公室）')
  assert.equal(composeTermHint(''), '直接輸入至終端 這位夥伴')
  assert.equal(composeTermHint(), '直接輸入至終端 這位夥伴')
  assert.doesNotMatch(composeTermHint('demo', '辦公室'), /輸入的字會|打進|文字將/, '舊句子不在了')
})

// 字數底線：擁有者 2026-12-06 選這句；手機 360 寬復古外觀的輸入框實測放得下（字寬 237、可用寬 240，只剩 3px），再加字就會被截。
// 「看…，送出即打字」那句的 16 字底線（term-remote-no-viewbar-1865、remote-send-keep-screen 兩支）釘的是 composeRemoteHint，不是這句；這句（含空格與括號）17 字
test('提示字不超過 17 字（手機 360 寬復古外觀放得下的上限）：加字要先重量過 360 寬', () => {
  assert.equal([...composeTermHint('demo', '辦公室')].length, 17)
  assert.ok([...composeTermHint('demo', '辦公室')].length <= 17, '例句 demo（辦公室）不超過 17 字')
  assert.ok([...composeTermHint('demo')].length <= 17, '本機沒有機器名更短')
})

for (const phone of [false, true]) {
  const side = phone ? '手機（noBar）' : '電腦'

  test(`${side}：看別台、進入打字後，提示字寫「直接輸入至終端 demo（辦公室）」；還沒打字時仍是「看辦公室「demo」，送出即打字」`, async () => {
    const { m, rh } = await mountRemote({ phone, friend: REMOTE() })
    try {
      assert.equal(cp.termCompose, true, '看別台且有打字通道：輸入框直接打進終端')
      assert.equal(hintOf(m), composeRemoteHint('demo', '辦公室'))
      assert.equal(hintOf(m), '看辦公室「demo」，送出即打字')
      await startTyping(m, rh)
      assert.equal(cp.rinEl.phase, 'typing', '真的進到打字（收到第一幅畫面）')
      assert.equal(hintOf(m), '直接輸入至終端 demo（辦公室）')
    } finally { m.unmount() }
  })

  test(`${side}：機器名只有一個來源：device 空就退到 machine、再退到 nodeName，兩句提示字一起跟著；全都空就只寫名字`, async () => {
    for (const [label, over, want] of [
      ['只有 machine', { device: '', machine: '家用機' }, '家用機'],
      ['只有 nodeName', { device: '', nodeName: '老闆電腦' }, '老闆電腦'],
      ['device 優先', { device: '辦公室', machine: '家用機', nodeName: '老闆電腦' }, '辦公室'],
      ['全都沒有', { device: '' }, ''],
    ]) {
      const { m, rh } = await mountRemote({ phone, friend: REMOTE(over) })
      try {
        assert.equal(hintOf(m), composeRemoteHint('demo', want), `${label}：還沒打字的那句`)
        await startTyping(m, rh)
        assert.equal(hintOf(m), composeTermHint('demo', want), `${label}：打字中那句`)
        assert.equal(hintOf(m), want ? `直接輸入至終端 demo（${want}）` : '直接輸入至終端 demo', label)
      } finally { m.unmount() }
    }
  })

  test(`${side}：看本機夥伴的終端：只寫名字、不寫機器名，就算名單給了 device（本機也有）`, async () => {
    const rh = rigHub()
    const termViewApi = { state: async () => ({ state: 'ok' }), available: async () => true, notices: async () => [], input: async () => ({}) }
    const m = mountComponent(Shell, V => V.reactive({ friend: LOCAL(), log: [], selfNode: 'M1', noBar: phone, termViewApi, eventHub: rh.hub, viewActive: phone ? true : null }))
    try {
      await settle(m)
      assert.equal(cp.canTermView, true, '這位夥伴在這台：有「終端」入口')
      cp.toggleTerm(); await settle(m)
      assert.equal(cp.termShown, true)
      assert.equal(cp.termCompose, true, '看本機終端：輸入框直接打進終端')
      assert.equal(hintOf(m), '直接輸入至終端 demo', '本機：只寫名字')
      assert.doesNotMatch(hintOf(m), /這台電腦|（|）/, 'device 有值也不寫')
    } finally { m.unmount() }
  })
}

test('接線：機器名在 pane-compose.mjs 只取一份（termMachine），看別台的兩句提示字都用它，本機那一支不傳', () => {
  const src = jsSource('ui/lib/chat/chatpane.mjs')
  const take = /props\.friend\?\.device \|\| props\.friend\?\.machine \|\| props\.friend\?\.nodeName \|\| ''/g
  const inCompose = src.slice(src.indexOf('const termMachine = computed'), src.indexOf('const composeTitle = computed'))
  assert.equal((inCompose.match(take) || []).length, 1, 'pane-compose 裡只有一份取機器名的寫法')
  assert.match(inCompose, /composeRemoteHint\(termViewName\.value, termMachine\.value\)/)
  assert.match(inCompose, /composeTermHint\(termViewName\.value, termMachine\.value\)/, '別台打字中那句帶機器名')
  assert.match(inCompose, /: composeTermHint\(termViewName\.value\)\) : props\.placeholder \|\| composePlaceholder/, '本機那句不傳機器名')
})
