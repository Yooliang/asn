// 夥伴操作的結果進對話底部那一條（開發紀律四之二）：
//   - 對話開著、那一條看得到時，失敗那一行留在條上（不跳結果提示、依字數 6～12 秒自動退回額度列，滑鼠停著／手指按住暫停，#3827）；
//   - 名單頁、封存／取消封存、對話沒開著時，失敗仍走結果提示，不會無聲失敗；
//   - 失敗與「換班接手」成功要在對話尾端留一行記錄（同一次只留一次、對話記錄才帶交接檔位置），其他成功也留（#2036），進行中不留。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOpRunner, runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { opLineNote, opWantsRecord, runFor } from '../../ui/lib/mobile/mobile-ops.mjs'
import { opFailInChatBar } from '../../ui/lib/mobile/mobile.mjs'
import { currentResult, dismissResult } from '../helpers/page-result.mjs'
import { toastDuration } from '../../ui/lib/core/ui-kit.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { PID, fid } from '../fake-relay.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const F = (node, agent) => ({ id: fid(node, agent), node, partnerId: PID(node, agent), agent, nick: agent, status: 'online', engine: 'claude', device: '設備' })
const quiet = async fn => { const o = console.info; console.info = () => {}; try { await fn() } finally { console.info = o; dismissResult() } }
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const failing = text => async () => ({ phase: 'failed', done: true, text })
const runner = (state, run, extra = {}) => createOpRunner({ api: {}, state, run, setTimer: () => 0, clearTimer: () => {}, ...extra })

test('失敗（對話開著）：留在底部那一條，帶第幾次送出；不跳結果提示；依字數排 6～12 秒自動清掉（按住暫停）；下一次送出也會蓋掉它', async () => {
  await quiet(async () => {
    const state = { runs: {} }, f = F('H', '小文')
    let nowMs = 10_000, seq = 0
    const timers = new Map()
    const msg = '沒有成功：那台電腦沒回應'
    const wantMs = toastDuration('fail', `${msg}，再按一次就會重試`)
    const r = createOpRunner({ api: {}, state, run: failing(msg), failInBar: () => true, now: () => nowMs, setTimer: (fn, ms) => { timers.set(++seq, { fn, ms }); return seq }, clearTimer: id => timers.delete(id) })
    await r.start(f, 'close', {})
    const run = runFor(state.runs, f.id)
    assert.equal(run.view.phase, 'failed'); assert.equal(run.seq, 1); assert.equal(run.name, '小文')
    assert.equal(currentResult().text, '', '不再另外跳提示')
    assert.equal(opLineNote(run).record, true)
    assert.match(opLineNote(run).text, /^小文：沒有成功：那台電腦沒回應，再按一次就會重試$/)
    assert.deepEqual([...timers.values()].map(x => x.ms), [wantMs], '依字數排 6～12 秒自動退回')
    nowMs += 2000
    r.hold(f.id)
    assert.equal(timers.size, 0, '按住暫停倒數')
    nowMs += 30_000
    assert.ok(runFor(state.runs, f.id), '按住期間不消失')
    r.release(f.id)
    assert.deepEqual([...timers.values()].map(x => x.ms), [wantMs - 2000], '放開用剩餘時間繼續倒數')
    const fire = [...timers.values()][0].fn; timers.clear(); fire()
    assert.equal(runFor(state.runs, f.id), null, '時間到自動清掉失敗條')
    await r.start(f, 'close', {})
    const ok = async (a, fr, op, input, o) => { o.onUpdate({ phase: 'working', done: false, text: '處理中…' }); const v = { phase: 'done', done: true, text: '已關閉。' }; o.onUpdate(v); return v }
    await runner(state, ok, { failInBar: () => true }).start(f, 'close', {})
    assert.equal(runFor(state.runs, f.id).view.phase, 'done', '下一個結果蓋掉失敗那一行')
  })
})

