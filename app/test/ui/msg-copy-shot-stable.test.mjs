import assert from 'node:assert/strict'
import test from 'node:test'
import { SCENARIOS } from '../smoke/smoke-lib.mjs'
import { UNSTABLE_SCENARIOS, shotScenarios } from '../smoke/shots/ui-shots-lib.mjs'
import { msgCopyProbeSource } from '../smoke/probes/msgCopy.mjs'
import { COPIED_TEXT } from '../../ui/lib/chat/copy-actions.mjs'

const NAMES = ['list-msg-copy']

test('#3607 複製訊息的探測看到「已複製」後把底部那一條停住，截圖時提示一定還在', () => {
  const src = msgCopyProbeSource()
  const seen = src.indexOf(`includes('${COPIED_TEXT}')`)
  assert.ok(seen > 0, '探測要先確認畫面上有「已複製」')
  const hold = src.indexOf("dispatchEvent(new PointerEvent('pointerenter'", seen)
  assert.ok(hold > seen, '確認之後要讓滑鼠停在底部那一條上，倒數才會暫停，不然機器慢時拍到的是提示消失後的畫面')
  assert.ok(!/sleep\((\d{4,})\)/.test(src), '不靠加長等待')
})

test('#3607 情境存在，不放進不穩定清單，預設就比對', () => {
  const found = SCENARIOS.filter(s => NAMES.includes(s.name))
  assert.deepEqual(found.map(s => s.name), NAMES, '情境要存在')
  const picked = new Set(shotScenarios(SCENARIOS).map(s => s.name))
  for (const n of NAMES) {
    assert.ok(!(n in UNSTABLE_SCENARIOS), `${n} 不能放進不穩定清單`)
    assert.ok(picked.has(n), `${n} 要在預設會比的情境裡`)
  }
})
