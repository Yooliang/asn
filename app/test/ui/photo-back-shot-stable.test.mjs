import assert from 'node:assert/strict'
import test from 'node:test'
import { SCENARIOS, photoBackProbeSource } from '../smoke/smoke-lib.mjs'
import { UNSTABLE_SCENARIOS, shotScenarios } from '../smoke/shots/ui-shots-lib.mjs'

const NAMES = ['m-photo-back', 'm-photo-back-modern', 'm-photo-back-line']

test('#3261 看大圖返回的三個情境都在預設比對裡，不能放回不穩定清單', () => {
  const picked = new Set(shotScenarios(SCENARIOS, [], { page: 'm' }).map(s => s.name))
  for (const n of NAMES) {
    assert.ok(new Set(SCENARIOS.filter(s => s.shot).map(s => s.name)).has(n), `${n} 要存在`)
    assert.ok(!(n in UNSTABLE_SCENARIOS), `${n} 不能放回不穩定清單`)
    assert.ok(picked.has(n), `${n} 要在手機組預設會比的情境裡`)
  }
})

test('#3261 探測截圖前等視覺縮放歸零並還原捲動位置', () => {
  const src = photoBackProbeSource()
  const pinch = src.indexOf('pinch')
  assert.ok(pinch > 0, '探測要先做捏合縮放')
  const settle = src.indexOf('visualViewport.scale', pinch)
  assert.ok(settle > pinch, '捏合返回後要等視覺縮放回到 1 才截圖')
  assert.ok(src.includes('visualViewport.offsetLeft === 0'), '視覺偏移也要歸零')
  assert.ok(src.includes('pane.scrollTop = paneTop0'), '要還原對話捲動位置')
  assert.ok(src.includes('window.scrollTo(winX0, winY0)'), '要還原視窗捲動位置')
  assert.ok(src.indexOf('requestAnimationFrame', settle) > settle, '還原後要等畫面更新再截圖')
})

test('#3261 三個情境都用同一個看大圖返回探測', () => {
  for (const n of NAMES) assert.deepEqual(SCENARIOS.find(s => [n].includes(s.name)).probe, { photoBack: true })
})
