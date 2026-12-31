// 喚醒的對話在這台電腦記在另一位夥伴名下（#2706）：電腦端不開窗、回一句白話失敗。
// 畫面端和「找不到對話紀錄」一樣：一行字、不放按鈕、狀態列不接「再按一次就會重試」（對話不會變成這一位的，按多少次都一樣）。
// 桌面與手機同一個出口（partner-ops.mjs 的 opProgressView 產生失敗那一行；手機狀態列文字由 mobile-ops.mjs 的 runBanner 接上），tauri.mjs 只轉送，這裡兩邊的狀態列文字都驗。
// 這句只會從電腦端經輪詢回來（後台沒有對應的回應代號），所以只測這條真的會走的路。
// 還原驗證：拿掉 partner-ops.mjs 的 isSessionOwned 那一行 → noRetry 與橫幅那兩支變紅；Rust 句子改一個字 → 「逐字相同」那支變紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SESSION_OWNED_TEXT, isSessionOwned, opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { runBanner } from '../../ui/lib/mobile/mobile-ops.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

test('常數和 Rust 的 SESSION_OWNED 逐字相同', () => {
  const rs = srcModule('bridge/partner_ops.rs')
  const m = /const SESSION_OWNED: &str = "([^"]+)";/.exec(rs)
  assert.ok(m, '找得到 Rust 常數')
  assert.equal(m[1], SESSION_OWNED_TEXT)
})

test('句子是白話：講發生什麼、怎麼辦，沒有檔名、代號、內部名詞', () => {
  assert.match(SESSION_OWNED_TEXT, /另一位夥伴/)
  assert.match(SESSION_OWNED_TEXT, /新夥伴/)
  assert.doesNotMatch(SESSION_OWNED_TEXT, /p_[0-9a-f]|\.json|jsonl|session|sessions|partner|ASN|目錄|對照表|[A-Za-z]{3,}/)
})

test('喚醒的對話屬於另一位（電腦端原句，前後有空白也算）：一行字、沒有 action、不接重試句', () => {
  for (const detail of [SESSION_OWNED_TEXT, ' ' + SESSION_OWNED_TEXT + ' ']) {
    assert.equal(isSessionOwned(detail), true, detail)
    const v = opProgressView({ status: 'failed', detail }, { op: 'resume' })
    assert.deepEqual(v, { phase: 'failed', done: true, text: '沒有成功：' + SESSION_OWNED_TEXT, noRetry: true }, detail)
    assert.equal(v.action, undefined, detail)
  }
})

test('原因已經說清楚的都不接重試句；看不出原因的照舊可以重試', () => {
  assert.equal(opProgressView({ status: 'failed', detail: SESSION_OWNED_TEXT }, { op: 'handover' }).noRetry, true)
  assert.equal(opProgressView({ status: 'failed', detail: '這位夥伴已經在線上' }, { op: 'resume' }).noRetry, true)
  assert.equal(opProgressView({ status: 'failed', detail: '臨時狀況' }, { op: 'resume' }).noRetry, undefined)
  assert.equal(isSessionOwned('找不到原本的對話紀錄，只能開新的夥伴'), false)
  assert.equal(isSessionOwned(''), false)
})

test('手機狀態列：不接「再按一次就會重試」', () => {
  const v = opProgressView({ status: 'failed', detail: SESSION_OWNED_TEXT }, { op: 'resume' })
  const b = runBanner({ op: 'resume', view: v })
  assert.equal(b.text, '沒有成功：' + SESSION_OWNED_TEXT)
  assert.doesNotMatch(b.text, /再按一次/)
  const other = runBanner({ op: 'resume', view: opProgressView({ status: 'failed', detail: '臨時狀況' }, { op: 'resume' }) })
  assert.match(other.text, /再按一次/)
})
