import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { notifyPlan } from '../../ui/lib/notice/notify-plan.mjs'
import { BANNER_MS, CONTEXT_BANNER_MS, DEFAULT_PREFS, MSG_VIBRATE_MS, NUDGE_VIBRATE_MS } from '../../ui/lib/mobile/mobile.mjs'
import { notifyFromSaved, notifyWith } from '../../ui/lib/settings/prefs.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'

const UI = new URL('../../ui/', import.meta.url)
const read = p => fs.readFileSync(new URL(p, UI), 'utf8')

const desk = (n, notify, status) => { const { sound, toast } = notifyPlan(n, { caps: capsDesktop, notifyPrefs: notify, status }); return { sound, toast } }
const phone = (n, o = {}) => { const { banner, vibrate, shake } = notifyPlan(n, { caps: capsAndroid, ...o }); return { banner, vibrate, shake } }

test('#4381 電腦：每個開關各自管一件事（右下角通知／一般訊息／震動／檔案），忙碌中不出聲', () => {
  const msg = { kind: 'msg', sound: 'msg', toast: true }
  const nudge = { kind: 'nudge', sound: 'nudge', toast: true, shake: true }
  const file = { kind: 'msg', sound: 'msg', toast: true, hasFile: true }
  const login = { kind: 'login', sound: 'login', toast: true }
  const all = notifyFromSaved({})
  assert.deepEqual(desk(msg, all, 'online'), { sound: 'msg', toast: true })
  assert.deepEqual(desk(nudge, all, 'online'), { sound: 'nudge', toast: true })
  assert.deepEqual(desk(file, all, 'online'), { sound: 'file', toast: true }, '帶檔案用收到檔案的聲音')
  assert.deepEqual(desk(login, all, 'online'), { sound: 'login', toast: true })
  assert.deepEqual(desk(msg, all, 'busy'), { sound: null, toast: true })
  assert.deepEqual(desk({ kind: 'login', toast: true }, all, 'online'), { sound: null, toast: true })
  const noToast = notifyWith(all, 'toast', false)
  assert.deepEqual(desk(msg, noToast, 'online'), { sound: 'msg', toast: false })
  assert.equal(desk(login, noToast, 'online').toast, false)
  const noMsg = notifyWith(all, 'msg', false)
  assert.equal(desk(msg, noMsg, 'online').sound, null)
  assert.equal(desk(login, noMsg, 'online').sound, null)
  assert.equal(desk(nudge, noMsg, 'online').sound, 'nudge')
  assert.equal(desk(file, noMsg, 'online').sound, 'file')
  assert.equal(desk(nudge, notifyWith(all, 'nudge', false), 'online').sound, null)
  assert.equal(desk(msg, notifyWith(all, 'nudge', false), 'online').sound, 'msg')
  assert.equal(desk(file, notifyWith(all, 'file', false), 'online').sound, null)
  assert.equal(desk(msg, notifyWith(all, 'file', false), 'online').sound, 'msg')
})

test('#4381 電腦：不跳頁內橫幅、不震（視窗抖動另由 n.shake 決定，不歸這裡）；上下文快滿走右下角通知、不出聲', () => {
  const all = notifyFromSaved({})
  const n = { kind: 'nudge', sound: 'nudge', toast: true, friend: { id: 'A', nick: '甲' }, line: 'x' }
  assert.deepEqual(notifyPlan(n, { caps: capsDesktop, notifyPrefs: all, openId: 'A' }), { sound: 'nudge', toast: true, banner: null, shake: false, vibrate: 0 })
  const c = { kind: 'context', friend: { id: 'A' }, line: 'x', toast: true }
  assert.deepEqual(desk(c, { toast: true, msg: true }, 'online'), { sound: null, toast: true })
  assert.deepEqual(desk(c, { toast: false }, 'online'), { sound: null, toast: false })
})

