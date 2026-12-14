// #374：電腦版設定頁的 Claude 額度條（5 小時、每週），重置時間「約 N 小時後」；Codex／Grok 寫沒有額度資料（#1883 起額度條都由列表資料畫，這裡只剩共用的小工具與接線）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { NO_QUOTA_TEXT, quotaBar, resetIn } from '../../ui/lib/account/account-quota.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const NOW = Date.parse('2026-10-28T10:00:00Z')

test('額度條不帶自己的警示線（#2773）：顏色只由圓環那兩條門檻決定，沒人讀的 20％與 low 欄位不准回來', () => {
  assert.deepEqual(Object.keys(quotaBar('weekly', '每週', 5, null, NOW)), ['key', 'label', 'pct', 'reset', 'expired'])
  assert.equal(/LOW_PCT|\blow\s*:/.test(read('ui/lib/account/account-quota.mjs')), false)
})

test('重置時間：不到 1 小時、已過、沒有', () => {
  assert.equal(resetIn(new Date(NOW + 20 * 60_000).toISOString(), NOW), '不到 1 小時後重置')
  assert.equal(resetIn(new Date(NOW - 60_000).toISOString(), NOW), '')
  assert.equal(resetIn(undefined, NOW), '')
})

test('接線：設定頁自己這台的 Claude 帳號畫額度條（讀 a.quota）（有 progressbar 角色與數值）；Codex／Grok 寫「沒有額度資料」', () => {
  // #2111 ⑦：設備頁不畫額度（含 Codex／Grok 的「沒有額度資料」），額度只在帳號頁
  assert.equal(NO_QUOTA_TEXT, '沒有額度資料')
  // #2698：額度條換成左欄的圓環與 5 小時橫條，「快用完」的顏色分級在共用的 parts/account-card.css（橘 30%、紅 10%）
  const card = read('ui/parts/account-card.css')
  assert.match(card, /\.asn-ring\.lv-low\b/)
  assert.match(card, /\.asn-acct-five\.lv-low\b/)
  assert.match(read('ui/parts/account-card.mjs'), /role="progressbar"/)
})
