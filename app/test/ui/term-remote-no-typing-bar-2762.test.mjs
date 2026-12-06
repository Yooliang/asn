// #2762：自己正在看、正在打別台的終端時，底部條不再出現紅字「遠端打字・名字（機器）・含回答權限框」（擁有者 2026-12-06：「我知道我在看別台啊」）。
// 電腦與手機是同一份程式，一起拿掉：這支用真的 ChatPane 加真的 RemoteInput 掛載（電腦、手機各跑一次），驗每個階段條上剩什麼：
//   連線中＝等待那一句；打字中＝條上不寫字（回到額度列）；打字送不出去＝紅字（優先級照舊 90），成功就撤；快到期＝只剩「1 分鐘後結束」；結束＝說明。
// 不動：別台連進這台的紅字（beingViewed，優先級 95）照舊，見 being-viewed-bar.test.mjs；這裡也確認打字中它照樣出現。
// 還原驗證（拿掉修正會紅燈）：把 term-remote-input.mjs 的 bar 計算改回帶 active 打字那一句，這支的「打字中」與「快到期」會紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mountComponent } from '../helpers/render.mjs'
import { rigHub } from '../helpers/rig-hub.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
// 模組要在真的 Vue 掛上之後才載入（它們載入當下就解構全域 Vue；ChatPane 已經載過，這裡拿到同一份）
const { FRAME_EVENT } = await import('../../ui/lib/term/term-remote.mjs')
const { INPUT_TEXT } = await import('../../ui/lib/term/term-remote-input.mjs')
const { BAR_PRIORITY } = await import('../../ui/lib/status/bar-status.mjs')

