import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { rigHub } from '../helpers/rig-hub.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { TermView } = await import('../../ui/lib/term/term-view.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
globalThis.Terminal = class { attachCustomWheelEventHandler() {} open() {} onData() {} write() {} dispose() {} resize() {} focus() {} clear() {} reset() {} loadAddon() {} get buffer() { return { active: { length: 0, baseY: 0, cursorY: 0, getLine: () => null } } } }
const realSetInterval = globalThis.setInterval
globalThis.setInterval = (...a) => { const t = realSetInterval(...a); t.unref?.(); return t }
test.after(() => { delete globalThis.Terminal; globalThis.setInterval = realSetInterval })

test('#5078 往上捲出現「回到最新」時貼上多行：確認框出現就不畫「回到最新」，它不能蓋住「送出」', async () => {
  let cp = null
  const Shell = { render() { return globalThis.Vue.h(TermView, { api: { notices: async () => [], termViewOpen: async () => 1, termViewClose: async () => {} }, eventHub: rigHub().hub, name: 'demo', ref: el => { cp = el } }) } }
  const m = mountComponent(Shell)
  try {
    await settle(m)
    cp.behind = true
    await settle(m)
    assert.ok(m.find('.term-view-latest'), '往上捲時有「回到最新」')
    cp.pendingPaste = 'echo a\necho b'
    cp.pasteNote = '要送出 2 行'
    await settle(m)
    assert.ok(m.find('.asn-confirm'), '貼上多行要先確認')
    assert.equal(m.container.querySelector('.term-view-latest'), null, '確認框出現時不畫「回到最新」')
    cp.pendingPaste = ''
    await settle(m)
    assert.ok(m.find('.term-view-latest'), '確認完又回來')
  } finally { m.unmount() }
})
