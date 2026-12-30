import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { createAskOrigin, originOf } = await import('../../ui/lib/notice/ask-origin.mjs')
const { createAskView } = await import('../../ui/lib/notice/ask-view.mjs')
const { BOX_TEXT } = await import('../../ui/lib/notice/ask-box.mjs')
const { runPartnerOp } = await import('../../ui/lib/partner/partner-ops-ui.mjs')
const { STUCK_SCREENS } = await import('../../ui/lib/launch/stuck-screens.mjs')
probe.unmount()
globalThis.Vue = probe.Vue
const { reactive, ref, nextTick } = probe.Vue

const stuckLabel = STUCK_SCREENS.find(s => s.code === 'trust').label
const winOf = (id, extra = {}) => ({ id, partnerId: `p_${'a'.repeat(20)}`, node: 'Q', nick: 'demo', device: '辦公室', status: 'idle', psm: stuckLabel, ...extra })
const later = () => new Promise(r => setImmediate(r))

function setup({ answer, remote = true, ready = true, waitMs = 8000 } = {}) {
  const state = reactive({ friend: winOf('Q/p1'), remote, timers: [] })
  const runs = []
  const run = (ops, f, op, input, h) => new Promise(resolve => { runs.push({ f, op, h, resolve }) })
  const session = { pq: reactive({ cur: null, friendId: '', result: null, waiting: false }), quiet: { has: () => false }, pqWaiting: ref([]), permView: ref(null), permHold: { state: { key: '' } }, permOn: {} }
  const setTimer = (fn, ms) => { state.timers.push({ fn, ms }); return state.timers.length }
  const view = createAskView({ friend: () => state.friend, friends: () => [state.friend], session, canOpen: () => ready, viaRemote: () => state.remote, ops: {}, scroll: () => {}, originOpts: { run, waitMs, setTimer, clearTimer: () => {} } })
  return { state, runs, view }
}

test('#4813 originOf：ASN 開的、自己開的、看不出來', () => {
  assert.equal(originOf({ opened_by: 'asn' }), 'asn')
  assert.equal(originOf({ opened_by: 'user' }), 'own')
  assert.equal(originOf({ by_asn: false }), 'own')
  assert.equal(originOf({}), 'unknown')
  assert.equal(originOf(null), 'unknown')
})

test('#4813 夥伴詳情的結果帶回原始欄位，判斷才有東西可看', async () => {
  const api = { partnerOp: async () => ({ id: 'op1' }), partnerOps: async () => ({ ops: [{ id: 'op1', status: 'ok', result: { opened_by: 'user' } }] }) }
  const v = await runPartnerOp(api, { node: 'Q', partnerId: `p_${'a'.repeat(20)}`, agent: 'demo' }, 'info', {}, { sleep: async () => {} })
  assert.deepEqual(v.result, { opened_by: 'user' })
})

test('#4813 別台的黃框：問到之前鈕灰著，答案是自己開的就改寫說明，同一次等待只問一次', async () => {
  const s = setup()
  await nextTick()
  assert.equal(s.runs.length, 1)
  assert.equal(s.runs[0].op, 'info')
  assert.deepEqual([s.view.askBox.value.openOff, s.view.askBox.value.away], [true, BOX_TEXT.checking])
  s.runs[0].resolve({ phase: 'done', result: { opened_by: 'user' } })
  await later()
  assert.deepEqual([s.view.askBox.value.mode, s.view.askBox.value.open], ['away', ''])
  assert.match(s.view.askBox.value.away, /不是從 ASN 開的/)
  s.state.friend.psm = stuckLabel
  await nextTick()
  assert.equal(s.runs.length, 1, '重畫不重問')
})

test('#4813 答案是 ASN 開的：鈕亮起來；視窗換一扇（先不等了、再等）會重問', async () => {
  const s = setup()
  await nextTick()
  s.runs[0].resolve({ phase: 'done', result: { opened_by: 'asn' } })
  await later()
  assert.deepEqual([s.view.askBox.value.mode, s.view.askBox.value.open, s.view.askBox.value.openOff], ['open', '開啟終端選擇', false])
  s.state.friend = winOf('Q/p1', { psm: '' })
  await nextTick()
  assert.equal(s.view.askBox.value, null)
  s.state.friend = winOf('Q/p1')
  await nextTick()
  assert.equal(s.runs.length, 2)
  assert.equal(s.view.askBox.value.openOff, true)
})

test('#4813 問不到（失敗、舊版沒帶欄位、等太久）：照現在出鈕', async () => {
  for (const settle of [s => s.runs[0].resolve({ phase: 'failed', done: true }), s => s.runs[0].resolve({ phase: 'done', result: {} }), s => s.state.timers[0].fn()]) {
    const s = setup()
    await nextTick()
    settle(s)
    await later()
    assert.deepEqual([s.view.askBox.value.mode, s.view.askBox.value.open, s.view.askBox.value.openOff], ['open', '開啟終端選擇', false])
  }
})

test('#4813 本機看的、或根本開不了終端：不問', async () => {
  for (const o of [{ remote: false }, { ready: false }]) {
    const s = setup(o)
    await nextTick()
    assert.equal(s.runs.length, 0)
  }
})

test('#4813 接線：兩頁都把夥伴操作出口交給選項框，對話窗標明終端是從別台看的', async () => {
  const fs = await import('node:fs')
  const read = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8')
  assert.match(read('pages/list/use-desk-ask.mjs'), /remote: permAskApi, ops: opDialogApi,/)
  assert.match(read('pages/chat/chat.js'), /remote: permAskApi, ops: chatBarApi,/)
  assert.match(read('lib/notice/desk-ask.mjs'), /viaRemote: \(\) => !!pane\(\)\?\.termBar\?\.remote,\s+ops,/)
  assert.match(read('lib/chat/chatpane/pane-term.mjs'), /\{ ready: true, remote: true, on: remoteShown\.value/)
  assert.match(read('parts/ask-box.mjs'), /v-if="box\.open" :disabled="box\.openOff"/)
})
