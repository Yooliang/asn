import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stripSlashComments } from '../helpers/name-key-strip.mjs'
import * as mobile from '../../ui/lib/mobile/mobile.mjs'
import * as fourth from '../../ui/lib/mobile/mobile-fourth.mjs'
import { createHistoryGate } from '../../ui/lib/core/history-gate.mjs'

const GONE = {
  'mobile.mjs': [mobile, ['initialNav', 'tabNav', 'chatNav', 'meNav', 'opsNav', 'offlineNav', 'usageNav', 'urlsNav', 'photoNav', 'secretNav', 'termReqNav', 'pageNav', 'normalizeNav']],
  'mobile-fourth.mjs': [fourth, ['openFourth', 'fourthOnTab', 'LEAVE_ASK_TEXT', 'needsLeaveAsk']],
}

test('#4341 第 7 項：舊手機頁的單欄導覽不再匯出', () => {
  for (const [file, [mod, names]] of Object.entries(GONE)) {
    const back = names.filter(n => n in mod)
    assert.deepEqual(back, [], `${file} 又匯出了舊手機頁的導覽：${back.join('、')}`)
  }
})

test('#4341 第 7 項：等待閘只留窄版用得到的，沒有舊導覽專用的 pending／wait／backOnce', () => {
  const gate = createHistoryGate({ back() {}, go() {} })
  assert.deepEqual(['pending', 'wait', 'backOnce'].filter(k => k in gate), [])
})

test('#4341 第 7 項：底部抽屜的收起不再向舊導覽登記自己', () => {
  const src = fs.readFileSync(new URL('../../ui/lib/mobile/sheet-closer.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(stripSlashComments(src), /useSheetCloser/)
})
