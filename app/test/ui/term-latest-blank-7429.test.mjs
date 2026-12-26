import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { rigHub } from '../helpers/rig-hub.mjs'
import { lastTextRow, latestTarget } from '../../ui/lib/term/term-follow.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { TermView } = await import('../../ui/lib/term/term-view.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const ROW = 10, ROWS = 40, VIEW = 200, MAX = ROW * ROWS - VIEW
const hadTerminal = Object.getOwnPropertyDescriptor(globalThis, 'Terminal')
globalThis.Terminal = class {
  attachCustomWheelEventHandler() {} attachCustomKeyEventHandler() {} onSelectionChange() {} hasSelection() { return false } write() {} resize() {} dispose() {} focus() {}
  onData(fn) { globalThis.Terminal.type = fn }
  open(host) {
    const screen = host.ownerDocument.createElement('div')
    screen.className = 'xterm-screen'
    Object.defineProperty(screen, 'clientHeight', { value: ROW * ROWS })
    host.append(screen)
  }
}
test.after(() => { if (hadTerminal) Object.defineProperty(globalThis, 'Terminal', hadTerminal); else delete globalThis.Terminal })
const settle = async m => { for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

const open = async (text, cursor_y) => {
  const rh = rigHub()
  const m = mountComponent(TermView, { api: { open: async () => 7, close: async () => {}, input: async () => {} }, eventHub: rh.hub, id: 't1', name: 'demo' })
  const host = m.find('.term-view-screen')
  Object.defineProperties(host, { clientHeight: { value: VIEW }, scrollHeight: { value: ROW * ROWS } })
  await settle(m)
  let seq = 0
  const frame = async () => { rh.fire('term-view-frame', { view_id: 7, seq: ++seq, text, meta: { cols: 120, rows: ROWS, cursor_x: 0, cursor_y } }); await settle(m) }
  await frame()
  const scroll = async top => { host.scrollTop = top; await m.trigger(host, 'scroll'); await settle(m) }
  const type = async () => { globalThis.Terminal.type('q'); await settle(m); await frame() }
  return { m, host, scroll, type }
}
const lines = n => Array.from({ length: n }, (_, i) => `第 ${i} 行`).join('\n') + '\n'.repeat(ROWS - n)

test('#7429 字只有上面幾行：捲一下再打字、按「回到最新」、自己捲到最底再打字，都回到看得到字的地方', async () => {
  const { m, host, scroll, type } = await open(lines(6), 4)
  try {
    assert.equal(host.scrollTop, 0)
    await scroll(60)
    await type()
    assert.equal(host.scrollTop, 0, '打字後')
    await scroll(60)
    await m.trigger(m.find('.term-view-latest'), 'click')
    await settle(m)
    assert.equal(host.scrollTop, 0, '按「回到最新」後')
    await scroll(MAX)
    await type()
    assert.equal(host.scrollTop, 0, '自己捲到最底再打字')
  } finally { m.unmount() }
})

test('#7429 後台多帶的捲動記錄不算進去：字在畫面最後一列時停在那一列，不多捲', async () => {
  const text = '捲動記錄一\r\n捲動記錄二\r\n' + Array.from({ length: ROWS }, (_, i) => (i < 25 ? `第 ${i} 行` : '')).join('\r\n') + '\r\n\n'
  const { m, host, scroll, type } = await open(text, 0)
  try {
    await scroll(MAX)
    await type()
    assert.equal(host.scrollTop, 25 * ROW - VIEW)
  } finally { m.unmount() }
})

test('#7429 字寫滿時照舊停在最底，游標在上面也一樣；已經在最底打字不跳', async () => {
  const { m, host, scroll, type } = await open(lines(ROWS), 10)
  try {
    await scroll(60)
    await type()
    assert.equal(host.scrollTop, MAX)
    await type()
    assert.equal(host.scrollTop, MAX)
  } finally { m.unmount() }
})

test('#7429 最後一行有字的列：顏色碼與空白不算字；游標在字的下面就看游標', () => {
  assert.equal(lastTextRow('一\n\x1b[31m二\x1b[0m\n\x1b[44m   \x1b[0m\x1b(B\n\n'), 1)
  assert.equal(lastTextRow(''), -1)
  const box = { rowHeight: ROW, clientHeight: VIEW, scrollHeight: ROW * ROWS }
  assert.equal(latestTarget({ ...box, cursorRow: 24, textRow: 3 }), 60)
  assert.equal(latestTarget({ ...box, cursorRow: 3, textRow: 29 }), 100)
})
