import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { TALL_RATIO, ZOOM_MAX, createZoom, openZoom } from '../../ui/lib/photo/photo-zoom.mjs'
import { swipeDir } from '../../ui/lib/photo/photo-nav.mjs'
import { styleCss } from '../helpers/ui-css.mjs'

const near = (a, b, d = 1e-6) => Math.abs(a - b) < d
const NONE = { s: 1, x: 0, y: 0 }
const SAMPLE = { w: 237, h: 580, W: 880, H: 580, natW: 890, natH: 2179 }

test('看大圖的圖不掛 will-change：掛了放大後沿用縮小時畫好的解析度，字是糊的', () => {
  const rules = styleCss().match(/[^{}]*\.pv-img[^{}]*\{[^}]*\}/g) ?? []
  assert.ok(rules.length > 0, '找不到看大圖的樣式')
  assert.deepEqual(rules.filter(r => r.includes('will-change')), [])
})

test('長圖：放到框寬、停在最上面', () => {
  const z = openZoom(SAMPLE)
  assert.ok(near(z.s, 880 / 237), JSON.stringify(z))
  assert.equal(z.x, 0)
  assert.ok(near(z.y, (580 * z.s - 580) / 2), '圖的上緣要對齊框的上緣：' + JSON.stringify(z))
})

test('放寬不超過原本的寬，也不超過最大倍率', () => {
  const z = openZoom({ ...SAMPLE, w: 63, natW: 300, natH: 2760 })
  assert.ok(near(z.s, 300 / 63), JSON.stringify(z))
  assert.equal(openZoom({ ...SAMPLE, w: 20 }).s, ZOOM_MAX)
})

test('一般的圖照舊整張顯示：橫圖、手機螢幕截圖、本來就快要滿寬的', () => {
  assert.deepEqual(openZoom({ w: 773, h: 580, W: 880, H: 580, natW: 1600, natH: 1200 }), NONE)
  assert.ok(2400 / 1080 < TALL_RATIO, '手機螢幕截圖不算長圖')
  assert.deepEqual(openZoom({ w: 261, h: 580, W: 880, H: 580, natW: 1080, natH: 2400 }), NONE)
  assert.deepEqual(openZoom({ w: 380, h: 930, W: 390, H: 930, natW: 890, natH: 2179 }), NONE)
  assert.deepEqual(openZoom({ w: 0, h: 0, W: 880, H: 580, natW: 0, natH: 0 }), NONE)
})

test('指令提醒「又窄又長」的門檻和看大圖同一個', () => {
  const rs = fs.readFileSync(new URL('../../src-tauri/src/cli/upload.rs', import.meta.url), 'utf8')
  assert.equal(Number(rs.match(/TALL_PERCENT: u64 = (\d+)/)?.[1]), Math.round(TALL_RATIO * 100))
})

function fakeImg(state,{ natW = 890, natH = 2179, w = 237, h = 580 } = {}) {
  const box = { left: 0, top: 0, width: 880, height: 580 }
  return {
    naturalWidth: natW, naturalHeight: natH,
    parentElement: { getBoundingClientRect: () => box },
    getBoundingClientRect: () => ({ left: 440 + state.x - (w * state.s) / 2, top: 290 + state.y - (h * state.s) / 2, width: w * state.s, height: h * state.s }),
    setPointerCapture() {},
  }
}
const ev = (img, o) => ({ currentTarget: img, preventDefault() {}, button: 0, ...o })
const wheel = (img, deltaY, ctrlKey = false) => ev(img, { clientX: 440, clientY: 290, deltaY, deltaMode: 0, ctrlKey })
const open = opts => { const st = { ...NONE }; const z = createZoom(st, () => 0); const img = fakeImg(st, opts); const tall = z.onLoad(ev(img, {})); return { st, z, img, tall } }

test('接線：圖載入後放寬停在最上面；滾輪往下看、倍率不變；按住 Ctrl 滾輪才縮放', () => {
  const { st, z, img, tall } = open()
  assert.equal(tall, true)
  const top = st.y, s = st.s
  assert.ok(s > 3 && top > 0, JSON.stringify(st))
  z.onWheel(wheel(img, 200))
  assert.equal(st.s, s)
  assert.ok(near(st.y, top - 200), JSON.stringify(st))
  z.onWheel(wheel(img, 1e6))
  assert.ok(near(st.y, -top), '捲到底停在圖的下緣：' + JSON.stringify(st))
  z.onWheel(wheel(img, -300, true))
  assert.ok(st.s > s, JSON.stringify(st))
})

test('接線：長圖放寬後左右滑仍可換圖；放大到超出框寬就改成拖曳', () => {
  const { st, z, img } = open()
  assert.equal(swipeDir(-200, 0, z.swipeScale()), 1)
  z.onWheel(wheel(img, -600, true))
  assert.ok(st.s > 1)
  assert.equal(swipeDir(-200, 0, z.swipeScale()), 0)
})

test('接線：使用者動過之後同一張圖再載入一次，不把他捲到的位置拉回最上面', () => {
  const { st, z, img } = open()
  z.onWheel(wheel(img, 200))
  const at = st.y
  z.onLoad(ev(img, {}))
  assert.equal(st.y, at)
  z.reset()
  z.onLoad(ev(img, {}))
  assert.ok(st.y > at, '換一張（重設後）要回到最上面')
})

test('接線：雙擊看整張之後，滾輪可以一直放大，長圖的提示也收掉', () => {
  const st = { ...NONE }, seen = []
  const z = createZoom(st, () => 0, on => seen.push(on))
  const img = fakeImg(st)
  z.onLoad(ev(img, {}))
  z.onDblClick(ev(img, { clientX: 440, clientY: 290 }))
  assert.equal(st.s, 1)
  const steps = [1, 2, 3].map(() => { z.onWheel(wheel(img, -100)); return st.s })
  assert.ok(steps[0] > 1 && steps[1] > steps[0] && steps[2] > steps[1], JSON.stringify(steps))
  assert.deepEqual(seen, [false])
})

test('接線：一般的圖打開不動，滾輪照舊是縮放', () => {
  const { st, z, img, tall } = open({ natW: 1600, natH: 1200, w: 773, h: 580 })
  assert.equal(tall, false)
  assert.deepEqual(st, NONE)
  z.onWheel(wheel(img, -300))
  assert.ok(st.s > 1.5, JSON.stringify(st))
  assert.equal(swipeDir(-200, 0, z.swipeScale()), 0)
})
