import test from 'node:test'
import assert from 'node:assert/strict'
import { formatCheckTime, formatClock, formatDateTime, formatDayTag, formatListTime, formatTime, formatUsageClock, formatUsageDay, formatUsageStamp } from '../../ui/lib/i18n/format.mjs'
import { setLang } from '../../ui/lib/i18n/lang.mjs'
import { lineRows, sysLine } from '../../ui/lib/chat/line-chat.mjs'
import { statusTip } from '../../ui/lib/chat/sent-status.mjs'
import { updateStatus } from '../../ui/lib/update/update.mjs'

const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime()
const NOW = at(2026, 11, 14, 16, 0)
const TODAY = at(2026, 11, 14, 15, 52), YESTERDAY = at(2026, 11, 13, 23, 59), WEDNESDAY = at(2026, 11, 11, 9, 5)
const THIS_YEAR = at(2026, 10, 3, 9, 5), LAST_YEAR = at(2025, 12, 31, 8, 0)
const HAN = /\p{Script=Han}/u
const inEnglish = run => { setLang('en'); try { run() } finally { setLang('zh-Hant') } }

test('#6560 繁中：每一種日期時刻跟原本的寫法逐字相同', () => {
  setLang('zh-Hant')
  assert.deepEqual([TODAY, WEDNESDAY].map(formatTime), ['15:52', '9:05'])
  assert.equal(formatDateTime(WEDNESDAY), '2026/11/11 9:05')
  assert.deepEqual([TODAY, WEDNESDAY, at(2026, 11, 14, 0, 5)].map(formatClock), ['下午 3:52', '上午 9:05', '上午 12:05'])
  const each = f => [TODAY, YESTERDAY, WEDNESDAY, THIS_YEAR, LAST_YEAR].map(ms => f(ms, NOW))
  assert.deepEqual(each(formatDayTag), ['今日', '昨日', '11/11', '10/3', '2025/12/31'])
  assert.deepEqual(each(formatListTime), ['下午 3:52', '昨天', '星期三', '10/3', '2025/12/31'])
  assert.deepEqual(each(formatCheckTime), ['今天 15:52', '11/13 23:59', '11/11 09:05', '10/3 09:05', '12/31 08:00'])
  assert.deepEqual(each(formatUsageStamp), ['11/14 15:52', '11/13 23:59', '11/11 09:05', '10/3 09:05', '2025/12/31'])
  assert.deepEqual(each(formatUsageDay), ['11/14', '11/13', '11/11', '10/3', '2025/12/31'])
  assert.equal(formatUsageClock(WEDNESDAY), '09:05')
})

test('#6560 英文：昨天寫 Yesterday、星期是英文、跨年才帶年份，整句沒有中文', () => inEnglish(() => {
  assert.equal(formatListTime(YESTERDAY, NOW), 'Yesterday')
  assert.equal(formatListTime(WEDNESDAY, NOW), 'Wednesday')
  assert.equal(formatListTime(TODAY, NOW), formatClock(TODAY))
  assert.deepEqual([TODAY, YESTERDAY].map(ms => formatDayTag(ms, NOW)), ['Today', 'Yesterday'])
  assert.match(formatCheckTime(TODAY, NOW), /^Today \d/)
  for (const f of [formatListTime, formatDayTag, formatUsageDay, formatUsageStamp]) {
    assert.doesNotMatch(f(THIS_YEAR, NOW), /2026/, f.name)
    assert.match(f(LAST_YEAR, NOW), /2025/, f.name)
  }
  for (const f of [formatTime, formatDateTime, formatClock, formatDayTag, formatListTime, formatCheckTime, formatUsageClock, formatUsageDay, formatUsageStamp]) {
    for (const ms of [TODAY, YESTERDAY, WEDNESDAY, THIS_YEAR, LAST_YEAR]) {
      const text = f(ms, NOW)
      assert.ok(text && !HAN.test(text) && !/\{|Invalid/.test(text), `${f.name}：${text}`)
    }
  }
}))

test('#6560 沒有時間或壞掉的時間：兩種語言都不寫字', () => {
  const guarded = [formatClock, formatDayTag, formatListTime, formatCheckTime, formatUsageClock, formatUsageDay, formatUsageStamp]
  const check = () => { for (const f of guarded) for (const bad of [Number.NaN, undefined, '不是時間']) assert.equal(f(bad, NOW), '', f.name) }
  setLang('zh-Hant')
  check()
  inEnglish(() => { check(); assert.equal(formatTime('不是時間'), ''); assert.equal(formatDateTime(Number.NaN), '') })
})

test('#6560 畫面用到時間的地方跟著換語言：對話日期標籤、系統小字、送達提示、更新頁', () => {
  const pill = () => lineRows([{ k: 'me', t: YESTERDAY }], { now: NOW })[0].pill
  const sys = isLine => sysLine({ text: 'x', t: WEDNESDAY }, isLine)
  const tip = () => statusTip({ k: 'me', t: WEDNESDAY })
  const lastCheck = () => updateStatus({ current: '1.0.0', lastCheck: TODAY }, NOW).lines[1]
  setLang('zh-Hant')
  assert.deepEqual([pill(), sys(true), sys(false), tip(), lastCheck()], ['昨日', '上午 9:05　x', '09:05　x', '已送出 · 送出 9:05', '最後檢查：今天 15:52'])
  inEnglish(() => {
    assert.equal(pill(), 'Yesterday')
    for (const text of [sys(true), sys(false)]) assert.ok(text.startsWith(formatTime(WEDNESDAY)) && text.endsWith('x'), text)
    assert.ok(tip().includes(formatTime(WEDNESDAY)))
    assert.ok(lastCheck().includes(formatCheckTime(TODAY, NOW)))
  })
})