test('失敗（對話沒開著、封存與取消封存、名單頁）：仍走結果提示並清掉狀態列，不會無聲失敗', async () => {
  for (const [name, op, extra] of [
    ['對話沒開著', 'close', { failInBar: () => false }],
    ['封存', 'archive', { failInBar: () => true }],
    ['取消封存', 'unarchive', { failInBar: () => true }],
    ['名單頁（沒給 failInBar）', 'close', {}],
  ]) {
    await quiet(async () => {
      const state = { runs: {} }, f = F('H', '小文')
      await runner(state, failing('沒有成功：那台電腦沒回應'), { failAt: 'list', ...extra }).start(f, op, {})
      assert.equal(currentResult().kind, 'fail', name); assert.match(currentResult().text, /^小文：沒有成功/, name)
      assert.deepEqual(state.runs, {}, name + '：狀態列沒有留下失敗那一行')
    })
  }
})

test('failInBar 把「哪位夥伴、什麼操作」交給呼叫端判斷（對話開著的那位才留在條上）', async () => {
  await quiet(async () => {
    const seen = [], state = { runs: {} }, f = F('H', '小文')
    await runner(state, failing('沒有成功：x'), { failInBar: (friend, op) => { seen.push([friend.id, op]); return false } }).start(f, 'restart', {})
    assert.deepEqual(seen, [[f.id, 'restart']])
  })
})

// 手機：failInBar 的判斷用 opFailInChatBar（mobile.mjs），use-ops-requests.mjs 把 nav.tab 與 lastChat 交給它。
// 從「夥伴」分頁長按名單列操作時，lastChat 也有值（上一次看的那一位），只比夥伴代號會把失敗留在看不到的那一條上＝無聲失敗
test('手機：人在夥伴分頁長按名單列操作失敗，仍走結果提示、不進條（舊寫法只比夥伴代號會進條，無聲失敗）', async () => {
  await quiet(async () => {
    const view = { tab: 'list', lastChat: 'M1/小文' }, f = { ...F('M1', '小文'), id: 'M1/小文' }
    const state = { runs: {} }
    await runner(state, failing('沒有成功：那台電腦沒回應'), { failAt: 'list', failInBar: x => opFailInChatBar(x?.id, view) }).start(f, 'close', {})
    assert.equal(currentResult().kind, 'fail', '夥伴分頁看不到對話底部那一條，要跳結果提示'); assert.match(currentResult().text, /^小文：沒有成功/)
    assert.deepEqual(state.runs, {}, '條上沒有留下失敗那一行')
  })
})

test('手機：人正在「對話」分頁看著這位的對話，失敗才進條；看的是別位、或在設定與通知分頁都走結果提示', async () => {
  const f = { ...F('M1', '小文'), id: 'M1/小文' }
  const cases = [
    ['對話分頁、正是這位', { tab: 'chats', lastChat: f.id }, true],
    ['對話分頁、看的是別位', { tab: 'chats', lastChat: 'M1/小武' }, false],
    ['夥伴分頁、lastChat 是這位', { tab: 'list', lastChat: f.id }, false],
    ['設定分頁', { tab: 'me', lastChat: f.id }, false],
    ['通知分頁', { tab: 'notice', lastChat: f.id }, false],
    ['還沒有最後一則', { tab: 'chats', lastChat: '' }, false],
  ]
  for (const [name, view, inBar] of cases) {
    await quiet(async () => {
      const state = { runs: {} }
      await runner(state, failing('沒有成功：那台電腦沒回應'), { failAt: 'list', failInBar: x => opFailInChatBar(x?.id, view) }).start(f, 'close', {})
      if (inBar) { assert.equal(currentResult().text, '', name + '：不再另外跳提示'); assert.equal(runFor(state.runs, f.id).view.phase, 'failed', name + '：留在條上') }
      else { assert.equal(currentResult().kind, 'fail', name + '：走結果提示'); assert.deepEqual(state.runs, {}, name) }
    })
  }
  assert.equal(opFailInChatBar('', { tab: 'chats', lastChat: '' }), false, '沒有夥伴代號不算')
  assert.equal(opFailInChatBar(undefined, { tab: 'chats', lastChat: undefined }), false)
})

