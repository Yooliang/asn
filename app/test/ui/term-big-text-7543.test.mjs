import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { openAtTextScale, textScale } from '../../ui/lib/term/term-text-scale.mjs'
import { openTerm } from '../../ui/lib/term/term-remote.mjs'

const PER_CHAR = 0.6
class FakeCanvas {
  getContext() {
    const ctx = { font: '10px x' }
    ctx.measureText = s => { const px = parseFloat(ctx.font); return { width: s.length * px * PER_CHAR, fontBoundingBoxAscent: px, fontBoundingBoxDescent: px * 0.2 } }
    return ctx
  }
}
const fakeDoc = systemText => {
  const body = { kids: [], append(e) { this.kids.push(e) } }
  return {
    body,
    createElement: () => ({
      style: {},
      get offsetWidth() { return this.textContent.length * parseFloat(this.style.fontSize) * PER_CHAR * systemText },
      remove() { body.kids.splice(body.kids.indexOf(this), 1) },
    }),
  }
}
const measuringTerm = () => ({
  open() {
    const ctx = new globalThis.OffscreenCanvas(100, 100).getContext('2d')
    ctx.font = '13px x'
    const m = ctx.measureText('W')
    this.cell = [m.width, m.fontBoundingBoxAscent + m.fontBoundingBoxDescent]
  },
})
const near = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 0.01, `${a} 應該是 ${b}`))

async function withPage(systemText, run) {
  const keep = { document: globalThis.document, OffscreenCanvas: globalThis.OffscreenCanvas }
  Object.assign(globalThis, { document: fakeDoc(systemText), OffscreenCanvas: FakeCanvas })
  try { return await run() } finally {
    for (const k in keep) if (keep[k] === undefined) delete globalThis[k]; else globalThis[k] = keep[k]
  }
}

test('#7543 量得出系統把字放大幾倍，量完不留東西在頁面上', () => {
  for (const k of [1, 1.3, 1.5, 2, 0.85]) {
    const doc = fakeDoc(k)
    assert.equal(Math.round(textScale({ doc, Canvas: FakeCanvas }) * 100) / 100, k)
    assert.equal(doc.body.kids.length, 0)
  }
  assert.equal(textScale({ doc: fakeDoc(1.01), Canvas: FakeCanvas }), 1, '量測的小誤差不當成放大')
  assert.equal(textScale({ doc: fakeDoc(0), Canvas: FakeCanvas }), 1, '頁面沒有版面、量到 0：照原本的大小')
  assert.equal(textScale({ doc: fakeDoc(1.5), Canvas: null }), 1, '沒有離屏畫布時終端本來就照畫面上的字量')
})

test('#7543 看別台終端：字放大幾倍，格子就跟著放大幾倍', async () => {
  for (const k of [1, 1.3, 2]) await withPage(k, async () => {
    const Terminal = function () { return Object.assign(measuringTerm(), { attachCustomWheelEventHandler() {}, attachCustomKeyEventHandler() {}, onSelectionChange() {} }) }
    const term = await openTerm(Terminal, {}, { value: { isConnected: true, addEventListener() {} } }, async () => {}, () => true, () => {})
    near(term.cell, [13 * PER_CHAR * k, 13 * 1.2 * k])
    assert.equal(globalThis.OffscreenCanvas, FakeCanvas, '開完要還原，別的功能照用原本的畫布')
  })
})

test('#7543 終端開不起來時也還原畫布', async () => {
  await withPage(1.5, () => {
    assert.throws(() => openAtTextScale({ open() { throw new Error('壞了') } }, {}), /壞了/)
    assert.equal(globalThis.OffscreenCanvas, FakeCanvas)
  })
})

test('#7543 本機終端也走同一條；外觀頁「？」的位置跟著字走', () => {
  const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  const view = read('lib/term/term-view.mjs')
  assert.ok(view.includes('openAtTextScale(t, host.value)') && !/\bt\.open\(/.test(view))
  const css = read('parts/style-settings.css')
  assert.match(css, /\.asn-look-opt\{grid-template-columns:max-content /)
  assert.doesNotMatch(css, /\.asn-look-opt \.asn-help\{[^}]*--look-chars/)
})
