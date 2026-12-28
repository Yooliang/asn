import test from 'node:test'
import assert from 'node:assert/strict'
import { rigHub } from '../helpers/rig-hub.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

const mounted = [], unmount = []
let watchers = []
globalThis.Vue = {
  ref: v => { let now = v; return { get value() { return now }, set value(x) { now = x; settle() } } },
  computed: fn => ({ get value() { return fn() } }),
  watch: (s, cb, o) => { const src = typeof s === 'function' ? s : () => s.value; const w = { src, cb, last: src() }; watchers.push(w); if (o?.immediate) cb(w.last) },
  nextTick: () => new Promise(r => setTimeout(r, 1)),
  onMounted: fn => mounted.push(fn),
  onBeforeUnmount: fn => unmount.push(fn),
}
const settle = () => { for (const w of watchers) { const v = w.src(); if (v !== w.last) { const old = w.last; w.last = v; w.cb(v, old) } } }
globalThis.Terminal = class { attachCustomWheelEventHandler() {} open() {} onData() {} write() {} dispose() {} }
globalThis.document ??= { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' }
const { RemoteInput, INPUT_TEXT } = await import('../../ui/lib/term/term-remote-input.mjs')
const { FRAME_EVENT, END_EVENT } = await import('../../ui/lib/term/term-remote.mjs')
const { ENTER_DELAY_MS, createLineSender } = await import('../../ui/lib/term/term-line.mjs')
const { createTermViewSession } = await import('../../ui/lib/term/term-view.mjs')

const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = (fn, what) => waitFor(fn, { what, timeout: 8000, step: 5 })

async function remote({ slow = 0, fail = () => false } = {}) {
  mounted.length = 0; watchers = []
  const rh = rigHub(), got = [], began = [], events = []
  let n = 0
  const api = {
    start: async () => ({ id: 'i' + ++n, expires_s: 0 }),
    stop: async () => {}, pause: async () => {},
    send: async (id, data) => { began.push([data, Date.now()]); await sleep(slow); if (fail(data, began.length)) throw new Error('打太快了，這段沒有送出，請再試一次'); got.push([id, data]) },
  }
  const st = RemoteInput.setup({ api, eventHub: rh.hub, node: 'H', name: '小乙', machine: '', active: true, snap: null, barInline: true }, { emit: (k, v) => events.push([k, v]) })
  st.host.value = { isConnected: true, contains: () => false, getRootNode: () => document, addEventListener() {}, removeEventListener() {} }
  for (const f of mounted) f()
  const typing = async id => { await until(() => st.phase.value === 'waiting', '連上'); rh.fire(FRAME_EVENT, { id, text: '畫面', meta: { cols: 80, rows: 24 } }); assert.equal(st.phase.value, 'typing') }
  await typing('i1')
  return { st, rh, began, typing, got: () => got.map(x => x[1]).join(''), ids: () => got.map(x => x[0]), unsent: () => events.filter(e => e[0] === 'unsent').map(e => e[1]) }
}
const localLines = send => { const unsent = []; return { unsent, lines: createLineSender({ send, askPaste: { value: null }, emit: (k, t) => unsent.push(t) }) } }

test('#8531 網路慢，第一句還沒送完就送第二句：兩句各自成一行，不黏在一起', async () => {
  const r = await remote({ slow: 300 })
  r.st.sendLine('執行測試')
  await until(() => r.got() === '執行測試', '第一句的字到了')
  await sleep(50)
  r.st.sendLine('不要刪檔')
  await until(() => r.got().split('\r').length === 3, '兩次 Enter 都到了')
  assert.equal(r.got(), '執行測試\r不要刪檔\r')
  assert.deepEqual(r.unsent(), [])
})

test('#8531 送出一句後馬上按方向鍵：方向鍵排在那句的 Enter 後面', async () => {
  const r = await remote({ slow: 100 })
  r.st.sendLine('ls')
  await until(() => r.got() === 'ls', '字到了、Enter 還沒按')
  await sleep(20)
  r.st.sendKey('\x1b[B')
  await until(() => r.got().includes('\x1b[B') && r.got().includes('\r'), '都送到了')
  assert.equal(r.got(), 'ls\r\x1b[B')
})

test('#8531 還在連線時先送一句、再按方向鍵：一開始打字就照同一條隊送', async () => {
  const r = await remote({ slow: 40 })
  r.rh.fire(END_EVENT, { id: 'i1', text: '時間到了' })
  r.st.sendLine('ls')
  r.st.sendKey('\x1b[A')
  await r.typing('i2')
  r.st.sendKey('\x1b[B')
  await until(() => ['\r', '\x1b[A', '\x1b[B'].every(k => r.got().includes(k)), '都送到了')
  assert.equal(r.got(), 'ls\r\x1b[A\x1b[B')
})

test('#8531 前一句沒送出：放回輸入框、不按 Enter，後面那句照樣送完整一行；排著的按鍵不送，之後按的照常', async () => {
  const r = await remote({ slow: 30, fail: d => d === '第一句' })
  r.st.sendLine('第一句')
  r.st.sendLine('第二句')
  r.st.sendKey('\x1b[B')
  await until(() => r.got().includes('\r'), '第二句送完')
  await sleep(80)
  assert.deepEqual(r.unsent(), ['第一句'])
  assert.equal(r.got(), '第二句\r')
  r.st.sendKey('\x1b[A')
  await until(() => r.got().includes('\x1b[A'), '之後按的照常')
})

test('#8531 那句的 Enter 沒送出：排在後面的句子照順序放回輸入框，不接在它後面打', async () => {
  let once = true
  const r = await remote({ slow: 20, fail: d => d === '\r' && once && !(once = false) })
  r.st.sendLine('甲'); r.st.sendLine('乙'); r.st.sendLine('丙')
  await until(() => r.unsent().length > 0, '放回')
  assert.equal(r.got(), '甲')
  assert.deepEqual(r.unsent(), ['乙\n丙'])
  assert.match(r.st.warn.value, /沒有送出/)
  r.st.sendLine('丁')
  await until(() => r.got().endsWith('丁\r'), '之後的照樣送')
  assert.equal(r.got(), '甲丁\r')
})

test('#8531 結束看終端：還沒輪到的句子放回輸入框；重新連上後不補按上一次的 Enter、不送上一次排著的按鍵，也不用等舊的那次', async () => {
  const r = await remote({ slow: 100 })
  r.st.sendLine('甲'); r.st.sendLine('乙'); r.st.sendLine('丙'); r.st.sendKey('\x1b[B')
  await until(() => r.got() === '甲', '甲的字到了、Enter 還沒按')
  r.rh.fire(END_EVENT, { id: 'i1', text: '時間到了' })
  assert.deepEqual(r.unsent(), ['乙\n丙'])
  r.st.sendLine('丁')
  await r.typing('i2')
  await until(() => r.got().includes('丁\r'), '新的那句送完')
  r.st.sendKey('x')
  await until(() => r.got().endsWith('x'), '最後按的也到了')
  assert.equal(r.got(), '甲丁\rx')
  assert.deepEqual(r.unsent(), ['乙\n丙'])
})

test('#8531 結束時正在送的那句一直沒回來：重新連上後的句子和按鍵照樣送得出去', async () => {
  const sent = []
  let stuck = true
  const { lines } = localLines(d => { sent.push(d); return stuck ? new Promise(() => {}) : Promise.resolve(true) })
  lines.sendLine('舊的')
  await sleep(5)
  assert.equal(lines.takeLeft(), null)
  stuck = false
  lines.sendLine('新的')
  await until(() => sent.length === 3, '新的那句送完')
  assert.deepEqual(sent, ['舊的', '新的', '\r'])
})

test('#8531 結束時正在送的那句後來失敗：放回輸入框，不連累重新連上後排著的按鍵', async () => {
  const r = await remote({ slow: 120, fail: d => d === '甲' })
  r.st.sendLine('甲')
  await sleep(10)
  r.rh.fire(END_EVENT, { id: 'i1', text: '時間到了' })
  r.st.sendKey('\x1b[A')
  await r.typing('i2')
  r.st.sendKey('\x1b[B')
  await until(() => r.got().includes('\x1b[B'), '兩顆都送到')
  assert.equal(r.got(), '\x1b[A\x1b[B')
  assert.deepEqual(r.unsent(), ['甲'])
})

test('#8531 上一次的 Enter 在重新連上後才回報沒送出：不把這一次排著的句子退回去', async () => {
  let fail
  const { lines, unsent } = localLines(d => (d === '\r' && !fail ? new Promise(r => { fail = () => r(false) }) : sleep(40).then(() => true)))
  lines.sendLine('舊的')
  await until(() => fail, '舊的 Enter 送出、還沒回')
  assert.equal(lines.takeLeft(), null)
  lines.sendLine('新一'); lines.sendLine('新二')
  await sleep(5)
  fail()
  await sleep(20)
  assert.deepEqual(unsent, [])
})

test('#8531 多行照樣先問一次，按送出後和前後的句子排同一條', async () => {
  const r = await remote({ slow: 60 })
  r.st.sendLine('前一句')
  r.st.sendLine('一\n二')
  assert.equal(r.st.askPaste.value, '一\n二')
  r.st.pasteYes()
  r.st.sendLine('後一句')
  await until(() => r.got().split('\r').length === 4, '三次 Enter')
  assert.equal(r.got(), '前一句\r一\n二\r後一句\r')
  assert.ok(INPUT_TEXT.sendFailed)
})

test('#8531 本機終端：第一句馬上送、隔一下按 Enter，沒有變慢；連送兩句也不黏在一起', async () => {
  const at = []
  const session = createTermViewSession({
    sendInput: async (id, d) => { at.push([d, Date.now()]) }, open: async () => 7, close: async () => {}, hub: rigHub().hub,
    createTerm: async () => ({ write() {}, resize() {}, dispose() {} }),
  })
  await session.start()
  const { lines, unsent } = localLines((d, p) => session.sendText(d, p))
  const t0 = Date.now()
  lines.sendLine('ls'); lines.sendLine('pwd')
  await until(() => at.length === 4, '兩句都送完')
  assert.deepEqual(at.map(x => x[0]), ['ls', '\r', 'pwd', '\r'])
  assert.ok(at[0][1] - t0 < 60, '第一句不用等')
  assert.ok(at[1][1] - at[0][1] < ENTER_DELAY_MS + 100, 'Enter 隔的時間和以前一樣')
  assert.deepEqual(unsent, [])
  session.stop()
})

test.after(() => { for (const f of unmount) f() })