test('#4381 手機：只有訊息與震動會提示；正在看的對話不跳橫幅；震動預設只在對方傳震動時', () => {
  const m = id => ({ kind: 'msg', sound: 'msg', toast: true, friend: { id, nick: '甲', status: 'online', hue: 10 }, line: '嗨' })
  const nd = id => ({ kind: 'nudge', sound: 'nudge', toast: true, friend: { id, nick: '甲', status: 'online', hue: 10 }, line: '傳送了一個震動' })
  const base = { openId: '', foreground: true, phonePrefs: DEFAULT_PREFS, notifyPrefs: notifyFromSaved({}) }
  const full = notifyPlan(m('A'), { caps: capsAndroid, ...base })
  assert.deepEqual([full.sound, full.toast], [null, false], '手機不放電腦的提示音、不叫右下角通知')
  const a = phone(m('A'), base)
  assert.equal(a.banner.id, 'A'); assert.equal(a.banner.line, '嗨'); assert.equal(a.vibrate, 0, '一般訊息預設不震')
  assert.equal(phone(m('A'), { ...base, openId: 'A' }).banner, null, '正在看這位，不跳橫幅')
  assert.notEqual(phone(m('A'), { ...base, openId: 'B' }).banner, null, '看別人的對話，要跳')
  assert.equal(phone(m('A'), { ...base, foreground: false }).banner, null, '不在前景不跳')
  assert.equal(phone(m('A'), { ...base, phonePrefs: { ...DEFAULT_PREFS, vibrateMsg: true } }).vibrate, MSG_VIBRATE_MS)
  assert.equal(phone(m('A'), { ...base, openId: 'A', phonePrefs: { ...DEFAULT_PREFS, vibrateMsg: true } }).vibrate, 0, '正在看就不用再震')
  assert.equal(phone(m('A'), { ...base, openId: 'A', foreground: false, phonePrefs: { ...DEFAULT_PREFS, vibrateMsg: true } }).vibrate, MSG_VIBRATE_MS, '在背景不算正在看')
  assert.deepEqual(phone(nd('A'), { ...base, openId: 'A' }), { banner: null, vibrate: NUDGE_VIBRATE_MS, shake: true }, '正在看的對話：震動並抖一下畫面')
  const n2 = phone(nd('A'), base)
  assert.deepEqual([n2.vibrate, n2.shake, n2.banner?.id], [NUDGE_VIBRATE_MS, false, 'A'])
  assert.equal(phone(nd('A'), { ...base, phonePrefs: { ...DEFAULT_PREFS, vibrateNudge: false } }).vibrate, 0)
  for (const k of ['login', 'weird', undefined]) assert.deepEqual(phone({ kind: k, friend: { id: 'A' } }, base), { banner: null, vibrate: 0, shake: false })
  assert.deepEqual(phone(null, base), { banner: null, vibrate: 0, shake: false })
  assert.ok(BANNER_MS >= 2000 && BANNER_MS <= 8000)
})

test('#4381 手機：上下文快滿前景跳橫幅（帶換班接手、停留較久、不震動）；背景不跳；正在看那位也要跳；一般訊息橫幅沒有換手', () => {
  const n = { kind: 'context', friend: { id: 'A', nick: '甲', status: 'busy', hue: 1 }, line: '甲 的上下文已用 92%，快要壓縮了' }
  const p = phone(n, { openId: '', foreground: true })
  assert.equal(p.banner.id, 'A'); assert.equal(p.banner.handover, true); assert.equal(p.banner.ms, CONTEXT_BANNER_MS); assert.equal(p.vibrate, 0)
  assert.equal(phone(n, { foreground: false }).banner, null)
  assert.equal(phone(n, { openId: 'A', foreground: true }).banner.id, 'A')
  assert.equal(phone({ kind: 'msg', friend: n.friend, line: '嗨' }, { foreground: true }).banner.handover, undefined)
})

test('#4381 網頁：沒有系統通知就在頁內跳橫幅，沒有振動馬達就不震', () => {
  const n = { kind: 'nudge', sound: 'nudge', toast: true, friend: { id: 'A', nick: '甲' }, line: 'x' }
  const w = notifyPlan(n, { caps: capsWeb, notifyPrefs: notifyFromSaved({}), phonePrefs: { ...DEFAULT_PREFS, vibrateNudge: true } })
  assert.deepEqual([w.sound, w.toast, w.vibrate, w.banner?.id], [null, false, 0, 'A'])
})

test('#4381 守門：來信提醒規則只有一支，三個呼叫端都把能力表交進去', () => {
  assert.doesNotMatch(read('lib/settings/prefs.mjs'), /export function notifyPlan/)
  assert.doesNotMatch(read('lib/mobile/mobile.mjs'), /export function notifyPlan/)
  assert.match(read('pages/list/chat-open.mjs'), /notifyPlan\(n, \{ caps, notifyPrefs: notifyPrefs\.value, status: me\.status \}\)/)
  assert.match(read('pages/list/phone-vibrate.mjs'), /notifyPlan\(n, \{ caps, openId, /)
  assert.match(read('pages/list/use-narrow-chat.mjs'), /notifyPlan\(n, \{ caps, foreground: visible\(\) \}\)\.banner\?\.handover/)
  assert.match(read('pages/list/list.js'), /createPhoneVibrate\(\{ caps, /)
  assert.match(read('pages/list/list.js'), /useNarrowChat\(\{[^}]*\bcaps, isPhone,/)
})

test('#4381 沒拿到能力表不靜默：寫一行 log、這則不提醒，不會默默當成手機或電腦', () => {
  const logs = []
  const n = { kind: 'nudge', sound: 'nudge', toast: true, friend: { id: 'A', nick: '甲' }, line: 'x' }
  for (const caps of [undefined, null, {}, { desktopToast: true }, { vibrate: true }]) {
    assert.deepEqual(notifyPlan(n, { caps, notifyPrefs: notifyFromSaved({}), log: m => logs.push(m) }), { sound: null, toast: false, banner: null, shake: false, vibrate: 0 })
  }
  assert.equal(logs.length, 5)
  assert.match(logs[0], /來信提醒沒拿到能力表，這則不提醒（kind=nudge）/)
})

test('#4381 手機上沒帶好友的提示不會讓提醒規則丟例外', () => {
  for (const kind of ['msg', 'nudge', 'context']) assert.deepEqual(phone({ kind }, {}), { banner: null, vibrate: kind === 'nudge' ? NUDGE_VIBRATE_MS : 0, shake: false })
})
