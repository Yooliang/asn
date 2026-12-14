// #3065：換班重開兩次都開啟失敗的字，手機狀態列不接「再按一次就會重試」（舊視窗已經關了，再按只會找不到視窗）。
// 還原驗證：把 NOT_OPENED_TWICE_HEAD 從 NO_RETRY_HEADS 拿掉就紅。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { opProgressView, NOT_OPENED_TWICE_HEAD } from '../../ui/lib/partner/partner-ops.mjs'
import { runBanner } from '../../ui/lib/mobile/mobile-ops.mjs'

test('_3065_兩次開啟失敗_電腦端原句走到手機狀態列不接重試句', () => {
  const rs = readFileSync(new URL('../../src-tauri/src/bridge/partner_ops/reopen_retry.rs', import.meta.url), 'utf8')
  const sentence = /const NOT_OPENED_TWICE: &str = "([^"]+)";/.exec(rs)?.[1]
  assert.ok(sentence?.includes(NOT_OPENED_TWICE_HEAD), `電腦端原句含前端認的那幾個字：${sentence}`)
  const view = opProgressView({ status: 'failed', detail: sentence }, { op: 'handover' })
  assert.equal(view.noRetry, true)
  assert.equal(runBanner({ op: 'handover', name: '小文', view }).text, `沒有成功：${sentence}`)
})
