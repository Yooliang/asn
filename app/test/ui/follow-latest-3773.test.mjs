import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()

const ROW = 100, VIEW = 300
const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
const them = n => ({ k: 'them', id: `t${n}`, text: `第 ${n} 則`, t: 1000 + n })
const mine = n => ({ k: 'me', id: `m${n}`, text: `我的 ${n}`, t: 1 })
const rows = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => them(from + i))

async function open(log, { friend: f = friend, slots, tail = () => 0, ref, loadOlder = null } = {}) {
  let props
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend: f, log, noBar: true, ref, loadOlder })), { slots })
  const box = m.find('.msgs')
  let top = 0
  const height = () => props.log.length * ROW + tail()
  const clamp = v => Math.max(0, Math.min(v, height() - VIEW))
  Object.defineProperty(box, 'scrollTop', { configurable: true, get: () => top, set: v => { top = clamp(v) } })
  Object.defineProperty(box, 'scrollHeight', { configurable: true, get: height })
  Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => VIEW })
  box.getBoundingClientRect = () => ({ top: 0, bottom: VIEW })
  const layout = () => {
    for (const el of m.findAll('.msgs .msg[data-i]')) {
      const at = () => Number(el.getAttribute('data-i')) * ROW - top
      el.getBoundingClientRect = () => ({ top: at(), bottom: at() + ROW })
    }
  }
  const settle = async () => { layout(); for (let i = 0; i < 4; i++) await globalThis.Vue.nextTick() }
  const scroll = async v => { top = clamp(v); box.dispatchEvent(new globalThis.Event('scroll')); await settle() }
  const update = async (next, change = {}) => { layout(); Object.assign(props, change, { log: next }); await settle() }
  const firstSeen = () => props.log[Math.floor(top / ROW)].text
  const button = () => m.find('.to-latest-btn')
  const noButton = () => assertNoEl(m, '.to-latest-btn')
  await settle()
  await scroll(height())
  return { m, props, scroll, update, firstSeen, button, noButton, settle, top: () => top, bottom: () => height() - VIEW }
}

test('#3773 停在最底下：新訊息來了照舊跟到最新，不出小鈕', async () => {
  const p = await open(rows(1, 10))
  await p.update(rows(1, 11))
  assert.equal(p.top(), p.bottom())
  p.noButton()
  p.m.unmount()
})

test('#3773 往上翻著：新訊息來了畫面不動，右下角出小鈕；按了到底、鈕消失', async () => {
  const p = await open(rows(1, 10))
  await p.scroll(200)
  await p.update(rows(1, 11))
  assert.equal(p.top(), 200)
  assert.equal(p.firstSeen(), '第 3 則')
  assert.equal(p.button().getAttribute('aria-label'), '捲到最新訊息')
  await p.update(rows(1, 12))
  assert.equal(p.top(), 200, '再來一則也不拉')
  p.button().dispatchEvent(new globalThis.Event('click'))
  await p.settle()
  assert.equal(p.top(), p.bottom())
  p.noButton()
  p.m.unmount()
})

test('#3773 剛捲完、離底部只有一小段：新訊息來了也不動', async () => {
  const p = await open(rows(1, 10))
  await p.scroll(p.bottom() - 6)
  await p.update(rows(1, 11))
  assert.equal(p.top(), 694)
  assert.ok(p.button())
  p.m.unmount()
})

test('#3773 畫面只留最近幾列、最上面那列被擠掉：停在原本看的那一則', async () => {
  const p = await open(rows(1, 10))
  await p.scroll(350)
  await p.update(rows(2, 11))
  assert.equal(p.firstSeen(), '第 4 則')
  assert.equal(p.top(), 250, '上面少了一列，捲動位置跟著往上 100')
  p.m.unmount()
})

test('#3773 自己捲到最底下，小鈕消失，之後又跟著最新走', async () => {
  const p = await open(rows(1, 10))
  await p.scroll(200)
  await p.update(rows(1, 11))
  await p.scroll(p.bottom())
  p.noButton()
  await p.update(rows(1, 12))
  assert.equal(p.top(), p.bottom())
  p.m.unmount()
})

test('#3773 只有已讀或狀態更新：不出小鈕、畫面不動', async () => {
  const p = await open(rows(1, 10))
  await p.scroll(200)
  await p.update(rows(1, 10).map(x => ({ ...x, rd: { n: 1, total: 1 } })))
  assert.equal(p.top(), 200)
  p.noButton()
  p.m.unmount()
})

test('#3773 自己送出訊息：往上翻著也到最底下，就算自己的時間比對方舊', async () => {
  const p = await open(rows(1, 10))
  await p.scroll(200)
  await p.update([...rows(1, 10), mine(1)])
  assert.equal(p.top(), p.bottom())
  p.noButton()
  p.m.unmount()
})

test('#3773 往上載入更舊的信（接在前面）：不算新訊息', async () => {
  const p = await open([mine(1), ...rows(5, 14)])
  await p.scroll(300)
  await p.update([mine(0), ...rows(1, 4), mine(1), ...rows(5, 14)])
  p.noButton()
  assert.notEqual(p.top(), p.bottom())
  p.m.unmount()
})

