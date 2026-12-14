// #2698 帳號頁左欄的額度畫面資料（圓環＋5 小時橫條）：純邏輯，用真的 rosterView／rosterQuota 算出來的額度當輸入，不手造一份剛好會過的假資料。
// 規格以議題為準：剩不到三成橘、不到一成紅（數字照寫）；兩種額度時圓環放長週期、5 小時畫成橫條；讀不到、已重置、待更新用灰色虛線圈（不能隱藏）；
// 沒有 5 小時資料不畫橫條；圓環要有文字替代。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FIVE_HOUR_LABEL, RING_LOW_BELOW, RING_TEXT, RING_WARN_BELOW, quotaRingView, ringLevel } from '../../ui/lib/account/quota-ring.mjs'
import { LOGIN_LOST_TEXT, ROSTER_TEXT, SUB_LAPSED_TEXT, rosterQuota, selfClaudeQuota } from '../../ui/lib/account/account-roster.mjs'
import { QUOTA_LINES } from '../../ui/lib/account/account-quota.mjs'

const NOW = Date.parse('2026-12-04T10:00:00Z')
const H = 3600_000
const iso = ms => new Date(ms).toISOString()
const win = (name, left, resetsInH, readAgoMin = 5) => ({ name, left_pct: left, resets_at: iso(NOW + resetsInH * H), read_at: iso(NOW - readAgoMin * 60_000), read_node: 'N1' })
const entry = (windows, over = {}) => ({ vendor: 'claude', account: 'a@x.test', plan: 'claude_max', windows, seen_at: iso(NOW - 60_000), seen_node: 'N1', nodes: [{ node: 'N1', current: true }], ...over })
const quotaOf = (windows, over) => rosterQuota(entry(windows, over), { now: NOW, nodeLabel: () => '工作機' })
const view = (windows, flags = {}) => quotaRingView(quotaOf(windows), flags)

test('#2698 顏色門檻：剩不到 30% 橘、不到 10% 紅，剛好 30 與 10 不算（數字不靠顏色表達）', () => {
  assert.equal(RING_WARN_BELOW, 30)
  assert.equal(RING_LOW_BELOW, 10)
  assert.deepEqual([100, 48, 30, 29, 10, 9, 0].map(ringLevel), ['ok', 'ok', 'ok', 'mid', 'mid', 'low', 'low'])
})

test('#2698 兩種額度：圓環放每週、5 小時畫成橫條；兩邊各自照自己的剩餘百分比算顏色', () => {
  const v = view([win('five_hour', 66, 3), win('weekly', 48, 60)])
  assert.equal(v.kind, 'ring')
  assert.deepEqual([v.ring.label, v.ring.pct, v.ring.level], ['每週', 48, 'ok'])
  assert.deepEqual([v.bar.label, v.bar.pct, v.bar.level], [FIVE_HOUR_LABEL, 66, 'ok'])
  assert.match(v.ring.reset, /重置$/)
  assert.match(v.bar.reset, /重置$/)
  const low = view([win('five_hour', 8, 3), win('weekly', 25, 60)])
  assert.deepEqual([low.ring.level, low.bar.level], ['mid', 'low'], '每週剩 25% 橘、5 小時剩 8% 紅')
})

test('#2698 只有一種額度：圓環就放那一種（每週、30 天），不畫橫條也不留空位', () => {
  const weekly = view([win('weekly', 48, 60)])
  assert.deepEqual([weekly.ring.label, weekly.bar], ['每週', null])
  const thirty = view([win('w43200', 92, 70)])
  assert.deepEqual([thirty.ring.label, thirty.ring.pct, thirty.bar], ['30 天', 92, null])
  const fiveOnly = view([win('five_hour', 40, 2)])
  assert.deepEqual([fiveOnly.ring.label, fiveOnly.bar], [FIVE_HOUR_LABEL, null], '只剩 5 小時時圓環放它，不會有圓環加同一條的橫條')
})

