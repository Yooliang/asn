import assert from 'node:assert/strict'
import test from 'node:test'
import probe from '../smoke/probes/usageNarrow3959.mjs'

test('#3959 電腦窄版用量列量測情境：360／390 寬、三套外觀都在清單頁', () => {
  assert.deepEqual(probe.scenarios.map(s => s.name), [
    'list-usage-narrow-360-aero', 'list-usage-narrow-360-modern', 'list-usage-narrow-360-line',
    'list-usage-narrow-390-aero', 'list-usage-narrow-390-modern', 'list-usage-narrow-390-line',
  ])
  for (const s of probe.scenarios) {
    assert.equal(s.page, 'pages/list/list.html')
    assert.ok([360, 390].includes(s.width))
    assert.equal(s.probe.usageNarrow3959, true)
  }
})

test('#3959 探測量壓縮、累積、進度條、百分比都在視窗內，原始碼語法可解析', () => {
  const src = probe.source()
  for (const sel of ['.usage-compact', '.usage-tokens', '.usage-ctx .usage-meter', '.usage-ctx > b']) assert.ok(src.includes(sel), sel)
  assert.ok(src.includes('innerWidth'))
  assert.doesNotThrow(() => new Function('return ' + src))
})
