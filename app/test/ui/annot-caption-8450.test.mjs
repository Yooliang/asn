import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { guardImeKeys } from '../../ui/lib/core/ime-keys.mjs'
import { styleCss } from '../helpers/ui-css.mjs'
import '../helpers/saved-loc-pane.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
guardImeKeys(warm.window)
warm.unmount()

const friend = (n = 1) => ({ id: `M1/p${n}`, node: 'M1', agent: `a${n}`, nick: n === 1 ? '小明' : '阿華', engine: 'claude', status: 'idle', partnerId: 'p_' + String(n).repeat(20) })
const DRAFT = '這三個地方要改：\n1. 標題太大\n2. 按鈕太小'
const LINE = 20, PAD = 8, BORDER = 2

function stub(t, win) {
  const canvas = win.HTMLCanvasElement.prototype
  const saved = ['getContext', 'toBlob', 'toDataURL'].map(k => [k, Object.getOwnPropertyDescriptor(canvas, k)])
  const g = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => ({ data: [] })), set: () => true })
  canvas.getContext = () => g
  canvas.toBlob = cb => { setTimeout(() => cb(new Blob(['x'], { type: 'image/webp' })), 0) }
  canvas.toDataURL = () => 'data:image/webp;base64,AAAA'
  t.after(() => { for (const [k, d] of saved) { if (d) Object.defineProperty(canvas, k, d); else delete canvas[k] } })
}

async function open(t, { draft = '', props = {}, supports = true, css = '' } = {}) {
  let live
  const globals = {
    CSS: { supports: () => supports }, createImageBitmap: async () => ({ width: 40, height: 30, close() {} }),
    ResizeObserver: class { observe() {} disconnect() {} },
  }
  const m = mountComponent(ChatPane, V => (live = V.reactive({ friend: friend(), log: [], noBar: true, phone: false, active: true, ...props })), { globals })
  const style = m.document.createElement('style')
  style.textContent = css
  m.document.head.append(style)
  t.after(() => { style.remove(); for (const [, , done] of m.emitted('attach')) done({ ok: true }); m.unmount() })
  stub(t, m.window)
  const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
  const box = () => m.find('.composer textarea')
  const cap = () => m.document.querySelector('.an-cap')
  const isOpen = () => !!m.document.querySelector('.annot')
  const type = async value => { await m.trigger(box(), 'input', { value }); await settle() }
  const paste = async () => {
    const file = new File(['x'], 'image.png', { type: 'image/png' })
    const ev = new m.window.Event('paste', { bubbles: true, cancelable: true })
    ev.clipboardData = { items: [{ kind: 'file', type: file.type, getAsFile: () => file }], getData: () => '' }
    box().dispatchEvent(ev)
    await settle()
  }
  const write = async (value, { from = cap().value.length, to = cap().value.length } = {}) => {
    cap().setSelectionRange(from, to)
    await m.trigger(cap(), 'beforeinput')
    await m.trigger(cap(), 'input', { value })
    await settle()
  }
  const overwrite = value => write(value, { from: 0 })
  const press = async (init = {}, marks = {}) => {
    const ev = new m.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })
    for (const [k, value] of Object.entries(marks)) Object.defineProperty(ev, k, { value })
    cap().dispatchEvent(ev)
    await settle()
    return ev.defaultPrevented
  }
  const button = async text => { await m.trigger([...m.document.querySelectorAll('.annot button')].find(b => b.textContent.trim() === text), 'click'); await settle() }
  const vm = m.container._vnode.component.subTree.component.proxy
  const leave = {
    esc: () => press({ key: 'Escape' }), button: () => button('取消'), back: async () => { vm.closeViewer(); await settle() },
  }
  const sent = async () => { await waitFor(() => m.emitted('attach').length === 1, { what: '圖送出去' }); await settle(); return m.emitted('attach')[0][1] }
  if (draft) await type(draft)
  await paste()
  assert.ok(isOpen(), '標註視窗要開')
  return { m, live, box, cap, isOpen, type, write, overwrite, press, button, leave, sent, settle }
}

test('#8450 輸入框打了好幾行再貼截圖：說明欄照樣分行，補幾個字再送，換行還在', async t => {
  const w = await open(t, { draft: DRAFT })
  assert.equal(w.cap().tagName, 'TEXTAREA')
  assert.equal(w.cap().value, DRAFT)
  await w.write(DRAFT + '，謝謝')
  await w.button('傳送')
  assert.equal(await w.sent(), DRAFT + '，謝謝')
  assert.equal(w.box().value, '')
})

test('#8450 說明欄按 Enter 送出；Shift+Enter 留給換行；選字中的 Enter 不送出', async t => {
  const w = await open(t)
  await w.write('右上角')
  assert.equal(await w.press({ shiftKey: true }), false)
  assert.equal(await w.press({}, { isComposing: true, keyCode: 229 }), false)
  assert.equal(await w.press({}, { isComposing: false, keyCode: 229 }), false)
  assert.equal(w.isOpen(), true)
  assert.equal(w.m.emitted('attach').length, 0)
  assert.equal(await w.press(), true)
  assert.equal(await w.sent(), '右上角')
})

