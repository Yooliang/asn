import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createOpRunner, PartnerOpStrip } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { opLineNote, runFor } from '../../ui/lib/mobile/mobile-ops.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { dismissResult } from '../../ui/lib/core/ui-kit.mjs'
import { PID } from '../fake-relay.mjs'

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
    assert.equal(m.find('.typing.typing-op'), null)
    void runner.start(FR, 'close', {})
    props.opNote = opLineNote(runFor(state.runs, FR.id)); await settle(m)
    assert.ok(m.find('.typing.typing-op'), '底部條進入操作進度')
    assert.match(m.find('.typing .bar-text').textContent, /^小文：正在關閉/)
    finish(); await settle(m)
    props.opNote = opLineNote(runFor(state.runs, FR.id)); await settle(m)
    assert.match(m.find('.typing .bar-text').textContent, /^小文：已關閉/)
    runner.dismiss(FR.id)
    props.opNote = opLineNote(runFor(state.runs, FR.id)); await settle(m)
    assert.equal(m.find('.typing.typing-op'), null, '進度消失後回到平常那一行')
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
