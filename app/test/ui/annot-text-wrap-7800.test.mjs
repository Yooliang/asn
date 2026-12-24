import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { TEXT_MAX, layoutText, normalizeOp } from '../../ui/lib/chat/markup.mjs'

const mono = px => s => [...s].length * px
const LONG = '請把這一欄的發電量改成昨天的數字再寄給我'

test('#7800 排版：點在右半邊的長句整句往左推進圖裡，不換行', () => {
  const b = layoutText(LONG, { measure: mono(10), maxW: 600, maxH: 400, x: 450, y: 30, px: 10, minW: 160 })
  assert.deepEqual(b.lines, [LONG])
  assert.ok(b.x < 450, '輸入框往左推')
  assert.ok(b.x + LONG.length * 10 <= 600, '整句在圖內')
  assert.equal(b.y, 30)
})

test('#7800 排版：比整張圖還寬的句子推到最左再換行，一個字都不少', () => {
  const text = LONG.repeat(4)
  const b = layoutText(text, { measure: mono(10), maxW: 300, maxH: 400, x: 200, y: 0, px: 10, minW: 160 })
  assert.equal(b.x, 0)
  assert.ok(b.lines.length > 1, '有換行')
  assert.equal(b.lines.join(''), text, '字一個不少、順序不變')
  for (const l of b.lines) assert.ok(l.length * 10 <= 300 - 10 / 4, '每行都放得下：' + l)
})

test('#7800 排版：短字與自己按的換行跟原本一樣', () => {
  const b = layoutText('阿明\n阿華你好', { measure: mono(10), maxW: 600, maxH: 400, x: 100, y: 50, px: 10, minW: 160 })
  assert.deepEqual(b.lines, ['阿明', '阿華你好'])
  assert.deepEqual([b.x, b.y], [100, 50])
  const edge = layoutText('阿明', { measure: mono(10), maxW: 600, maxH: 400, x: 590, y: 50, px: 10, minW: 160 })
  assert.equal(edge.x, 440)
})

test('#7800 排版：自己按的換行各自換行，不併成一行', () => {
  const b = layoutText('阿明阿明阿明\n阿華', { measure: mono(10), maxW: 40, x: 0, y: 0, px: 10 })
  assert.deepEqual(b.lines, ['阿明阿', '明阿明', '阿華'])
})

test('#7800 換行加進去的換行符號不算字數：打滿上限換行後也不會被砍', () => {
  const text = '阿'.repeat(TEXT_MAX)
  const b = layoutText(text, { measure: mono(10), maxW: 200, x: 0, y: 0, px: 10 })
  const op = normalizeOp({ type: 'text', x: 0, y: 0, size: 10, text: b.lines.join('\n') })
  assert.equal(op.text.replace(/\n/g, ''), text)
})

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const win = probe.window
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
const { Annotator } = await import('../../ui/lib/photo/annotator.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const IMG = { w: 1200, h: 800 }, VIEW = { w: 600, h: 400 }
const ctxs = new WeakMap()
function fakeCtx() {
  const calls = []
  const st = { font: '10px x' }
  return new Proxy(st, {
    get(t, k) {
      if (k === 'calls') return calls
      if (k === 'measureText') return s => ({ width: [...s].length * parseFloat(/([\d.]+)px/.exec(t.font)[1]) })
      if (k in t) return t[k]
      return (...a) => { calls.push([k, ...a]) }
    },
    set(t, k, v) { t[k] = v; return true },
  })
}

async function open(fn) {
  const proto = win.HTMLCanvasElement.prototype, el = win.HTMLElement.prototype
  const saved = ['getContext', 'toBlob', 'getBoundingClientRect'].map(k => [proto, k, Object.getOwnPropertyDescriptor(proto, k)])
    .concat(['clientWidth', 'clientHeight'].map(k => [el, k, Object.getOwnPropertyDescriptor(el, k)]))
  proto.getContext = function () { if (!ctxs.has(this)) ctxs.set(this, fakeCtx()); return ctxs.get(this) }
  proto.toBlob = function (cb) { cb({ type: 'image/png' }) }
  proto.getBoundingClientRect = () => ({ left: 0, top: 0, width: VIEW.w, height: VIEW.h, right: VIEW.w, bottom: VIEW.h })
  Object.defineProperty(el, 'clientWidth', { configurable: true, get() { return this.classList.contains('an-box') ? VIEW.w + 8 : 0 } })
  Object.defineProperty(el, 'clientHeight', { configurable: true, get() { return this.classList.contains('an-box') ? VIEW.h + 8 : 0 } })
  const m = mountComponent(Annotator, { blob: {} }, { globals: { createImageBitmap: async () => ({ width: IMG.w, height: IMG.h, close() {} }) } })
  try {
    for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0))
    await m.trigger(m.find('button[aria-label="文字"]'), 'click')
    const base = ctxs.get(m.find('canvas[aria-label="要標註的圖片"]'))
    await fn(m, base)
  } finally {
    m.unmount()
    for (const [o, k, d] of saved) { if (d) Object.defineProperty(o, k, d); else delete o[k] }
  }
}