test('#8450 手機的主輸入框按 Enter 是換行，說明欄也一樣，按「傳送」才送', async t => {
  const w = await open(t, { props: { enterSends: false } })
  await w.write('右上角')
  assert.equal(await w.press(), false)
  assert.equal(w.isOpen(), true)
  assert.equal(w.m.emitted('attach').length, 0)
  await w.button('傳送')
  assert.equal(await w.sent(), '右上角')
})

test('#8450 說明欄打幾行長幾行，有上限；瀏覽器自己會長高就不碰', async t => {
  const rule = styleCss().split('\n').find(l => l.startsWith('.an-cap{flex')) ?? ''
  for (const part of [/field-sizing:content/, /max-height:120px/, /box-sizing:border-box/, /resize:none/]) assert.match(rule, part)
  const css = `.an-cap{padding:${PAD / 2}px;border:${BORDER / 2}px solid #000;max-height:120px}`
  const proto = warm.window.HTMLTextAreaElement.prototype, was = Object.getOwnPropertyDescriptor(proto, 'scrollHeight')
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get() { return this.value.split('\n').length * LINE + PAD } })
  t.after(() => { if (was) Object.defineProperty(proto, 'scrollHeight', was); else delete proto.scrollHeight })
  const high = n => `${n * LINE + PAD + BORDER}px`
  await t.test('不支援 field-sizing', async s => {
    const w = await open(s, { draft: DRAFT, supports: false, css })
    assert.equal(w.cap().style.height, high(3), '一打開就照帶進來的行數')
    await w.write(DRAFT + '\n3. 顏色不對')
    assert.equal(w.cap().style.height, high(4))
  })
  await t.test('支援 field-sizing', async s => {
    const w = await open(s, { draft: DRAFT, css })
    assert.equal(w.cap().style.height, '')
  })
})

test('#8450 打好說明才按 Esc、「取消」或手機返回：字放回輸入框，圖不送', async t => {
  for (const way of ['esc', 'button', 'back']) await t.test(way, async s => {
    const w = await open(s)
    await w.write('右上角這顆按鈕壞了\n麻煩看一下')
    await w.leave[way]()
    assert.equal(w.isOpen(), false)
    assert.equal(w.box().value, '右上角這顆按鈕壞了\n麻煩看一下')
    assert.equal(w.m.emitted('attach').length, 0)
  })
})

test('#8450 帶進來的草稿改過才取消：輸入框換成改過的那一份，不會變兩份', async t => {
  const w = await open(t, { draft: DRAFT })
  await w.write(DRAFT.replace('太大', '太小'))
  await w.leave.esc()
  assert.equal(w.box().value, DRAFT.replace('太大', '太小'))
})

test('#8450 說明沒動、或整段清掉才取消：輸入框一個字都不變', async t => {
  for (const [name, act] of [['沒動', async () => {}], ['清掉', w => w.overwrite('')]]) await t.test(name, async s => {
    const w = await open(s, { draft: DRAFT + '\n' })
    await act(w)
    await w.leave.esc()
    assert.equal(w.box().value, DRAFT + '\n')
  })
})

test('#8450 清掉草稿另外打說明才取消：草稿留著，新打的接在下一行', async t => {
  const steps = {
    全選直接打: async w => { await w.overwrite('按鈕壞了') },
    先清空再打: async w => { await w.write('', { from: 3 }); await w.write('按鈕壞了') },
  }
  for (const [name, act] of Object.entries(steps)) await t.test(name, async s => {
    const w = await open(s, { draft: DRAFT })
    await act(w)
    await w.leave.esc()
    assert.equal(w.box().value, DRAFT + '\n按鈕壞了')
  })
})

test('#8450 清掉又復原、再補字才取消：草稿不會變兩份', async t => {
  const w = await open(t, { draft: DRAFT })
  await w.overwrite('')
  await w.write(DRAFT)
  await w.write(DRAFT + '，謝謝')
  await w.leave.esc()
  assert.equal(w.box().value, DRAFT + '，謝謝')
})

test('#8450 標註時輸入框多了別的字：取消時兩邊都留著', async t => {
  const w = await open(t)
  await w.type('剛才沒送出去的說明')
  await w.write('這張另外說')
  await w.leave.esc()
  assert.equal(w.box().value, '剛才沒送出去的說明\n這張另外說')
})

test('#8450 標註時換到別的對話才取消：說明回到原本那個對話，不會跑到別人那裡', async t => {
  const w = await open(t)
  await w.write('給小明看的')
  w.live.friend = friend(2)
  await w.settle()
  await w.leave.esc()
  assert.equal(w.box().value, '')
  w.live.friend = friend(1)
  await w.settle()
  assert.equal(w.box().value, '給小明看的')
})
