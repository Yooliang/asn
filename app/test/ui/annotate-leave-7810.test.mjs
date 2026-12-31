import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import '../helpers/saved-loc-pane.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { LEAVE_MARKS_TEXT } = await import('../../ui/lib/photo/annotator.mjs')

const FRIEND = { id: 'M1/p1', node: 'M1', agent: 'a1', nick: '小助手', engine: 'claude', status: 'idle', partnerId: 'p_11111111111111111111' }

function stubDraw(t, win) {
  const canvas = win.HTMLCanvasElement.prototype
  const names = ['getContext', 'toBlob', 'toDataURL', 'getBoundingClientRect', 'setPointerCapture']
  const saved = names.map(k => [k, Object.getOwnPropertyDescriptor(canvas, k)])
  const outer = { bmp: globalThis.createImageBitmap, ro: globalThis.ResizeObserver, make: URL.createObjectURL, drop: URL.revokeObjectURL }
  const g = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => ({ data: [] })), set: () => true })
  canvas.getContext = () => g
  canvas.toBlob = cb => { setTimeout(() => cb(new Blob(['x'], { type: 'image/webp' })), 0) }
  canvas.toDataURL = () => 'data:image/webp;base64,AAAA'
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300 })
  canvas.setPointerCapture = () => {}
  globalThis.createImageBitmap = async () => ({ width: 400, height: 300, close() {} })
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  URL.createObjectURL = () => 'blob:x'
  URL.revokeObjectURL = () => {}
  t.after(() => {
    for (const [k, d] of saved) { if (d) Object.defineProperty(canvas, k, d); else delete canvas[k] }
    globalThis.createImageBitmap = outer.bmp; globalThis.ResizeObserver = outer.ro; URL.createObjectURL = outer.make; URL.revokeObjectURL = outer.drop
  })
}

async function open(t, draft = '原本打的字') {
  const m = mountComponent(ChatPane, V => V.reactive({ friend: FRIEND, log: [], noBar: true, phone: false, active: true }))
  t.after(() => { for (const [, , done] of m.emitted('attach')) done({ ok: true }); m.unmount() })
  stubDraw(t, m.window)
  const vm = m.container._vnode.component.subTree.component.proxy
  const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
  const el = sel => m.document.querySelector(sel)
  vm.draft = draft
  const paste = async () => { vm.annot = { blob: new Blob(['x'], { type: 'image/png' }), name: 'paste.png', busy: false, msg: '' }; await settle() }
  await paste()
  const point = (type, x, y) => m.trigger(el('.an-top'), type, { button: 0, clientX: x, clientY: y, pointerId: 1 })
  const draw = async () => { await point('pointerdown', 20, 20); await point('pointermove', 90, 90); await point('pointerup', 90, 90); await settle() }
  const button = async text => { await m.trigger([...m.document.querySelectorAll('.annot button')].find(b => b.textContent.trim() === text), 'click'); await settle() }
  const esc = async () => { await m.trigger(m.window, 'keydown', { key: 'Escape' }); await settle() }
  const viewers = () => m.emitted('viewer').map(a => a[0])
  return { m, vm, el, settle, draw, button, esc, paste, viewers, isOpen: () => !!el('.annot'), note: () => el('.an-msg')?.textContent ?? '' }
}

test('#7810 說明文字刪掉再送：只送圖，原本打的字留在輸入框', async t => {
  const w = await open(t)
  assert.equal(w.el('.an-cap').value, '原本打的字')
  await w.m.trigger(w.el('.an-cap'), 'input', { value: '' })
  await w.button('傳送')
  await waitFor(() => w.m.emitted('attach').length === 1, { what: '圖送出去' })
  assert.equal(w.m.emitted('attach')[0][1], '')
  assert.equal(w.vm.draft, '原本打的字')
  assert.equal(w.isOpen(), false)
})

test('#7810 說明文字沒動就送：跟著圖送出，輸入框清掉', async t => {
  const w = await open(t)
  await w.button('傳送')
  await waitFor(() => w.m.emitted('attach').length === 1, { what: '圖送出去' })
  assert.equal(w.m.emitted('attach')[0][1], '原本打的字')
  assert.equal(w.vm.draft, '')
})

test('#7810 畫過東西：第一次 Esc 或「取消」只問，再按才離開；中間又畫就重新問', async t => {
  const w = await open(t)
  await w.draw()
  await w.esc()
  assert.equal(w.isOpen(), true)
  assert.equal(w.note(), LEAVE_MARKS_TEXT)
  await w.draw()
  assert.equal(w.note(), '')
  await w.button('取消')
  assert.equal(w.isOpen(), true)
  assert.equal(w.note(), LEAVE_MARKS_TEXT)
  await w.button('取消')
  assert.equal(w.isOpen(), false)
  assert.equal(w.vm.draft, '原本打的字')
})

test('#7810 問過之後改按「傳送」沒送成：寫的是沒送成的原因，不是剛才那句', async t => {
  const w = await open(t)
  await w.draw()
  await w.esc()
  w.vm.photoBusy = true
  await w.button('傳送')
  assert.match(w.note(), /還在傳前面選的照片/)
  w.vm.photoBusy = false
})

test('#7810 圖上的字打到一半按「取消」也先問', async t => {
  const w = await open(t)
  await w.m.trigger(w.el('.annot [aria-label="文字"]'), 'click')
  await w.m.trigger(w.el('.an-top'), 'pointerdown', { button: 0, clientX: 50, clientY: 50, pointerId: 1 })
  await w.settle()
  await w.m.trigger(w.el('.an-text'), 'input', { value: '這裡' })
  await w.button('取消')
  assert.equal(w.isOpen(), true)
  assert.equal(w.note(), LEAVE_MARKS_TEXT)
})

test('#7810 沒畫過東西：按一次就離開', async t => {
  const w = await open(t)
  await w.esc()
  assert.equal(w.isOpen(), false)
})

test('#7810 手機返回：標註畫面跟看大圖一樣佔一層，返回先收它；畫過東西先問，並把那一層留住', async t => {
  const w = await open(t)
  assert.deepEqual(w.viewers(), [true])
  w.vm.closeViewer()
  await w.settle()
  assert.equal(w.isOpen(), false)
  assert.deepEqual(w.viewers(), [true, false])
  await w.paste()
  await w.draw()
  w.vm.closeViewer()
  await w.settle()
  assert.equal(w.isOpen(), true)
  assert.equal(w.note(), LEAVE_MARKS_TEXT)
  assert.deepEqual(w.viewers(), [true, false, true, true])
  w.vm.closeViewer()
  await w.settle()
  assert.equal(w.isOpen(), false)
  assert.deepEqual(w.viewers(), [true, false, true, true, false])
})