const typeAt = async (m, x, y, text) => {
  await m.trigger(m.find('.an-top'), 'pointerdown', { clientX: x, clientY: y, button: 0 })
  const ta = m.find('textarea.an-text')
  assert.ok(ta, '輸入框打開了')
  await m.trigger(ta, 'input', { value: text })
  return ta
}
const drawn = base => base.calls.filter(c => c[0] === 'fillText').map(([, t, x, y]) => ({ t, x, y }))
const SIZE = 28, K = VIEW.w / IMG.w

test('#7800 掛載：點右半邊打長句，打的時候和按 Enter 後位置一樣，整句都在圖上', async () => {
  await open(async (m, base) => {
    const ta = await typeAt(m, 450, 100, LONG)
    const left = parseFloat(ta.style.left), top = parseFloat(ta.style.top)
    assert.ok(left < 450, '打的時候輸入框已往左推')
    base.calls.length = 0
    await m.trigger(ta, 'keydown', { key: 'Enter' })
    const rows = drawn(base)
    assert.deepEqual(rows.map(r => r.t), [LONG])
    assert.equal(rows[0].x, left / K, '畫上去的位置就是輸入框的位置')
    assert.equal(rows[0].y, top / K)
    assert.ok(rows[0].x + LONG.length * SIZE <= IMG.w, '整句在圖內')
  })
})

test('#7800 掛載：比整張圖還寬的句子自動換行，畫上去一個字都不少、每行都在圖內', async () => {
  await open(async (m, base) => {
    const text = LONG.repeat(3)
    const ta = await typeAt(m, 300, 20, text)
    const rowsTyping = Number(ta.getAttribute('rows'))
    assert.ok(rowsTyping > 1, '打的時候就換行')
    assert.equal(parseFloat(ta.style.left), 0)
    base.calls.length = 0
    await m.trigger(ta, 'keydown', { key: 'Enter' })
    const rows = drawn(base)
    assert.equal(rows.length, rowsTyping, '畫上去的行數與打的時候一樣')
    assert.equal(rows.map(r => r.t).join(''), text)
    for (const r of rows) assert.ok(r.x + [...r.t].length * SIZE <= IMG.w, '每行都在圖內：' + r.t)
  })
})

test('#7800 掛載：打完直接按「傳送」，傳出去的圖有整句', async () => {
  await open(async (m, base) => {
    await typeAt(m, 450, 100, LONG)
    base.calls.length = 0
    await m.trigger(m.findByText('傳送'), 'click')
    await new Promise(r => setTimeout(r, 0))
    assert.equal(m.emitted('done').length, 1)
    const rows = drawn(base)
    assert.deepEqual(rows.map(r => r.t), [LONG])
    assert.ok(rows[0].x + LONG.length * SIZE <= IMG.w)
  })
})

test('#7800 掛載：短字與 Shift+Enter 換行跟原本一樣，在點的位置', async () => {
  await open(async (m, base) => {
    const ta = await typeAt(m, 100, 50, '阿明\n阿華')
    assert.equal(parseFloat(ta.style.left), 100)
    assert.equal(parseFloat(ta.style.top), 50)
    base.calls.length = 0
    await m.trigger(ta, 'keydown', { key: 'Enter' })
    assert.deepEqual(drawn(base).map(r => [r.t, r.x, r.y]), [['阿明', 200, 100], ['阿華', 200, 100 + SIZE * 1.25]])
  })
})
