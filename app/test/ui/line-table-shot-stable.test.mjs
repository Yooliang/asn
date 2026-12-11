import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { SCENARIOS, lineMProbeSource } from '../smoke/smoke-lib.mjs'
import { UNSTABLE_SCENARIOS, shotScenarios } from '../smoke/shots/ui-shots-lib.mjs'

const NAMES = ['m-line-table-360', 'm-line-table-412']

test('#3261 手機表格情境不在不穩定清單，預設就比對', () => {
  const picked = new Set(shotScenarios(SCENARIOS, [], { page: 'm' }).map(s => s.name))
  for (const n of NAMES) {
    assert.ok(SCENARIOS.some(s => [n].includes(s.name) && s.shot), `${n} 要存在`)
    assert.ok(!(n in UNSTABLE_SCENARIOS), `${n} 不能放回不穩定清單`)
    assert.ok(picked.has(n), `${n} 要在手機組預設會比的情境裡`)
  }
})

test('#3261 表格探測不用手指甩動，截圖前把表格捲到固定位置', () => {
  const src = lineMProbeSource('table')
  assert.ok(!src.includes('gesture'), '探測不能再用手指甩動（慣性停點不定）')
  assert.ok(src.includes('wrap.scrollLeft = 24'), '截圖前要把表格捲到固定位置')
  assert.ok(src.includes('requestAnimationFrame'), '設定後要等畫面更新再讀回')
  assert.ok(src.includes('touch-action'), '手指能橫向滑要改用樣式斷言守')
})

test('#3261 兩個表格情境都用同一個表格探測', () => {
  for (const n of NAMES) assert.deepEqual(SCENARIOS.find(s => [n].includes(s.name)).probe, { lineM: 'table' })
})

test('#3261 宣告畫面故意改變的檔列了這兩個情境', () => {
  const doc = JSON.parse(fs.readFileSync(new URL('../golden/shots-intended/3261.json', import.meta.url), 'utf8'))
  assert.deepEqual(doc.scenarios, NAMES)
  assert.ok(doc.reason.length > 10)
})
