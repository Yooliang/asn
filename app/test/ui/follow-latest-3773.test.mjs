import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()

const ROW = 100, VIEW = 300
const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
const them = n => ({ k: 'them', id: `t${n}`, text: `第 ${n} 則`, t: 1000 + n })
const mine = n => ({ k: 'me', id: `m${n}`, text: `我的 ${n}`, t: 1 })
const rows = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => them(from + i))

async function open(log, { friend: f = friend } = {}) {
  let props
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend: f, log, noBar: true })))
  const box = m.find('.msgs')
  let top = 0
  const height = () => props.log.length * ROW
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
  await settle()
  await scroll(height())
  return { m, props, scroll, update, firstSeen, button, settle, top: () => top, bottom: () => height() - VIEW }
}

test('#3773 停在最底下：新訊息來了照舊跟到最新，不出小鈕', async () => {
  const p = await open(rows(1, 10))
  await p.update(rows(1, 11))
  assert.equal(p.top(), p.bottom())
  assert.equal(p.button(), null)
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
  assert.equal(p.button(), null)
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
  assert.equal(p.button(), null)
  await p.update(rows(1, 12))
  assert.equal(p.top(), p.bottom())
  p.m.unmount()
})

test('#3773 只有已讀或狀態更新：不出小鈕、畫面不動', async () => {
  const p = await open(rows(1, 10))
  await p.scroll(200)
  await p.update(rows(1, 10).map(x => ({ ...x, rd: { n: 1, total: 1 } })))
  assert.equal(p.top(), 200)
  assert.equal(p.button(), null)
  p.m.unmount()
})

test('#3773 自己送出訊息：往上翻著也到最底下，就算自己的時間比對方舊', async () => {
  const p = await open(rows(1, 10))
  await p.scroll(200)
  await p.update([...rows(1, 10), mine(1)])
  assert.equal(p.top(), p.bottom())
  assert.equal(p.button(), null)
  p.m.unmount()
})

test('#3773 往上載入更舊的信（接在前面）：不算新訊息', async () => {
  const p = await open([mine(1), ...rows(5, 14)])
  await p.scroll(300)
  await p.update([mine(0), ...rows(1, 4), mine(1), ...rows(5, 14)])
  assert.equal(p.button(), null)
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
  assert.equal(p.button(), null)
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
  assert.equal(p.button(), null)
  p.m.unmount()
})