test('#2698 圓環有文字替代（剩餘幾 %），橫條也有；紅色那一格照樣寫出數字', () => {
  const v = view([win('five_hour', 66, 3), win('weekly', 3, 60)])
  assert.equal(v.ring.aria, '每週剩餘 3%')
  assert.equal(v.bar.aria, '5 小時剩餘 66%')
  assert.equal(v.ring.level, 'low')
  assert.equal(RING_TEXT.blank, '—')
})

test('#2698 剩 0% 也畫圓環（紅色、數字 0），不是空白', () => {
  const v = view([win('weekly', 0, 10)])
  assert.deepEqual([v.kind, v.ring.pct, v.ring.level], ['ring', 0, 'low'])
})

test('#2698 已重置、待更新：灰色虛線圈，中間「—」，底下寫「已重置」「待更新」；不能隱藏', () => {
  const q = rosterQuota(entry([win('weekly', 48, -1), win('five_hour', 66, -2)]), { now: NOW })
  assert.equal(q.text, ROSTER_TEXT.resetPending)
  const v = quotaRingView(q)
  assert.deepEqual([v.kind, v.title, v.sub], ['blank', '已重置', '待更新'])
})

test('#2698 讀不到額度：灰色虛線圈，底下寫原因（沿用原本的說法，不改寫、不編數字）', () => {
  for (const text of [QUOTA_LINES.unread, QUOTA_LINES.reading, QUOTA_LINES.unavailable, QUOTA_LINES.rateLimited, QUOTA_LINES.loginExpired, ROSTER_TEXT.codexOff, ROSTER_TEXT.geminiOff]) {
    const v = quotaRingView({ bars: [], text, stale: true })
    assert.equal(v.kind, 'blank', text)
    assert.equal(`${v.title}${v.sub}`, text, `原因照寫：${text}`)
  }
  const none = rosterQuota(entry([]), { now: NOW })
  assert.equal(quotaRingView(none).kind, 'blank', '後台有帳號但沒有任何額度窗：也畫灰圈')
  const unread = selfClaudeQuota({ status: 'none' }, 'zz@x.test', { roster: null, now: NOW })
  assert.equal(`${quotaRingView(unread).title}`, QUOTA_LINES.unread)
  assert.equal(quotaRingView(undefined).kind, 'blank', '連額度物件都沒有也不會壞')
})

test('#2698 登入失效、訂閱已失效：灰色虛線圈，寫原本那一句（不畫舊數字）', () => {
  const q = quotaOf([win('weekly', 48, 60)])
  const lost = quotaRingView(q, { loginLost: true })
  assert.deepEqual([lost.kind, `${lost.title}${lost.sub}`], ['blank', LOGIN_LOST_TEXT.quota])
  const lapsed = quotaRingView(q, { subLapsed: true })
  assert.deepEqual([lapsed.kind, `${lapsed.title}${lapsed.sub}`], ['blank', SUB_LAPSED_TEXT.note])
})

test('#2698 5 小時那條停了、被拿掉時的那行灰字說明還在（不是默默不見，#1736）', () => {
  const q = quotaOf([win('five_hour', 66, 3, 200), win('weekly', 48, 60, 5)])
  assert.ok(q.fiveNote, '資料層仍給這句說明')
  assert.equal(quotaRingView(q).note, q.fiveNote)
  assert.equal(quotaRingView(q).bar, null)
})

test('#2698 過期的條（expired）不畫成圓環，也不拿來當橫條', () => {
  const v = quotaRingView({ bars: [{ key: 'weekly', label: '每週', pct: 48, reset: '', expired: true }], text: '', stale: false })
  assert.equal(v.kind, 'blank')
})

test('#2698 過舊的數字（stale）要標出來，圓環與橫條一起變淡', () => {
  const q = quotaOf([win('weekly', 48, 60, 24 * 60)])
  assert.equal(quotaRingView(q).stale, true)
  assert.equal(quotaRingView(quotaOf([win('weekly', 48, 60, 1)])).stale, false)
})