const settle = async m => { for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const PID_A = 'p_' + 'a'.repeat(20)
const F = (o = {}) => ({ id: 'M2/' + PID_A, node: 'M2', device: '30家用', agent: 'a', nick: 'asn西川', engine: 'claude', status: 'idle', partnerId: PID_A, ...o })
const bar = m => m.find('.typing')
const barText = m => bar(m).textContent.replace(/\s+/g, ' ').trim()
const OLD_SENTENCE = /遠端打字|含回答權限框/
const SEND_FAIL = '打太快了，這段沒有送出，請再試一次'   // Rust 端回的白話（view_input.rs 的 TOO_FAST）

let cp = null
const Shell = { inheritAttrs: false, render() { return globalThis.Vue.h(ChatPane, { ...this.$attrs, ref: el => { cp = el } }) } }

// 掛上一個正在看別台（M2）的對話窗；打字通道的 start 回 expires_s 由呼叫端決定（太近＝馬上進入「快到期」）
async function mountTyping({ phone, expiresInS = 600, beingViewed = [] }) {
  const rh = rigHub()
  const control = { fail: null }
  const sent = []
  const remoteViewApi = { available: async () => true, start: async () => ({ id: 'rv1', expires_s: Math.floor(Date.now() / 1000) + 600 }), stop: async () => {}, pause: async () => {} }
  const remoteInputApi = {
    start: async () => ({ id: 'ri1', expires_s: Math.floor(Date.now() / 1000) + expiresInS }),
    stop: async () => {},
    send: async (id, data) => { sent.push(data); if (control.fail) throw control.fail },
    pause: async () => {},
  }
  let props
  const m = mountComponent(Shell, V => (props = V.reactive({ friend: F(), log: [], selfNode: 'M1', noBar: phone, remoteViewApi, remoteInputApi, eventHub: rh.hub, viewActive: phone ? true : null, beingViewed })))
  await settle(m)
  cp.remoteOn = true; await settle(m)
  cp.remoteTyping = true; await settle(m)
  return { m, rh, control, sent, props }
}
const frame = rh => rh.fire(FRAME_EVENT, { id: 'ri1', text: '測試通過', meta: { cols: 80, rows: 24 } })

globalThis.Terminal = class { attachCustomWheelEventHandler() {} open() {} onData() {} write() {} dispose() {} }   // 假 xterm：真的載入器在測試環境載不到
test.after(() => { delete globalThis.Terminal })

for (const phone of [false, true]) {
  const side = phone ? '手機（noBar）' : '電腦'

  test(`${side}：連線中寫等待那一句；進到打字後條上不寫字、回到額度列；沒有「遠端打字・」也沒有「含回答權限框」`, async () => {
    const { m, rh } = await mountTyping({ phone })
    try {
      assert.equal(cp.typingShown, true, '打字的元件掛上了')
      assert.equal(barText(m), INPUT_TEXT.waiting, '連線中：只有等待那一句')
      assert.match(bar(m).className, /typing-ask/)
      frame(rh); await settle(m)
      assert.equal(cp.rinEl.phase, 'typing', '真的進到打字（收到第一幅畫面）')
      assert.ok(m.find('.typing .usage-bar'), '打字中：條上不寫字，回到額度列')
      assert.doesNotMatch(bar(m).textContent, OLD_SENTENCE)
      assert.deepEqual(cp.bar.list(), [], '底部條沒有任何訊息排著（等待那一句也撤掉了）')
      assert.equal(bar(m).querySelector('button'), null, '條上沒有按鈕')
    } finally { m.unmount() }
  })

  test(`${side}：打字送不出去的紅字仍在（紅字、優先級 90 不變），下一次送出去就撤掉；不帶舊的固定頭尾`, async () => {
    const { m, rh, control, sent } = await mountTyping({ phone })
    try {
      frame(rh); await settle(m)
      control.fail = new Error(SEND_FAIL)
      cp.rinEl.sendKey('a'); await settle(m)
      assert.equal(sent.length, 1, '字真的送到打字通道（失敗是通道丟的）')
      assert.equal(barText(m), SEND_FAIL)
      assert.match(bar(m).className, /typing-danger/)
      const top = cp.bar.list()[0]
      assert.equal(top.priority, BAR_PRIORITY.remoteTyping); assert.equal(top.priority, 90)
      assert.deepEqual([...bar(m).children].map(s => s.className), ['bar-text'], '整句是它自己的，沒有固定頭尾')
      assert.doesNotMatch(bar(m).textContent, OLD_SENTENCE)
      control.fail = null
      cp.rinEl.sendKey('b'); await settle(m)
      assert.ok(m.find('.typing .usage-bar'), '下一次送出去了，紅字撤掉')
    } finally { m.unmount() }
  })

  test(`${side}：快到期：連線中接固定尾巴「・1 分鐘後結束」，打字中只剩「1 分鐘後結束」（警告色，不是紅字）`, async () => {
    const { m, rh } = await mountTyping({ phone, expiresInS: 30 })   // 離到期不到 60 秒＝馬上算快到期
    try {
      assert.equal(barText(m), `${INPUT_TEXT.waiting}・1 分鐘後結束`)
      assert.deepEqual([...bar(m).children].map(s => s.textContent), [INPUT_TEXT.waiting, '・1 分鐘後結束'], '尾巴是不截的固定一段')
      frame(rh); await settle(m)
      assert.equal(cp.rinEl.phase, 'typing')
      assert.equal(barText(m), '1 分鐘後結束')
      assert.match(bar(m).className, /typing-warn/); assert.doesNotMatch(bar(m).className, /typing-danger/, '快到期不是紅字')
      assert.equal(cp.bar.list()[0].priority, BAR_PRIORITY.remoteHint)
      assert.doesNotMatch(bar(m).textContent, OLD_SENTENCE)
    } finally { m.unmount() }
  })

  test(`${side}：別台連進這台的紅字（beingViewed，95）不受影響：打字中照樣出現，撤回後回到額度列`, async () => {
    const { m, rh, props } = await mountTyping({ phone })
    try {
      frame(rh); await settle(m)
      assert.ok(m.find('.typing .usage-bar'), '打字中條上不寫字')
      props.beingViewed = [{ id: 'v1', who: '辦公室筆電', window: 'asn西川', input: true, partnerId: PID_A }]; await settle(m)
      assert.equal(barText(m), '辦公室筆電 正在遠端操控')
      assert.match(bar(m).className, /typing-danger/)
      assert.equal(cp.bar.list()[0].priority, BAR_PRIORITY.beingViewed); assert.equal(BAR_PRIORITY.beingViewed, 95)
      props.beingViewed = []; await settle(m)
      assert.ok(m.find('.typing .usage-bar'), '連線結束就撤回')
    } finally { m.unmount() }
  })
}

test('沒有舊句子的兄弟副本：ui 底下（含手機、獨立視窗）找不到「遠端打字・」「含回答權限框」，也沒有打字那一句的 INPUT_TEXT 與樣式', () => {
  const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === 'vendor' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]))
  for (const f of walk(UI).filter(p => /\.(m?js|html|css)$/.test(p))) {
    const src = fs.readFileSync(f, 'utf8')
    assert.doesNotMatch(src, /遠端打字・|含回答權限框/, `${path.relative(UI, f)}：還有舊的打字那一句`)
    assert.doesNotMatch(src, /\.term-remote-typing|INPUT_TEXT\.typing|typingHead|typingTail/, `${path.relative(UI, f)}：還有打字那一句的殘留`)
  }
})
