import assert from 'node:assert/strict'
import test from 'node:test'
import probe from '../smoke/probes/usageNarrow3959.mjs'

test('#3959 電腦窄版用量列量測情境：360／390 寬、三套外觀，清單頁與獨立對話視窗都在', () => {
  assert.deepEqual(probe.scenarios.map(s => s.name), [
    'list-usage-narrow-360-aero', 'list-usage-narrow-360-modern', 'list-usage-narrow-360-line',
    'list-usage-narrow-390-aero', 'list-usage-narrow-390-modern', 'list-usage-narrow-390-line',
    'chat-usage-narrow-360-aero', 'chat-usage-narrow-360-modern', 'chat-usage-narrow-360-line',
    'chat-usage-narrow-390-aero', 'chat-usage-narrow-390-modern', 'chat-usage-narrow-390-line',
  ])
  for (const s of probe.scenarios) {
    assert.ok([360, 390].includes(s.width))
    if (s.name.startsWith('list-')) {
      assert.equal(s.page, 'pages/list/list.html')
      assert.equal(s.probe.usageNarrow3959.mode, 'list')
    } else {
      assert.ok(s.page.startsWith('pages/chat/chat.html?id='), s.page)
      assert.equal(s.probe.usageNarrow3959.mode, 'desk')
    }
  }
})

test('#3959 探測量壓縮、累積、進度條、百分比都在視窗內，獨立視窗另量帳號欄，原始碼語法可解析', () => {
  const listSrc = probe.source({ usageNarrow3959: { mode: 'list' } })
  const deskSrc = probe.source({ usageNarrow3959: { mode: 'desk', skin: 'line' } })
  for (const src of [listSrc, deskSrc]) {
    for (const sel of ['.usage-compact', '.usage-tokens', '.usage-ctx .usage-meter', '.usage-ctx > b']) assert.ok(src.includes(sel), sel)
    assert.ok(src.includes('innerWidth'))
    assert.ok(src.includes('partLabel'))
    assert.doesNotMatch(src, /\bname ===/)
    assert.doesNotThrow(() => new Function('return ' + src))
  }
  assert.ok(listSrc.includes('is-phone'))
  assert.ok(deskSrc.includes('is-desk'))
  assert.ok(deskSrc.includes('.usage-acct'))
  assert.ok(deskSrc.includes('usageAccounts'))
})
