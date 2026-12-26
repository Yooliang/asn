import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { rigHub } from '../helpers/rig-hub.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { FRAME_EVENT, END_EVENT, RemoteView } = await import('../../ui/lib/term/term-remote.mjs')
const { RemoteInput } = await import('../../ui/lib/term/term-remote-input.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const ROW = 10, FULL = 200
let term = null, VIEW = FULL
const hadTerminal = Object.getOwnPropertyDescriptor(globalThis, 'Terminal')
globalThis.Terminal = class {
  constructor({ cols, rows }) { Object.assign(this, { cols, rows, buffer: { active: { cursorY: 0 } } }); term = this }
  attachCustomWheelEventHandler() {} attachCustomKeyEventHandler() {} onSelectionChange() {} hasSelection() { return false } focus() {} dispose() {} refresh() {}
  onData(fn) { this.type = fn }
  resize(cols, rows) { Object.assign(this, { cols, rows }) }
  open(host) {
    const screen = host.ownerDocument.createElement('div')
    screen.className = 'xterm-screen'
    Object.defineProperty(screen, 'clientHeight', { get: () => this.rows * ROW })
    Object.defineProperties(host, { clientHeight: { configurable: true, get: () => VIEW }, scrollHeight: { configurable: true, get: () => this.rows * ROW } })
    screen.getBoundingClientRect = () => ({ top: -host.scrollTop })
    host.append(screen)
  }
  write(data, done) { this.buffer.active.cursorY = Number(/\x1b\[(\d+);\d+H$/.exec(data)?.[1] ?? 1) - 1; done?.() }
}
test.after(() => { if (hadTerminal) Object.defineProperty(globalThis, 'Terminal', hadTerminal); else delete globalThis.Terminal })
const settle = async m => { for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

const run = async (component, fn, props = {}) => {
  const rh = rigHub(), sent = [], count = { start: 0 }
  const api = { start: async () => ({ id: 'r' + ++count.start, expires_s: Math.floor(Date.now() / 1000) + 600 }), stop: async () => {}, pause: async () => {}, send: async (_, d) => { sent.push(d) } }
  const m = mountComponent(component, { api, eventHub: rh.hub, node: 'H', name: 'demo', machine: '家用機', ...props })
  await settle(m)
  const host = m.find('.term-view-screen')
  const frame = async (cursor_y, rows = 40, cols = 120) => { rh.fire(FRAME_EVENT, { id: 'r1', text: Array.from({ length: rows }, (_, i) => `第 ${i} 列`).join('\n'), meta: { cols, rows, cursor_x: 0, cursor_y } }); await settle(m) }
  const scroll = async top => { host.scrollTop = top; await m.trigger(host, 'scroll'); await settle(m) }
  const end = async text => { rh.fire(END_EVENT, { id: 'r1', text }); await settle(m) }
  try { await fn({ m, host, frame, scroll, sent, end, count }) } finally { VIEW = FULL; m.unmount() }
}
const seen = (host, row) => host.scrollTop <= row * ROW && (row + 1) * ROW <= host.scrollTop + VIEW

for (const [name, component] of [['只看', RemoteView], ['打字', RemoteInput]]) {
  test(`#7433 ${name}：游標那一列一直看得到；自己往上捲就不拉回`, () => run(component, async ({ host, frame, scroll }) => {
    await frame(37)
    assert.ok(seen(host, 37), `停在 ${host.scrollTop}`)
    await frame(39)
    assert.ok(seen(host, 39), `停在 ${host.scrollTop}`)
    await scroll(0)
    await frame(39)
    assert.equal(host.scrollTop, 0)
  }))
  test(`#7433 ${name}：跟著那台的欄數、列數`, () => run(component, async ({ host, frame }) => {
    await frame(57, 60, 90)
    assert.deepEqual([term.cols, term.rows], [90, 60])
    assert.ok(seen(host, 57), `停在 ${host.scrollTop}`)
  }))
}

test('#7433 大小剛變時送來的捲動不算自己捲的（像手機鍵盤彈出），游標那一列照樣跟著', () => run(RemoteInput, async ({ host, frame, scroll }) => {
  await frame(37)
  VIEW = 100
  await scroll(0)
  assert.ok(seen(host, 37), `停在 ${host.scrollTop}`)
  await frame(39)
  assert.ok(seen(host, 39), `停在 ${host.scrollTop}`)
}))

test('#7433 打字結束、離開畫面後，不再聽捲動', async () => {
  const off = []
  await run(RemoteInput, async ({ host, frame, end }) => {
    const remove = host.removeEventListener.bind(host)
    host.removeEventListener = (type, ...rest) => { off.push(type); remove(type, ...rest) }
    await frame(3)
    await end('')
    assert.ok(off.includes('scroll'))
  })
})

test('#7433 打字：往上看時再送字，畫面回到游標那一列；之後自己捲開照樣不拉', () => run(RemoteInput, async ({ m, host, frame, scroll, sent }) => {
  await frame(37)
  await scroll(0)
  term.type('a')
  await settle(m)
  assert.ok(seen(host, 37), '終端打字後')
  await scroll(0)
  await frame(37)
  assert.equal(host.scrollTop, 0, '又自己捲開')
  term.type('b')
  await settle(m)
  assert.ok(seen(host, 37))
  assert.deepEqual(sent, ['a', 'b'])
}))

let shown = null
const Held = { components: { RemoteInput }, inheritAttrs: false, template: '<remote-input ref="r" v-bind="$attrs"></remote-input>', mounted() { shown = this.$refs.r } }
const lost = m => m.find('.term-view-lost')?.textContent.trim() ?? ''

test('#7458 打字結束：中間寫為什麼結束、接下來能做什麼；從下面送一句就重新連上', () => run(Held, async ({ m, frame, end, count }) => {
  await frame(3)
  assert.equal(lost(m), '')
  await end('太久沒有打字，這次已經結束')
  assert.match(lost(m), /^太久沒有打字，這次已經結束/)
  assert.match(lost(m), /直接在下面輸入就會重新連上.*「只看畫面」/)
  shown.sendLine('再來一句')
  await settle(m)
  assert.equal(count.start, 2)
  assert.equal(lost(m), '')
}, { barInline: false }))

test('#7458 下面沒有輸入框的那一種（還沒開好的夥伴）：叫人按上面的「打字」；沒收到原因也不空白；按鈕回到只看畫面', () => run(RemoteInput, async ({ m, frame, end }) => {
  await frame(3)
  await end('')
  assert.match(lost(m), /^打字已經結束。/)
  assert.match(lost(m), /請先按「只看畫面」，就能繼續看；要再打字，接著按上面的「打字」。/)
  assert.doesNotMatch(lost(m), /下面/)
  await m.trigger(m.find('.term-view-lost button'), 'click')
  assert.equal(m.emitted('back').length, 1)
}))
