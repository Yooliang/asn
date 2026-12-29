import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createZoom, viewerImg } from '../../ui/lib/photo/photo-zoom.mjs'
import { styleCss } from '../helpers/ui-css.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const near = (a, b) => Math.abs(a - b) < 1e-9

function rig(state) {
  const box = { left: 0, top: 0, width: 400, height: 300 }
  const img = {
    parentElement: { getBoundingClientRect: () => box },
    getBoundingClientRect: () => ({ left: 150 + state.x - 50 * state.s, top: 125 + state.y - 25 * state.s, width: 100 * state.s, height: 50 * state.s }),
  }
  const body = { querySelector: q => (q === 'img.pv-img' ? img : null), getBoundingClientRect: () => box, setPointerCapture() {} }
  const blank = { closest: () => null }
  return { img, body, blank }
}
const ev = (body, target, o) => ({ currentTarget: body, target, preventDefault() { this.stopped = true }, button: 0, ...o })

test('#8928 看大圖：兩指落在圖片外的空白處拉開，照樣放大', () => {
  const st = { s: 1, x: 0, y: 0 }
  const z = createZoom(st, () => 0, () => {}, viewerImg)
  const { body, blank } = rig(st)
  z.onPointerDown(ev(body, blank, { pointerId: 1, pointerType: 'touch', clientX: 150, clientY: 250 }))
  z.onPointerDown(ev(body, blank, { pointerId: 2, pointerType: 'touch', clientX: 250, clientY: 250 }))
  z.onPointerMove(ev(body, blank, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 250 }))
  z.onPointerMove(ev(body, blank, { pointerId: 2, pointerType: 'touch', clientX: 300, clientY: 250 }))
  assert.ok(near(st.s, 2), JSON.stringify(st))
})

test('#8928 看大圖：滾輪和雙擊落在空白處也縮放；按在按鈕上或文件畫面不攔', () => {
  const st = { s: 1, x: 0, y: 0 }
  let t = 5000
  const z = createZoom(st, () => t, () => {}, viewerImg)
  const { body, blank } = rig(st)
  z.onWheel(ev(body, blank, { clientX: 20, clientY: 20, deltaY: -300, deltaMode: 0 }))
  assert.ok(st.s > 1.5, JSON.stringify(st))
  z.reset()
  z.onDblClick(ev(body, blank, { clientX: 20, clientY: 20 }))
  assert.equal(st.s, 2.5)
  z.reset()
  const btn = { closest: q => (q.includes('asn-button') ? {} : null) }
  const press = ev(body, btn, { pointerId: 3, pointerType: 'mouse', clientX: 200, clientY: 280 })
  z.onPointerDown(press)
  assert.ok(!press.stopped, '按鈕上的按下要留給按鈕')
  const doc = { querySelector: () => null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }) }
  const wheel = ev(doc, blank, { clientX: 20, clientY: 20, deltaY: 100, deltaMode: 0 })
  z.onWheel(wheel)
  assert.ok(!wheel.stopped && st.s === 1, '文件畫面的滾輪要照常捲動')
  const sel = ev(doc, blank, { pointerId: 4, pointerType: 'mouse', clientX: 20, clientY: 20 })
  z.onPointerDown(sel)
  assert.ok(!sel.stopped, '文件畫面要能選字')
})

test('#8928 看大圖：手勢接在整個看圖區，點空白不再關掉；只有關閉鈕和返回鍵關', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')
  const tpl = jsSource('ui/lib/chat/chatpane/template.mjs')
  const viewer = tpl.slice(tpl.indexOf('<div class="photo-viewer"'), tpl.indexOf('class="pv-nav pv-prev"'))
  assert.ok(!viewer.includes('@click.self="closeViewer"'), '點空白不該關掉看大圖')
  const body = viewer.match(/<div class="pv-body"[^>]*>/)[0]
  for (const h of ['@wheel="zoomer.onWheel"', '@dblclick="zoomer.onDblClick"', 'zoomer.onPointerDown($event)', '@pointermove="zoomer.onPointerMove"', 'zoomer.onPointerUp($event); swipeUp($event)', 'zoomer.onPointerUp($event); swipeCancel($event)', 'swipeDown($event)']) {
    assert.ok(body.includes(h), `看圖區少了 ${h}`)
  }
  const img = viewer.match(/<img v-if="viewer\.src"[^>]*>/)[0]
  assert.ok(!/zoomer\./.test(img), '縮放不該只綁在圖片上')
  assert.ok(pane.includes('createZoom(zoom, undefined, on => { pvTall.value = on }, viewerImg)'))
  assert.match(styleCss(), /\.pv-body:not\(\.pv-doc\)\{touch-action:none/)
})
