import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setLang } from '../../ui/lib/i18n/lang.mjs'
import { formatFullTime } from '../../ui/lib/i18n/format.mjs'
import { inviteTime } from '../../ui/lib/rooms/invite-preview.mjs'
import { USABLE_AT_LABEL, usableAtText } from '../../ui/lib/account/claude-accounts.mjs'
import { firstSeenText } from '../../ui/lib/mobile/mobile-known-peers.mjs'
import { normalizeView } from '../../ui/lib/device/known-peers.mjs'
import { noticeTime } from '../../ui/lib/notice/notice.mjs'
import { dateText, dateTimeText } from '../../ui/lib/device/device-identity.mjs'
import { createUsageUi } from '../../ui/lib/account/usage.mjs'
import { infoRows } from '../../ui/lib/partner/partner-ops.mjs'

const UI = fileURLToPath(new URL('../../ui', import.meta.url))
const AT = new Date(2026, 10, 4, 9, 5, 3).getTime(), MIDNIGHT = new Date(2026, 10, 4, 0, 5, 3).getTime()
const NOW = new Date(2026, 10, 14, 16, 0).getTime()
const HAN = /\p{Script=Han}/u
const inEnglish = run => { setLang('en'); try { return run() } finally { setLang('zh-Hant') } }
const deskSeen = ms => normalizeView({ peers: [{ node: 'n', first_seen_ms: ms }] }).peers[0].firstSeen
const usable = ms => usableAtText({ usable_at_ms: ms }).replace(`${USABLE_AT_LABEL}：`, '')
const PLACES = { inviteTime, usable, firstSeenText, deskSeen, noticeTime: ms => noticeTime(ms, NOW), dateText, dateTimeText }

test('#6563 繁中：每一處的日期跟原本的寫法相同，半夜寫 00 點', () => {
  setLang('zh-Hant')
  const each = ms => Object.fromEntries(Object.entries(PLACES).map(([k, f]) => [k, f(ms)]))
  assert.deepEqual(each(AT), { inviteTime: '11/4 09:05', usable: '2026/11/4 09:05', firstSeenText: '2026/11/4 09:05:03', deskSeen: '2026/11/4 09:05:03', noticeTime: '11/4 09:05', dateText: '2026/11/04', dateTimeText: '2026/11/04 09:05' })
  assert.deepEqual([inviteTime(MIDNIGHT), firstSeenText(MIDNIGHT)], ['11/4 00:05', '2026/11/4 00:05:03'])
  assert.equal(noticeTime(AT, AT), '09:05')
  assert.equal(formatFullTime(AT, { sep: '-', pad: true }), '2026-11-04 09:05')
  assert.equal(usableAtText({ usable_at_ms: Date.UTC(2026, 10, 15, 8, 5) }, 'America/New_York'), `${USABLE_AT_LABEL}：2026/11/15 03:05`)
})

test('#6563 英文：每一處都沒有中文；今天的通知只寫時刻，時區照指定的走', () => inEnglish(() => {
  for (const [name, f] of Object.entries(PLACES)) {
    const text = f(AT)
    assert.match(text, /^Nov 4/, name)
    assert.ok(!HAN.test(text), `${name}：${text}`)
  }
  assert.doesNotMatch(noticeTime(AT, AT), /Nov/)
  assert.doesNotMatch(dateText(AT), /:/)
  const utc = Date.UTC(2026, 10, 15, 2, 5)
  assert.match(formatFullTime(utc, { timeZone: 'Asia/Taipei' }), /15, 2026.*10:05/)
  assert.match(formatFullTime(utc, { timeZone: 'America/New_York' }), /14, 2026.*9:05/)
}))

test('#6563 沒有時間或壞掉的時間不寫字', () => {
  const check = () => { for (const [name, f] of Object.entries(PLACES)) for (const bad of [0, null, undefined, Number.NaN]) assert.equal(f(bad), '', name) }
  setLang('zh-Hant')
  check()
  inEnglish(check)
})

test('#6563 用量頁的更新時間與夥伴詳情的開啟時間也跟著語言走', async () => {
  const updated = async () => {
    const ui = createUsageUi({ invoke: async () => ({}), reactive: x => x, now: () => new Date(AT) })
    await ui.refresh()
    return ui.state.updated
  }
  const opened = () => JSON.stringify(infoRows({ started_at: AT }))
  setLang('zh-Hant')
  assert.equal(await updated(), '09:05')
  assert.ok(opened().includes('2026-11-04 09:05'))
  setLang('en')
  try {
    assert.match(await updated(), /^9:05/)
    assert.ok(opened().includes('Nov 4, 2026'))
  } finally { setLang('zh-Hant') }
})

test("#6563 守門：畫面裡的 'zh-TW' 只剩語音辨識語言，日期一律走共用格式", () => {
  const files = fs.readdirSync(UI, { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => /\.(m?js|html)$/.test(f) && !/(^|\/)vendor\//.test(f))
  assert.ok(files.length > 100, '掃得到檔案')
  const hits = files.filter(f => /['"`]zh-TW['"`]/i.test(fs.readFileSync(path.join(UI, f), 'utf8'))).sort()
  assert.deepEqual(hits, ['lib/voice/voice-prefs.mjs', 'shells/android-bridge.mjs'], '日期時刻請改叫 lib/i18n/format.mjs')
})
