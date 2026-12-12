import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createOpRunner, PartnerOpStrip } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { opLineNote, runFor } from '../../ui/lib/mobile/mobile-ops.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { currentResult, dismissResult } from '../../ui/lib/core/ui-kit.mjs'
import { PID } from '../fake-relay.mjs'
import { opFailInChatBar } from '../../ui/lib/mobile/mobile.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const FR = { id: 'M1/p1', node: 'M1', agent: 'p1', nick: '小文', engine: 'claude', status: 'online', partnerId: PID('M1', 'p1') }

test('#2425 P9 後半 名單頁沒有操作進度條：不放元件、不註冊，名單上方不再多一條', () => {
  assert.doesNotMatch(read('ui/pages/list/list.html'), /partner-op-strip/)
  assert.doesNotMatch(read('ui/pages/list/list.js'), /partner-op-strip|PartnerOpStrip/)
})

test('#2425 P9 後半 名單頁每個對話窗格都接上名單列選單的進度：note、按住暫停、放開繼續', () => {
  const html = read('ui/pages/list/list.html')
  assert.match(html, /<chat-pane v-for="t in mergedTabs"[^>]*:op-note="opNoteOf\(t\.id\)" @op-hold="opRunner\.hold\(t\.id\)" @op-release="opRunner\.release\(t\.id\)"/)
})

test('#2425 P9 後半 名單列選單開始的操作，點進那位的對話後底部條看得到目前進度，做完那一行消失', async () => {
  const state = { runs: {} }
  let finish
  const run = (api, f, op, input, h) => new Promise(res => { h.onUpdate({ phase: 'working', done: false, text: '正在關閉…' }); finish = () => { const v = { phase: 'done', done: true, text: '已關閉。' }; h.onUpdate(v); res(v) } })
  const runner = createOpRunner({ api: {}, state, run, failAt: 'list', setTimer: () => 0, clearTimer: () => {} })
  let props
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend: FR, log: [], noBar: true, opNote: null })))
  try {
    await settle(m)
    assertNoEl(m, '.typing.typing-op')
    void runner.start(FR, 'close', {})
    props.opNote = opLineNote(runFor(state.runs, FR.id)); await settle(m)
    assert.ok(m.find('.typing.typing-op'), '底部條進入操作進度')
    assert.match(m.find('.typing .bar-text').textContent, /^小文：正在關閉/)
    finish(); await settle(m)
    props.opNote = opLineNote(runFor(state.runs, FR.id)); await settle(m)
    assert.match(m.find('.typing .bar-text').textContent, /^小文：已關閉/)
    runner.dismiss(FR.id)
    props.opNote = opLineNote(runFor(state.runs, FR.id)); await settle(m)
    assertNoEl(m, '.typing.typing-op', '進度消失後回到平常那一行')
  } finally { m.unmount(); dismissResult() }
})

test('#2425 P9 後半 終端分頁仍有操作進度條：功能列在終端分頁（沒有底部條）用 op-strip，名單頁的 .op-slot 還在', async () => {
  assert.match(read('ui/lib/chat/actionbar.mjs'), /<teleport :to="opSlot" :disabled="!opSlot" v-if="!opLine"><partner-op-strip /)
  assert.match(read('ui/pages/list/list.html'), /<div class="op-slot" ref="termOpSlotEl">/)
  const state = { runs: { [FR.id]: { op: 'close', name: '小文', seq: 1, view: { phase: 'working', done: false, text: '正在關閉…' } } } }
  const runner = createOpRunner({ api: {}, state, setTimer: () => 0, clearTimer: () => {} })
  const m = mountComponent(PartnerOpStrip, { runner, runs: state.runs, only: FR.id })
  try {
    await settle(m)
    assert.match(m.find('.op-strip .op-strip-row').textContent, /小文：正在關閉/)
  } finally { m.unmount() }
})

const endOf = async (op, view, { announce = () => true, failAt = 'list' } = {}) => {
  dismissResult()
  const run = async (api, f, o, input, h) => { h.onUpdate({ phase: 'working', done: false, text: '處理中…' }); dismissResult(); return view }
  const got = []
  const runner = createOpRunner({ api: {}, state: { runs: {} }, run, failAt, announce, onRecord: e => got.push(e), setTimer: () => 0, clearTimer: () => {} })
  await runner.start(FR, op, {})
  const out = { text: currentResult().text, kind: currentResult().kind, recorded: got.length }
  dismissResult()
  return out
}

test('#2425 P9 後半 沒開那位對話：做完什麼都沒留下的（結果不確定、移除成功）結束時用同一個小視窗講一次', async () => {
  const a = await endOf('resume', { phase: 'unconfirmed', done: true, text: '已送出，還沒收到結果' })
  assert.equal(a.text, '小文：已送出，還沒收到結果'); assert.equal(a.kind, 'ok'); assert.equal(a.recorded, 0)
  const b = await endOf('remove', { phase: 'done', done: true, text: '已移除' })
  assert.equal(b.text, '小文：已移除'); assert.equal(b.recorded, 0)
})

test('#2425 P9 後半 已經留在對話串、或後台已寫小字的成功，結束時不重複講', async () => {
  for (const op of ['rename', 'model', 'close', 'handover', 'resume', 'restart']) {
    const r = await endOf(op, { phase: 'done', done: true, text: '好了' })
    assert.equal(r.recorded, 1, op); assert.equal(r.text, '', op + '：只留對話串那一行')
  }
  const n = await endOf('handover', { phase: 'done', done: true, text: '已換班', noted: true })
  assert.equal(n.text, '', '後台已寫小字')
})

test('#2425 P9 後半 失敗只跳一次失敗提示（結束時不再另講）；對話開著的那位（announce 為否）結束時也不講', async () => {
  const f = await endOf('close', { phase: 'failed', done: true, text: '沒有成功：不行' })
  assert.equal(f.kind, 'fail'); assert.match(f.text, /^小文：沒有成功/)
  const q = await endOf('resume', { phase: 'unconfirmed', done: true, text: '已送出，還沒收到結果' }, { announce: () => false })
  assert.equal(q.text, '')
  const arc = await endOf('archive', { phase: 'done', done: true, text: '已封存' })
  assert.equal(arc.text, '', '封存的結果提示由封存流程自己出')
})

test('#2425 P9 後半 手機：長按名單列操作也走同一套，對話沒開著才講；接線在 use-ops-requests.mjs', async () => {
  const src = read('ui/pages/m/use-ops-requests.mjs')
  assert.match(src, /announce: f => !opFailInChatBar\(f\?\.id, \{ tab: nav\.tab, lastChat: lastChat\.value \}\)/)
  const viewing = { tab: 'chats', lastChat: FR.id }
  const r = await endOf('resume', { phase: 'unconfirmed', done: true, text: '已送出，還沒收到結果' }, { failAt: '', announce: f => !opFailInChatBar(f?.id, { tab: 'list', lastChat: viewing.lastChat }) })
  assert.equal(r.text, '小文：已送出，還沒收到結果')
  const v = await endOf('resume', { phase: 'unconfirmed', done: true, text: '已送出，還沒收到結果' }, { failAt: '', announce: f => !opFailInChatBar(f?.id, viewing) })
  assert.equal(v.text, '')
})
