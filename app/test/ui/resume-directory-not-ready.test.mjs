// 喚醒時電腦端的夥伴名單還在整理（#2706）：電腦端不開窗、回一句白話。
// 這是「再按一次就會好」的失敗：畫面端不標不可重試，手機狀態列接「再按一次就會重試」（和對話屬於另一位、找不到對話紀錄那兩句相反）。
// 句子取自 Rust 原始碼，不是測試自己造的字串。
// 還原驗證：Rust 的 DIRECTORY_NOT_READY 被拿掉或改成不含「稍後再試」→ 前兩支變紅；
// partner-ops.mjs 把這句誤標成 noRetry（或手機狀態列不接重試句）→ 後兩支變紅。
// 名單存檔是較新版本寫的（DIRECTORY_TOO_NEW）相反：這次啟動不會再讀、再按也不會好，叫人先更新，畫面端要標不可重試（照 SESSION_OWNED 的寫法）。
// 還原驗證：partner-ops.mjs 拿掉 isDirectoryTooNew 那一行 → 「不可重試」與「手機狀態列」兩支變紅；
// Rust 或畫面端的句子改一個字 → 「逐字相同」變紅；Rust 把這句改回「請稍後再試」→ 「先更新」那支變紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DIRECTORY_TOO_NEW_TEXT, isDirectoryTooNew, opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { runBanner } from '../../ui/lib/mobile/mobile-ops.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

function rustSentence(name = 'DIRECTORY_NOT_READY') {
  const m = new RegExp(`const ${name}: &str = "([^"]+)";`).exec(srcModule('bridge/partner_ops.rs'))
  assert.ok(m, `找得到 Rust 常數 ${name}`)
  return m[1]
}

test('名單還在整理的那一句：白話、講得出怎麼辦，沒有檔名、代號、內部名詞', () => {
  const text = rustSentence()
  assert.match(text, /稍後再試/)
  assert.doesNotMatch(text, /p_[0-9a-f]|\.json|jsonl|session|partner|ASN|目錄|對照表|[A-Za-z]{3,}/)
})

test('喚醒遇到名單還在整理：失敗、一行字、不標不可重試、沒有 action', () => {
  const text = rustSentence()
  const v = opProgressView({ status: 'failed', detail: text }, { op: 'resume' })
  assert.deepEqual(v, { phase: 'failed', done: true, text: '沒有成功：' + text })
  assert.equal(v.noRetry, undefined)
})

test('手機狀態列：接「再按一次就會重試」', () => {
  const text = rustSentence()
  const b = runBanner({ op: 'resume', view: opProgressView({ status: 'failed', detail: text }, { op: 'resume' }) })
  assert.equal(b.text, '沒有成功：' + text + '，再按一次就會重試')
})

test('對照：對話屬於另一位、找不到對話紀錄那兩句是不可重試的，這句不是', () => {
  const owned = opProgressView({ status: 'failed', detail: '這位夥伴的對話在這台電腦上屬於另一位夥伴，不能接回，請改開一位新夥伴' }, { op: 'resume' })
  assert.equal(owned.noRetry, true)
  const ready = opProgressView({ status: 'failed', detail: rustSentence() }, { op: 'resume' })
  assert.equal(ready.noRetry, undefined)
})

test('名單存檔是較新版本寫的：畫面端的句子和 Rust 的 DIRECTORY_TOO_NEW 逐字相同，而且和「請稍後再試」那句不同', () => {
  assert.equal(rustSentence('DIRECTORY_TOO_NEW'), DIRECTORY_TOO_NEW_TEXT)
  assert.notEqual(DIRECTORY_TOO_NEW_TEXT, rustSentence())
})

test('較新版本那一句：白話、講得出怎麼辦（先更新），不叫人稍後再試，沒有檔名、代號、內部名詞', () => {
  const text = rustSentence('DIRECTORY_TOO_NEW')
  assert.match(text, /先更新/)
  assert.doesNotMatch(text, /稍後再試|再按一次/)
  assert.doesNotMatch(text.replace('ASN', ''), /p_[0-9a-f]|\.json|jsonl|session|partner|目錄|對照表|[A-Za-z]{3,}/)
})

test('喚醒遇到名單存檔是較新版本寫的：失敗、一行字、標不可重試、沒有 action（原句前後有空白也算）', () => {
  const text = rustSentence('DIRECTORY_TOO_NEW')
  for (const detail of [text, ` ${text} `]) {
    assert.equal(isDirectoryTooNew(detail), true, detail)
    const v = opProgressView({ status: 'failed', detail }, { op: 'resume' })
    assert.deepEqual(v, { phase: 'failed', done: true, text: '沒有成功：' + text, noRetry: true }, detail)
    assert.equal(v.action, undefined, detail)
  }
})

test('只對喚醒生效：別的動作不帶不可重試；別的失敗句不算較新版本', () => {
  const text = rustSentence('DIRECTORY_TOO_NEW')
  assert.equal(opProgressView({ status: 'failed', detail: text }, { op: 'handover' }).noRetry, undefined)
  assert.equal(isDirectoryTooNew(rustSentence()), false)
  assert.equal(isDirectoryTooNew(''), false)
})

test('手機狀態列：較新版本那一句不接「再按一次就會重試」', () => {
  const text = rustSentence('DIRECTORY_TOO_NEW')
  const b = runBanner({ op: 'resume', view: opProgressView({ status: 'failed', detail: text }, { op: 'resume' }) })
  assert.equal(b.text, '沒有成功：' + text)
  assert.doesNotMatch(b.text, /再按一次/)
})
