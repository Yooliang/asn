import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { initialLaunch, launchInProgress } from '../../ui/lib/mobile/mobile-launch.mjs'
import { viewUpdater } from '../../ui/lib/mobile/mobile-ops.mjs'

const read = (...p) => fs.readFileSync(new URL(`../../${p.join('/')}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('launchInProgress：已送出還在開算進行中，done／failed 與初始狀態不算；背景輪詢迴圈只看 alive 與截止時間', () => {
  const lch = { ...initialLaunch(), phase: 'progress', vphase: 'opening', id: 'L1' }
  assert.equal(launchInProgress(lch), true)
  for (const v of ['done', 'failed']) assert.equal(launchInProgress({ ...lch, vphase: v }), false, `${v} 之後重新開始`)
  assert.equal(launchInProgress(initialLaunch()), false)
  assert.match(read('ui', 'lib/mobile/launch-track.mjs'), /while \(alive\(\) && now\(\) < stop\)/)
})

test('進行中的進度只有最新那一次寫得進畫面', () => {
  const st = { view: null }
  viewUpdater(st, 1, () => 2)('舊的')
  assert.equal(st.view, null)
  viewUpdater(st, 2, () => 2)('新的')
  assert.equal(st.view, '新的')
})
