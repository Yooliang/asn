import test from 'node:test'
import assert from 'node:assert/strict'
import { waitFor } from '../helpers/wait-for.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()

globalThis.ResizeObserver ??= class { observe() {} disconnect() {} }

const SHOT = '[aria-label="截圖"]', PICK = 'input[type="file"][multiple]'
const png = name => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' })
const settle = () => new Promise(r => setTimeout(r, 0))

async function pane(t) {
  const keep = mountComponent({ render() { return globalThis.Vue.h('i') } })
  const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
  const taken = []
  const shotApi = { supported: async () => true, capture: () => new Promise((ok, no) => { taken.push({ ok, no }) }) }
  const m = mountComponent(ChatPane, { friend, me: { nick: '我', status: 'online' }, log: [], noBar: true, shotApi })
  const pen = new Proxy({}, { get: (o, k) => o[k] ?? (() => {}), set: (o, k, v) => { o[k] = v; return true } })
  m.window.HTMLCanvasElement.prototype.getContext = () => pen
  t.after(() => { m.unmount(); keep.unmount() })
  await settle()
  const doc = m.window.document
  const press = async () => { doc.querySelector(SHOT).dispatchEvent(new m.window.Event('click', { bubbles: true })); await settle() }
  const pick = async file => {
    const el = doc.querySelector(PICK)
    Object.defineProperty(el, 'files', { configurable: true, value: [file] })
    el.dispatchEvent(new m.window.Event('change', { bubbles: true })); await settle()
  }
  const annotator = () => doc.querySelector('.annot')
  return { m, doc, taken, press, pick, annotator, finish: async (i, blob) => { taken[i].ok(blob); await settle(); await settle() } }
}

test('#8075 截好圖就開標註，開的是剛截的那張', async t => {
  const p = await pane(t)
  const made = []
  const real = globalThis.createImageBitmap
  globalThis.createImageBitmap = async b => { made.push(b); return { width: 40, height: 30, close() {} } }
  t.after(() => { globalThis.createImageBitmap = real })
  const shot = png('shot.png')
  await p.press()
  assertNoEl(p.doc, '.annot')
  await p.finish(0, shot)
  assert.ok(p.annotator(), '標註畫面要開')
  assert.ok(made.includes(shot), '標註的圖要是剛截的那張')
})

test('#8075 截圖還沒好：再按一次不會再截，也不能同時傳照片', async t => {
  const p = await pane(t)
  await p.press()
  assert.equal(p.doc.querySelector(SHOT).disabled, true)
  await p.press()
  assert.equal(p.taken.length, 1)
  await p.pick(png('a.png'))
  assert.equal(p.m.emitted('attach').length, 0)
})

test('#8075 照片還在傳：按截圖不會動', async t => {
  const p = await pane(t)
  await p.pick(new File(['abc'], 'a.txt', { type: 'text/plain' }))
  await waitFor(() => p.m.emitted('attach').length > 0, { what: '檔案開始傳' })
  await p.press()
  assert.equal(p.taken.length, 0)
  assertNoEl(p.doc, '.annot')
  p.m.emitted('attach')[0][2]({ ok: true })
})

test('#8075 取消截圖、截圖失敗：不開標註，截圖鈕都能再按', async t => {
  const p = await pane(t)
  await p.press()
  await p.finish(0, null)
  assertNoEl(p.doc, '.annot')
  await p.press()
  p.taken[1].no(new Error('截圖沒有成功'))
  await settle(); await settle()
  assertNoEl(p.doc, '.annot')
  await p.press()
  assert.equal(p.taken.length, 3)
  await p.finish(2, png('shot.png'))
  assert.ok(p.annotator())
})
