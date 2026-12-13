import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { SCENARIOS } from '../smoke/smoke-lib.mjs'
import { UNSTABLE_SCENARIOS, shotScenarios } from '../smoke/shots/ui-shots-lib.mjs'
import { msgCopyProbeSource } from '../smoke/probes/msgCopy.mjs'
import { COPIED_TEXT } from '../../ui/lib/chat/copy-actions.mjs'

const UI = new URL('../../ui/', import.meta.url)
const NAMES = ['m-msg-copy', 'list-msg-copy']
const KIT_IMPORT = "await import(new URL('../../lib/core/ui-kit.mjs', document.baseURI).href)"

test('#3607 複製訊息的探測看到「已複製」後把提示停住，截圖時提示一定還在', () => {
  const src = msgCopyProbeSource()
  const seen = src.indexOf(`includes('${COPIED_TEXT}')`)
  assert.ok(seen > 0, '探測要先確認畫面上有「已複製」')
  const kit = src.indexOf(KIT_IMPORT, seen)
  assert.ok(kit > seen, '確認之後要載入頁面用的那一份 ui-kit')
  const pause = src.indexOf('kit.pauseResult()', kit)
  assert.ok(pause > kit, '載入之後要停住提示的倒數，不然機器慢時拍到的是提示消失後的畫面')
  assert.ok(!/sleep\((\d{4,})\)/.test(src), '不靠加長等待')
})

test('#3607 兩個情境的頁面載得到同一份 ui-kit，而且它有停住倒數的出口', async () => {
  const found = SCENARIOS.filter(s => NAMES.includes(s.name))
  assert.deepEqual(found.map(s => s.name), NAMES, '兩個情境都要存在')
  for (const s of found) {
    const n = s.name
    const kitUrl = new URL('../../lib/core/ui-kit.mjs', new URL(s.page, UI))
    assert.equal(kitUrl.href, new URL('lib/core/ui-kit.mjs', UI).href, `${n} 載到的不是頁面用的 ui-kit`)
    assert.ok(fs.existsSync(fileURLToPath(kitUrl)), `${n} 的 ui-kit 路徑不存在`)
    const mod = await import(kitUrl.href)
    assert.equal(typeof mod.pauseResult, 'function')
  }
})

test('#3607 兩個情境不放進不穩定清單，預設就比對', () => {
  const picked = new Set(shotScenarios(SCENARIOS).map(s => s.name))
  for (const n of NAMES) {
    assert.ok(!(n in UNSTABLE_SCENARIOS), `${n} 不能放進不穩定清單`)
    assert.ok(picked.has(n), `${n} 要在預設會比的情境裡`)
  }
})