test('#3773 換一位夥伴：到最底下，前一位的小鈕不帶過去', async () => {
  const p = await open(rows(1, 10))
  await p.scroll(200)
  await p.update(rows(1, 11))
  assert.ok(p.button())
  await p.update(rows(21, 30), { friend: { ...friend, id: 'M1/p2', nick: '乙' } })
  assert.equal(p.top(), p.bottom())
  p.noButton()
  p.m.unmount()
})

function askSlot() {
  const ask = probe.Vue.reactive({ on: false, top: 100 })
  const rect = () => ({ top: ask.top, bottom: ask.top + 200 })
  const box = () => probe.Vue.h('section', { class: 'asn-askbox', ref: el => { if (el) el.getBoundingClientRect = rect } })
  return { ask, slots: { 'msgs-tail': () => (ask.on ? box() : null) } }
}

test('#3773 選項框、權限框在畫面上：不出小鈕蓋住選項；框捲出畫面才出', async () => {
  const { ask, slots } = askSlot()
  const p = await open(rows(1, 10), { slots })
  ask.on = true
  await p.scroll(200)
  await p.update(rows(1, 11))
  assert.ok(p.m.find('.asn-askbox'))
  p.noButton()
  ask.top = VIEW + 50
  await p.scroll(190)
  assert.ok(p.button())
  p.m.unmount()
})

test('#3773 小鈕已經出來、框才冒出來：小鈕收掉；框收掉小鈕回來', async () => {
  const { ask, slots } = askSlot()
  const p = await open(rows(1, 10), { slots })
  await p.scroll(200)
  await p.update(rows(1, 11))
  assert.ok(p.button())
  ask.on = true
  await p.settle()
  p.noButton()
  ask.on = false
  await p.settle()
  assert.ok(p.button())
  p.m.unmount()
})

async function openTall(log) {
  const TALL = 500, ask = probe.Vue.reactive({ on: false })
  let pane = null, p = null
  const rect = () => { const at = p.m.findAll('.msgs .msg[data-i]').length * ROW - p.top(); return { top: at, bottom: at + TALL } }
  const box = () => probe.Vue.h('section', { class: 'asn-askbox', ref: el => { if (el) el.getBoundingClientRect = rect } })
  p = await open(log, { slots: { 'msgs-tail': () => (ask.on ? box() : null) }, tail: () => (ask.on ? TALL : 0), ref: el => { pane = el } })
  const show = async () => { ask.on = true; await p.settle(); pane.scrollDown(); await p.settle() }
  return { ...p, show }
}

test('#3773 框高過可視區：停在最底時框出現，停在框頂不捲到底；再來新訊息框不動', async () => {
  const p = await openTall(rows(1, 10))
  await p.show()
  assert.equal(p.top(), 1000, '框頂（警告）在可視區最上面')
  await p.update(rows(1, 11))
  assert.equal(p.top(), 1100, '框被新訊息往下推，畫面跟著框走')
  p.noButton()
  p.m.unmount()
})

test('#3773 停在最底、框在畫面上：新訊息進來，框的位置不動', async () => {
  const p = await openTall(rows(1, 10))
  await p.show()
  await p.scroll(p.bottom())
  assert.equal(p.top(), 1200)
  await p.update(rows(1, 11))
  assert.equal(p.top(), 1300, '框多了一則訊息的高度，捲動跟著走，看著的按鈕不動')
  p.noButton()
  p.m.unmount()
})

test('#3773 往上翻著時框出現：不把人拉下去', async () => {
  const p = await openTall(rows(1, 10))
  await p.scroll(200)
  await p.show()
  assert.equal(p.top(), 200)
  p.m.unmount()
})

test('#3773 切回這個分頁：到最底下', async () => {
  const p = await open(rows(1, 10))
  await p.scroll(200)
  await p.update(rows(1, 11))
  p.props.active = false
  await p.settle()
  p.props.active = true
  await p.settle()
  assert.equal(p.top(), p.bottom())
  p.noButton()
  p.m.unmount()
})

const frames = async n => { for (let i = 0; i < n; i++) await new Promise(r => globalThis.requestAnimationFrame(r)) }

test('#7805 打開不長的對話：頂端多一行「沒有更早的了」時，還是停在最新一則', async () => {
  let done, p
  const loadOlder = () => (p?.props.log.length ? new Promise(res => { done = () => res({ more: false, added: 0 }) }) : Promise.resolve({ more: true, added: 0 }))
  p = await open([], { loadOlder, tail: () => (p?.m.find('.older-note') ? 27 : 0) })
  await p.settle()
  await p.update(rows(1, 4))
  assert.ok(done, '訊息只比畫面多一點，最下面也在頂端附近，會先問有沒有更早的')
  await waitFor(() => p.m.find('.older-note') && p.top() === p.bottom(), { what: '頂端那一行出來、停在最下面' })
  await frames(8)
  done()
  await waitFor(() => /沒有更早/.test(p.m.find('.older-note').textContent), { what: '問完了' })
  await frames(8)
  assert.equal(p.top(), p.bottom())
  p.m.unmount()
})

test('#7805 往上捲到頂端再補回更早的：照舊停在原本看的那一則', async () => {
  let done
  const loadOlder = () => new Promise(res => { done = () => res({ more: false, added: 5 }) })
  const p = await open(rows(6, 15), { loadOlder })
  await p.scroll(100)
  const seen = p.firstSeen()
  p.props.log = rows(1, 15)
  done()
  await p.settle()
  await p.settle()
  assert.equal(p.firstSeen(), seen)
  p.m.unmount()
})
