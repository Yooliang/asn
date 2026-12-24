import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { TEXT_MAX, TEXT_TYPE_MAX, textPad, wrapText } from '../../ui/lib/chat/markup.mjs'

const warm = mountComponent({ render: () => null })
const { Annotator } = await import('../../ui/lib/photo/annotator.mjs')
const Canvas = warm.window.HTMLCanvasElement
warm.unmount()

const W = 28 * 21, H = 400
const sizeOf = font => Number(font.match(/(\d+(?:\.\d+)?)px/)[1])
const wide = (text, px) => [...text].length * px

async function typeAt(x, text, { send = false } = {}) {
  let drawn = [], font = ''
  const ctx = new Proxy({}, {
    get: (_, k) => k === 'font' ? font : k === 'measureText' ? t => ({ width: wide(t, sizeOf(font)) }) : k === 'fillText' ? (t, tx, ty) => drawn.push({ t, x: tx, y: ty, px: sizeOf(font) }) : k === 'clearRect' ? () => { drawn = [] } : () => {},
    set: (_, k, v) => { if (k === 'font') font = v; return true },
  })
  const saved = { getContext: Canvas.prototype.getContext, toBlob: Canvas.prototype.toBlob }
  Object.assign(Canvas.prototype, { getContext: () => ctx, toBlob(cb) { cb({ size: 1 }) } })
  let ready
  const m = mountComponent(Annotator, { blob: {} }, { globals: { ResizeObserver: class { observe() {} disconnect() {} }, createImageBitmap: () => new Promise(r => { ready = () => r({ width: W, height: H }) }) } })
  const settle = async () => { for (let i = 0; i < 4; i++) { await m.nextTick(); await new Promise(r => setTimeout(r)) } }
  try {
    const box = m.find('.an-box'), top = m.find('.an-top')
    Object.defineProperties(box, { clientWidth: { value: W + 8 }, clientHeight: { value: H + 8 } })
    top.getBoundingClientRect = () => ({ left: 0, top: 0, width: W, height: H })
    ready()
    await settle()
    await m.trigger(m.find('.an-btn[aria-label="文字"]'), 'click')
    await m.trigger(top, 'pointerdown', { button: 0, clientX: x, clientY: 100 })
    await settle()
    const ta = m.find('.an-text')
    await m.trigger(ta, 'input', { value: text })
    const left = parseFloat(ta.style.left), rows = Number(ta.getAttribute('rows')), pad = parseFloat(ta.style.paddingRight), max = Number(ta.getAttribute('maxlength'))
    if (send) await m.trigger(m.findByText('傳送'), 'click')
    else await m.trigger(ta, 'keydown', { key: 'Enter' })
    await settle()
    return { drawn, left, rows, max, pad, done: m.emitted('done').length }
  } finally { m.unmount(); Object.assign(Canvas.prototype, saved) }
}
const inside = drawn => drawn.every(d => d.x >= 0 && d.x + wide(d.t, d.px) + textPad(d.px) <= W)

test('#7800 點在右半邊打一長句：輸入框往左推，畫上去的整句都在圖裡、位置跟打的時候一樣', async () => {
  const text = '請把這一欄的數字改成昨天的'
  const r = await typeAt(500, text)
  assert.deepEqual(r.drawn.map(d => d.t), [text])
  assert.ok(inside(r.drawn), JSON.stringify(r.drawn))
  assert.equal(r.drawn[0].x, r.left)
  assert.ok(r.left < 500)
  assert.equal(r.pad, textPad(28), '輸入框右邊留的空跟量寬度時留的一樣，換行的地方才會一樣')
})

test('#7800 比整張圖還寬：自動換行，一個字都不少；直接按傳送也一樣', async () => {
  const text = '發電量'.repeat(20)
  for (const send of [false, true]) {
    const r = await typeAt(300, text, { send })
    assert.equal(r.drawn.map(d => d.t).join(''), text)
    assert.ok(r.drawn.length > 1 && inside(r.drawn), JSON.stringify(r.drawn))
    assert.equal(r.rows, r.drawn.length, '輸入框的列數跟畫上去的一樣')
    assert.equal(r.done, send ? 1 : 0)
  }
})

test('#7800 短字留在點的位置；自己換的行照舊', async () => {
  const r = await typeAt(200, '這裡\n第二行')
  assert.deepEqual(r.drawn.map(d => [d.t, d.x]), [['這裡', 200], ['第二行', 200]])
})

test('#7800 能打的字數加上自動換行，不會超過存得下的長度', async () => {
  const { max } = await typeAt(0, 'a')
  assert.equal(max, TEXT_TYPE_MAX)
  assert.ok(wrapText('字'.repeat(TEXT_TYPE_MAX), 1, t => wide(t, 44)).length <= TEXT_MAX)
  assert.equal(wrapText('👍👍👍', 25, t => wide(t, 10)), '👍👍\n👍')
  assert.equal(wrapText('一二', 0, () => 99), '一二')
})
