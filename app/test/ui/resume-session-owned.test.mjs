// 喚醒的對話在這台電腦記在另一位夥伴名下（#2706）：電腦端不開窗、回一句白話失敗。
// 畫面端和「找不到對話紀錄」一樣：一行字、不放按鈕、狀態列不接「再按一次就會重試」（對話不會變成這一位的，按多少次都一樣）。
// 桌面與手機同一個出口（partner-ops.mjs 的 progressView／runPartnerOp），tauri.mjs 只轉送，這裡兩邊的狀態列文字都驗。
// 還原驗證：拿掉 partner-ops.mjs 的 isSessionOwned 那一行 → noRetry 與橫幅那兩支變紅；Rust 句子改一個字 → 「逐字相同」那支變紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SESSION_OWNED_CODE, SESSION_OWNED_TEXT, isSessionOwned, opErrorText, progressView } from '../../ui/lib/partner/partner-ops.mjs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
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

test('喚醒的對話屬於另一位（電腦端原句或代號）：一行字、沒有 action、不接重試句', () => {
  for (const detail of [SESSION_OWNED_TEXT, SESSION_OWNED_CODE, ' ' + SESSION_OWNED_TEXT + ' ']) {
    assert.equal(isSessionOwned(detail), true, detail)
    const v = progressView({ status: 'failed', detail }, { op: 'resume' })
    assert.deepEqual(v, { phase: 'failed', done: true, text: '沒有成功：' + SESSION_OWNED_TEXT, noRetry: true }, detail)
    assert.equal(v.action, undefined, detail)
  }
})

test('只對喚醒生效：別的動作、別的失敗不帶 noRetry', () => {
  assert.equal(progressView({ status: 'failed', detail: SESSION_OWNED_TEXT }, { op: 'handover' }).noRetry, undefined)
  assert.equal(progressView({ status: 'failed', detail: '這位夥伴已經在線上' }, { op: 'resume' }).noRetry, undefined)
  assert.equal(isSessionOwned('找不到原本的對話紀錄，只能開新的夥伴'), false)
  assert.equal(isSessionOwned(''), false)
})

test('手機狀態列：不接「再按一次就會重試」', () => {
  const v = progressView({ status: 'failed', detail: SESSION_OWNED_TEXT }, { op: 'resume' })
  const b = runBanner({ op: 'resume', view: v })
  assert.equal(b.text, '沒有成功：' + SESSION_OWNED_TEXT)
  assert.doesNotMatch(b.text, /再按一次/)
  // 對照：一般的失敗會接重試句
  const other = runBanner({ op: 'resume', view: progressView({ status: 'failed', detail: '這位夥伴已經在線上' }, { op: 'resume' }) })
  assert.match(other.text, /再按一次/)
})

test('送出時後台就回 session_owned：畫面是白話、不放原文、noRetry', async () => {
  const api = msg => ({ partnerOp: async () => { throw new Error(msg) }, partnerOps: async () => ({ ops: [] }) })
  const f = { id: 'H/A', node: 'H', agent: 'A', nick: 'A', engine: 'claude', status: 'offline' }
  const v = await runPartnerOp(api('partner_op HTTP 409 session_owned'), f, 'resume', {}, { onUpdate: () => {} })
  assert.equal(v.text, SESSION_OWNED_TEXT)
  assert.doesNotMatch(v.text, /session_owned|HTTP|409/)
  assert.equal(v.noRetry, true)
  assert.equal(opErrorText('partner_op HTTP 409 session_owned'), SESSION_OWNED_TEXT)
  const w = await runPartnerOp(api('partner_op HTTP 409 busy'), f, 'resume', {}, { onUpdate: () => {} })
  assert.equal(w.noRetry, undefined, '別的錯誤不受影響')
})
