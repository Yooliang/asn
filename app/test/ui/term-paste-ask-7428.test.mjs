import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { rigHub } from '../helpers/rig-hub.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { TermView } = await import('../../ui/lib/term/term-view.mjs')
const { RemoteInput } = await import('../../ui/lib/term/term-remote-input.mjs')
const { PASTE_IMAGE } = await import('../../ui/lib/term/term-paste.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const hadTerminal = Object.getOwnPropertyDescriptor(globalThis, 'Terminal')
globalThis.Terminal = class {
  attachCustomWheelEventHandler() {} attachCustomKeyEventHandler() {} onSelectionChange() {} onData() {} hasSelection() { return false } write() {} resize() {} dispose() {}
  open(host) { this.textarea = host.ownerDocument.createElement('textarea'); host.append(this.textarea) }
  focus() { this.textarea.focus() }
}
test.after(() => { if (hadTerminal) Object.defineProperty(globalThis, 'Terminal', hadTerminal); else delete globalThis.Terminal })
const settle = async m => { for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const THREE = '甲\n乙\n丙'

const local = async () => {
  const rh = rigHub(), sent = []
  const api = { open: async () => 7, close: async () => {}, input: async (_, d) => { sent.push(d) } }
  const m = mountComponent(TermView, { api, eventHub: rh.hub, id: 't1', name: 'demo' })
  await settle(m)
  rh.fire('term-view-frame', { view_id: 7, seq: 1, text: '畫面', meta: { cols: 120, rows: 40 } })
  await settle(m)
  return { m, sent }
}
const remote = async () => {
  const rh = rigHub(), sent = []
  const api = { start: async () => ({ id: 'r1', expires_s: Math.floor(Date.now() / 1000) + 600 }), stop: async () => {}, pause: async () => {}, send: async (_, d) => { sent.push(d) } }
  const m = mountComponent(RemoteInput, { api, eventHub: rh.hub, node: 'H', name: 'demo', machine: '家用機' })
  await settle(m)
  rh.fire('term-view-remote-frame', { id: 'r1', text: '畫面', meta: { cols: 120, rows: 40 } })
  await settle(m)
  return { m, sent }
}

for (const [who, open] of [['自己電腦的夥伴', local], ['別台的夥伴', remote]]) {
  const run = (name, fn) => test(`#7428 ${who}：${name}`, async () => {
    const { m, sent } = await open()
    const term = m.find('.term-view-screen textarea')
    const paste = async (text, items = []) => {
      const e = new m.window.Event('paste', { bubbles: true, cancelable: true })
      e.clipboardData = { getData: () => text, items }
      term.dispatchEvent(e)
      await settle(m)
      return e
    }
    const focused = () => m.document.activeElement
    try { await fn({ m, sent, term, paste, focused }) } finally { m.unmount() }
  })
  run('終端裡貼多行，鍵盤移到「送出」；送出後回到終端', async ({ m, sent, term, paste, focused }) => {
    term.focus()
    await paste(THREE)
    assert.equal(focused().textContent.trim(), '送出')
    assert.ok(m.find('.asn-confirm').contains(focused()))
    await m.trigger(focused(), 'click')
    await settle(m)
    assert.deepEqual(sent, [THREE])
    assert.ok(focused() === term, '鍵盤要回到終端')
  })
  run('按取消也回到終端，什麼都沒送', async ({ m, sent, term, paste, focused }) => {
    term.focus()
    await paste(THREE)
    await m.trigger(m.findAll('.asn-confirm button')[0], 'click')
    await settle(m)
    assert.deepEqual(sent, [])
    assert.ok(focused() === term, '鍵盤要回到終端')
  })
  run('按住 Enter 送出：手還沒放開時連發的 Enter 不進終端；放開再按照常', async ({ m, term, paste, focused }) => {
    const got = []
    term.addEventListener('keydown', e => got.push(e.key + (e.repeat ? '（連發）' : '')))
    const press = async (key, repeat = false) => { const e = new m.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); Object.defineProperty(e, 'repeat', { value: repeat }); term.dispatchEvent(e); await settle(m); return e }
    term.focus()
    await paste(THREE)
    await m.trigger(focused(), 'click')
    await settle(m)
    assert.ok((await press('Enter', true)).defaultPrevented)
    await press('Enter', true)
    assert.deepEqual(got, [])
    await press('Enter')
    await press('Enter', true)
    assert.deepEqual(got, ['Enter', 'Enter（連發）'], '放開再按住是自己要送的')
    got.length = 0
    await paste(THREE)
    await m.trigger(focused(), 'click')
    await settle(m)
    await press('Enter', true)
    await press('a')
    assert.deepEqual(got, ['a'], '第二次貼也擋')
  })
  run('鍵盤不在終端時不搶', async ({ m, paste, focused }) => {
    const box = m.document.createElement('input')
    m.document.body.append(box)
    box.focus()
    await paste(THREE)
    assert.ok(m.find('.asn-confirm'))
    assert.ok(focused() === box, '輸入框的鍵盤不能被搶走')
    await m.trigger(m.findAll('.asn-confirm button')[1], 'click')
    await settle(m)
    box.remove()
  })
  run('貼圖片說明要貼到哪裡，單行字照送、不說', async ({ m, sent, paste }) => {
    const image = [{ kind: 'file', type: 'image/png' }]
    await paste('一行', image)
    assert.deepEqual(sent, ['一行'])
    assert.ok(!m.document.body.textContent.includes(PASTE_IMAGE))
    await paste(THREE, image)
    assert.ok(!m.document.body.textContent.includes(PASTE_IMAGE), '試算表複製的格子帶字也帶圖')
    await m.trigger(m.findAll('.asn-confirm button')[0], 'click')
    const e = await paste('', image)
    assert.ok(e.defaultPrevented)
    assert.ok(m.document.body.textContent.includes(PASTE_IMAGE))
    assert.equal(sent.length, 1)
  })
}
