import test from 'node:test'
import assert from 'node:assert/strict'
import { formatAge, formatAgo, formatMinutesAgo, formatOpenedAgo, formatUnitsAgo, formatUptime, justNow } from '../../ui/lib/i18n/format.mjs'
import { setLang } from '../../ui/lib/i18n/lang.mjs'
import { describeRequest } from '../../ui/lib/account/host-approve.mjs'
import { CLAIM_TEXT } from '../../ui/lib/account/cloud-claim.mjs'
import { lastSeenText } from '../../ui/lib/device/device-replace.mjs'
import { DASH, uptimeCell } from '../../ui/lib/tasks/task-manager.mjs'
import { usageView } from '../../ui/lib/usage/usage-model.mjs'

const NOW = Date.parse('2026-11-14T08:00:00Z')
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const iso = ago => new Date(NOW - ago).toISOString()
const HAN = /\p{Script=Han}/u
const inEnglish = run => { setLang('en'); try { run() } finally { setLang('zh-Hant') } }

test('#6557 繁中：幾分鐘前與開了多久跟原本的寫法逐字相同', () => {
  setLang('zh-Hant')
  assert.deepEqual([59_000, MIN, 59 * MIN, HOUR, 23 * HOUR, 40 * DAY].map(a => formatAgo(iso(a), NOW)), ['不到 1 分鐘前', '1 分鐘前', '59 分鐘前', '1 小時前', '23 小時前', '40 天前'])
  assert.deepEqual([0, 5 * MIN, 59.6 * MIN, 47 * HOUR, 48 * HOUR].map(formatAge), ['1 分鐘前', '5 分鐘前', '1 小時前', '47 小時前', '2 天前'])
  assert.deepEqual([10_000, 41 * MIN, 192 * MIN, 50 * HOUR].map(a => formatUptime(NOW - a, NOW)), ['不到 1 分鐘', '41 分鐘', '3 小時 12 分', '2 天 2 小時'])
  assert.deepEqual([10_000, 41 * MIN, 192 * MIN].map(a => formatOpenedAgo(NOW - a, NOW)), ['剛剛開的', '41 分鐘前開的', '3 小時 12 分前開的'])
  assert.deepEqual([formatUnitsAgo(3, 'month'), formatUnitsAgo(2, 'year'), justNow()], ['3 個月前', '2 年前', '剛剛'])
})

test('#6557 英文：1 用單數、多的用複數，開了多久兩段都寫', () => inEnglish(() => {
  assert.deepEqual([MIN, 3 * MIN, HOUR, 2 * HOUR, DAY, 2 * DAY].map(a => formatAgo(iso(a), NOW)), ['1 minute ago', '3 minutes ago', '1 hour ago', '2 hours ago', '1 day ago', '2 days ago'])
  assert.deepEqual([1, 3].map(formatMinutesAgo), ['1 minute ago', '3 minutes ago'])
  assert.deepEqual([MIN, 61 * MIN, 25 * HOUR, 50 * HOUR].map(a => formatUptime(NOW - a, NOW)), ['1 minute', '1 hour 1 minute', '1 day 1 hour', '2 days 2 hours'])
  for (const text of [formatAgo(iso(1000), NOW), formatMinutesAgo(0), formatAge(5 * MIN), formatUptime(NOW - 1000, NOW), formatOpenedAgo(NOW - 1000, NOW), formatOpenedAgo(NOW - HOUR, NOW), formatUnitsAgo(3, 'month'), justNow()]) {
    assert.ok(text && !HAN.test(text) && !text.includes('{'), text)
  }
}))

test('#6557 沒有時間或壞掉的時間不寫字，工作管理員那格照舊寫「—」', () => {
  const check = () => {
    for (const bad of [null, undefined, '', '壞掉']) assert.equal(formatAgo(bad, NOW), '')
    for (const bad of [null, undefined, 0, -1, Number.NaN, 'x']) {
      assert.equal(formatUptime(bad, NOW), '')
      assert.equal(formatOpenedAgo(bad, NOW), '')
      assert.equal(uptimeCell(bad, NOW), DASH)
    }
  }
  setLang('zh-Hant')
  check()
  inEnglish(check)
})

test('#6557 自己組字的地方都改走共用格式，換英文時裡面的時間跟著換', () => {
  const host = (minutes, bind = true) => describeRequest({ ok: true, bind, cloud: false, name: 'x', minutes }, NOW)
  const meta = ageSec => usageView({ usage: { has: true, tokens: { total: 1 }, ageSec, device: 'x' } }, { staleMs: DAY, now: NOW }).tokens.meta
  setLang('zh-Hant')
  assert.match(host(4), /，4 分鐘前（約 \d\d:\d\d）出現/)
  assert.match(host(0), /，不到 1 分鐘前出現/)
  assert.match(host(4, false), /，4 分鐘前提出/)
  assert.deepEqual([CLAIM_TEXT.ago(0), CLAIM_TEXT.ago(4)], ['剛剛', '4 分鐘前'])
  assert.match(meta(30), /剛剛/)
  assert.match(meta(300), /5 分鐘前/)
  inEnglish(() => {
    for (const text of [host(4), host(4, false), CLAIM_TEXT.ago(4)]) assert.ok(text.includes('4 minutes ago'), text)
    assert.ok(host(0).includes(formatMinutesAgo(0)))
    assert.equal(CLAIM_TEXT.ago(0), justNow())
    assert.ok(lastSeenText(iso(100 * DAY), NOW).includes('3 months ago'))
    assert.ok(lastSeenText(iso(800 * DAY), NOW).includes('2 years ago'))
    assert.ok(meta(30).includes(justNow()) && meta(300).includes('5 minutes ago'))
  })
})
