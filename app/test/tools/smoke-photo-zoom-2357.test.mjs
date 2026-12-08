// asn#2357 看大圖雙指縮放的冒煙偶發紅（「392 → 392」「392 → 784」）：捏合分好幾步送，探測固定等一下就量寬度，
// 機器忙的時候手勢只做到一半。這支不開瀏覽器：跑真的探測程式和真的縮放程式（photo-zoom.mjs），只有畫面和時間是假的。
import test from 'node:test'
import assert from 'node:assert/strict'
import { photoZoomProbeSource } from '../smoke/probes/photoZoom.mjs'
import { createZoom } from '../../ui/lib/photo/photo-zoom.mjs'

const W = 392, CX = 206, CY = 400

// stepMs＝捏合每一步隔多久；deaf＝畫面完全不理捏合（真的壞掉的情形）
async function runProbe({ stepMs, deaf = false }) {
  // 假時間：探測的等待和手勢的每一步排在同一條時間線上，照時間先後做
  let now = 0
  const timers = []
  const later = (fn, ms) => timers.push({ at: now + ms, fn })

  const state = { s: 1, x: 0, y: 0 }
  const zoomer = createZoom(state, () => now)
  const rect = (x, y, width, height) => ({ left: x - width / 2, top: y - height / 2, width, height })
  const img = {
    complete: true,
    naturalWidth: 1,
    getBoundingClientRect: () => rect(CX + state.x, CY + state.y, W * state.s, W * state.s),
    parentElement: { getBoundingClientRect: () => rect(CX, CY, 412, 800) },
  }
  const button = (y, label) => ({ y, getClientRects: () => [1], scrollIntoView() {}, getAttribute: () => label, getBoundingClientRect: () => rect(40, y, 40, 40) })
  const photo = button(100), close = button(30, '關閉')
  let open = false
  const document = {
    querySelector: sel => (!open ? null : sel === '.photo-viewer' ? {} : img),
    querySelectorAll: sel => (sel === '.chatpane button.photo' ? [photo] : open ? [close] : []),
  }

  const finger = (handler, type, id, x) => zoomer[handler]({ type, pointerId: id, pointerType: 'touch', clientX: x, clientY: CY, currentTarget: img, preventDefault() {} })
  const pair = (handler, type, x, d) => () => { finger(handler, type, 1, x - d / 2); finger(handler, type, 2, x + d / 2) }
  const pinchSteps = ([x, , d0, d1]) => [
    pair('onPointerDown', 'pointerdown', x, d0),
    ...[1, 2, 3, 4, 5, 6].map(i => pair('onPointerMove', 'pointermove', x, d0 + (d1 - d0) * i / 6)),
    pair('onPointerUp', 'pointerup', x, d1),
  ]
  const tap = x => () => { finger('onPointerDown', 'pointerdown', 1, x); finger('onPointerUp', 'pointerup', 1, x) }
  const click = ([, y]) => () => { open = y === photo.y; zoomer.reset() }

  const page = {
    __smokeInput: json => {
      const req = JSON.parse(json)
      const steps = req.pinch ? (deaf ? [] : pinchSteps(req.pinch)) : req.tap2 ? [tap(req.tap2[0]), tap(req.tap2[0])] : [click(req.click)]
      const gap = req.pinch ? stepMs : 80
      steps.forEach((step, i) => later(step, i * gap))
      later(() => { page.__smokeDone = req.done }, steps.length * gap)
    },
  }

  let result
  new Function('globalThis', 'document', 'setTimeout', `return ${photoZoomProbeSource('touch')}`)(page, document, later)
    .then(v => { result = v })
  for (let turn = 0; turn < 5000 && !result; turn++) {
    await new Promise(r => setImmediate(r))
    if (result) break
    timers.sort((a, b) => a.at - b.at)
    const next = timers.shift()
    if (next) { now = next.at; next.fn() }
  }
  return result
}

test('#2357 冒煙：捏合還沒送完不量寬度（機器忙時每步慢到固定等待裝不下）', async () => {
  const result = await runProbe({ stepMs: 90 })
  assert.equal(result?.ok, true, result?.why)
})

test('#2357 冒煙：畫面真的沒放大時，等到時限仍判失敗', async () => {
  const result = await runProbe({ stepMs: 5, deaf: true })
  assert.equal(result?.ok, false)
  assert.match(result.why, /雙指捏合沒有放大到 2\.5 倍：392 → 392/)
})