test('要不要留記錄：失敗一律留；改名、切換模型、關閉、換班接手、喚醒、重開成功也留；詳情與移除成功、進行中、還沒確認不留', () => {
  const rec = (op, phase) => opLineNote({ op, name: '小文', view: { phase, done: phase !== 'working', text: '字' } }).record
  for (const op of ['close', 'resume', 'restart', 'remove', 'rename', 'model', 'info', 'handover']) assert.equal(rec(op, 'failed'), true, op + ' 失敗')
  for (const op of ['close', 'resume', 'restart', 'rename', 'model', 'handover']) assert.equal(rec(op, 'done'), true, op + ' 成功')
  for (const op of ['remove', 'info']) assert.equal(rec(op, 'done'), false, op + ' 成功不留')
  for (const op of ['close', 'handover']) { assert.equal(rec(op, 'working'), false, op + ' 進行中不留'); assert.equal(rec(op, 'unconfirmed'), false, op + ' 還沒確認不留') }
  assert.equal(opWantsRecord('handover', 'done'), true)
  assert.equal(opLineNote({ op: 'handover', seq: 3, name: '小文', view: { phase: 'done', done: true, text: '已換班，新視窗接手了' } }).seq, 3, '帶著第幾次送出')
})

test('換班接手成功：底部條沒有交接檔路徑；對話記錄有路徑與設備名', async () => {
  const PATH = 'C:\\Users\\asn西川\\.asn\\handoff\\交接.md'
  const api = {
    partnerOp: async () => ({ id: 'op1' }),
    partnerOps: async () => ({ ops: [{ id: 'op1', status: 'ok', result: { handoff_path: PATH, handoff_done: true, note_rid: 'rid-1' } }] }),
  }
  await quiet(async () => {
    const state = { runs: {} }, f = F('H', '小文'), got = []
    const v = await createOpRunner({ api, state, onRecord: e => got.push(e), run: (a, fr, op, input, o) => runPartnerOp(a, fr, op, input, { ...o, now: () => 1_000_000, sleep: async () => {} }), setTimer: () => 0, clearTimer: () => {} }).start(f, 'handover', {})
    assert.equal(v.phase, 'done')
    const n = opLineNote(runFor(state.runs, f.id))
    assert.equal(n.record, true)
    assert.equal(n.text, '小文：已換班，新視窗接手了')
    assert.doesNotMatch(n.text, /handoff|交接檔|C:\\|\.md/)
    assert.equal(got.length, 1)
    assert.equal(Object.values(got[0].text).join(''), `小文：已換班，新視窗接手了。交接檔位置：${PATH}（在 設備）`)
    assert.equal(got[0].rid, 'rid-1')
  })
})

// ---- 接進 ChatPane：每個結果只留一次記錄 ----
const note = (op, phase, text, seq) => opLineNote({ op, seq, name: '小文', view: { phase, done: phase !== 'working', text } })
const pane = V => V.reactive({ friend: { id: 'M1/p1', node: 'M1', agent: 'p1', nick: '小文', engine: 'claude', status: 'online', partnerId: PID('M1', 'p1') }, log: [], noBar: true, opNote: null })

test('ChatPane：只畫底部條，不自己寫記錄（記錄由操作執行器完成那一刻寫，換夥伴再換回來條上看得到、對話串不多一行）', async () => {
  let props
  const m = mountComponent(ChatPane, V => (props = pane(V)))
  const records = () => (m.emitted('bar-record') ?? []).map(a => a[0])
  try {
    await settle(m)
    props.opNote = note('handover', 'done', '已換班，新視窗接手了', 1); await settle(m)
    props.opNote = note('restart', 'failed', '沒有成功：那台電腦沒回應', 3); await settle(m)
    assert.equal(m.find('.typing .bar-text')?.textContent.includes('沒有成功'), true, '條上看得到')
    const back = props.friend
    props.friend = { ...back, id: 'M1/p2', agent: 'p2', nick: '小武', partnerId: PID('M1', 'p2') }; props.opNote = null; await settle(m)
    props.friend = back; props.opNote = note('restart', 'failed', '沒有成功：那台電腦沒回應', 3); await settle(m)
    assert.equal(m.find('.typing .bar-text')?.textContent.includes('沒有成功'), true, '條上又看得到那一行')
    assert.deepEqual(records(), [], '窗格不寫記錄')
  } finally { m.unmount() }
})
