import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { applyScenarioTouch } from '../smoke/lib/scenario-page.mjs'

const sent = async sc => {
  const calls = []
  await applyScenarioTouch(async (method, params) => { calls.push([method, params.enabled]) }, sc)
  return calls
}

test('冒煙：清單頁窄版情境開觸控模擬，手機才有的畫面問題在檢查裡看得到', async () => {
  assert.deepEqual(await sent({ page: 'pages/list/list.html', width: 360 }), [['Emulation.setTouchEmulationEnabled', true]])
  assert.deepEqual(await sent({ page: 'pages/list/list.html', width: 500 }), [['Emulation.setTouchEmulationEnabled', true]])
  assert.deepEqual(await sent({ page: 'pages/list/list.html', width: 900 }), [])
  assert.deepEqual(await sent({ page: 'pages/panel/panel.html', width: 360 }), [])
  const driver = fs.readFileSync(new URL('../smoke/smoke-ui.mjs', import.meta.url), 'utf8')
  assert.match(driver, /await applyScenarioTouch\(S, sc\)/)
})
