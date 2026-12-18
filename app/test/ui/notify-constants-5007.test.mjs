import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { notifyPlan, MSG_VIBRATE_MS, NUDGE_VIBRATE_MS, DEFAULT_VIBRATE_PREFS } from '../../ui/lib/notice/notify-plan.mjs'
import { DEFAULT_PREFS, normalizePrefs } from '../../ui/lib/mobile/mobile.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')

test('#5007 震動常數與預設震動偏好只在提醒規則那邊定義，提醒規則不匯入手機模組', () => {
  assert.equal(MSG_VIBRATE_MS, 60)
  assert.equal(NUDGE_VIBRATE_MS, 300)
  assert.deepEqual(DEFAULT_VIBRATE_PREFS, { vibrateMsg: false, vibrateNudge: true })
  assert.deepEqual({ vibrateMsg: DEFAULT_PREFS.vibrateMsg, vibrateNudge: DEFAULT_PREFS.vibrateNudge }, DEFAULT_VIBRATE_PREFS)
  assert.deepEqual(Object.keys(DEFAULT_PREFS).slice(0, 2), ['vibrateMsg', 'vibrateNudge'])
  assert.deepEqual({ vibrateMsg: normalizePrefs(null).vibrateMsg, vibrateNudge: normalizePrefs(null).vibrateNudge }, DEFAULT_VIBRATE_PREFS)
  assert.deepEqual({ vibrateMsg: normalizePrefs({ vibrateMsg: true, vibrateNudge: false }).vibrateMsg, vibrateNudge: normalizePrefs({ vibrateMsg: true, vibrateNudge: false }).vibrateNudge }, { vibrateMsg: true, vibrateNudge: false })
  assert.ok(!/from '[^']*mobile\/mobile\.mjs'/.test(read('lib/notice/notify-plan.mjs')), 'notify-plan 不再從 mobile 匯入')
  assert.ok(!/export const (MSG|NUDGE)_VIBRATE_MS/.test(read('lib/mobile/mobile.mjs')), 'mobile 不再定義震動常數')
  const note = kind => ({ kind, friend: { id: 'A', nick: 'A', status: 'online' }, line: '哈囉' })
  assert.equal(notifyPlan(note('nudge'), { caps: capsAndroid }).vibrate, NUDGE_VIBRATE_MS, '沒交偏好時照預設震')
  assert.equal(notifyPlan(note('msg'), { caps: capsAndroid }).vibrate, 0, '沒交偏好時一般訊息不震')
})
