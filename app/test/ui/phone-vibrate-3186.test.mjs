import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createPhoneVibrate, phonePrefsSaver } from '../../ui/pages/list/phone-vibrate.mjs'
import { MSG_VIBRATE_MS, NUDGE_VIBRATE_MS, vibratePhone } from '../../ui/lib/mobile/mobile.mjs'
import { notifyPlan } from '../../ui/lib/notice/notify-plan.mjs'
import { CODE_MERGE } from '../../ui/lib/settings/settings-save.mjs'
import { notifyItems } from '../../ui/parts/notify-panel.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'

const note = (kind, id = 'A') => ({ kind, friend: { id, nick: id, status: 'online' }, line: '哈囉' })
const build = (value, visibility = 'visible') => {
  const felt = [], saved = [], prefs = { value }, doc = { visibilityState: visibility }
  const vibrate = createPhoneVibrate({ prefs, save: p => saved.push(p), bridge: { vibrate: ms => felt.push(ms) }, doc })
  return { vibrate, felt, saved, prefs, doc }
}

test('#3186 清單頁震動：預設只有對方傳「震動」才震，新訊息要打開才震', () => {
  const { vibrate, felt } = build(undefined)
  vibrate.onNotice(note('msg'), '')
  vibrate.onNotice(note('nudge'), '')
  vibrate.onNotice(note('login'), '')
  assert.deepEqual(felt, [NUDGE_VIBRATE_MS])
})

test('#3186 清單頁震動：新訊息開著時震一下；正在看那一位不震', () => {
  const { vibrate, felt, doc } = build({ vibrateMsg: true })
  vibrate.onNotice(note('msg'), 'A')
  assert.deepEqual(felt, [], '正在看這位')
  vibrate.onNotice(note('msg'), 'B')
  doc.visibilityState = 'hidden'
  vibrate.onNotice(note('msg'), 'A')
  assert.deepEqual(felt, [MSG_VIBRATE_MS, MSG_VIBRATE_MS])
})

test('#3186 清單頁震動開關：存進和舊手機頁同一份，其他偏好原樣留著；不認得的鍵不接', () => {
  const { vibrate, saved, prefs } = build({ push: false, vibrateNudge: true })
  assert.equal(vibrate.set('vibrateNudge', false), true)
  assert.deepEqual(prefs.value, { push: false, vibrateNudge: false })
  assert.deepEqual(saved, [{ push: false, vibrateNudge: false }])
  assert.deepEqual(vibrate.values(), { vibrateMsg: false, vibrateNudge: false })
  assert.equal(vibrate.set('msg', false), false, '電腦的聲音開關留給原本那條路')
  assert.equal(saved.length, 1)
})

test('#3186 震動：有外殼用外殼的，沒有用瀏覽器的，0 毫秒不震', () => {
  const felt = [], nav = { vibrate: ms => felt.push(['web', ms]) }
  vibratePhone({ vibrate: ms => felt.push(['shell', ms]) }, 60, nav)
  vibratePhone(null, 300, nav)
  vibratePhone(null, 0, nav)
  vibratePhone(null, 60, {})
  assert.deepEqual(felt, [['shell', 60], ['web', 300]])
})

const brokenStore = save => ({
  patch: async () => { throw Object.assign(new Error('設定檔內容無法合併'), { code: CODE_MERGE }) },
  save,
})

test('#3186 手機偏好整份重寫完成後，開機後改過的欄位才再寫回去', async () => {
  const did = []
  const store = brokenStore(async doc => {
    await new Promise(r => setTimeout(r, 5))
    did.push(['save', doc])
  })
  const save = phonePrefsSaver({ store, base: { skin: '開機時的值' }, resave: () => did.push(['resave']) })
  await save({ vibrateMsg: true })
  assert.deepEqual(did.map(d => d[0]), ['save', 'resave'])
  assert.deepEqual(did[0][1].mobilePrefs, { vibrateMsg: true })
})

test('#3186 手機偏好整份重寫失敗：記一行，不叫補寫', async () => {
  const did = [], warned = []
  const store = brokenStore(async () => { throw new Error('寫不進去') })
  const save = phonePrefsSaver({ store, base: {}, resave: () => did.push('resave'), warn: (...a) => warned.push(a[0]) })
  await save({ vibrateMsg: true })
  assert.deepEqual(did, [])
  assert.deepEqual(warned, ['手機偏好沒存起來'])
})

test('#3186 手機偏好一般存檔成功：不用補寫整份', async () => {
  const did = []
  const save = phonePrefsSaver({ store: { patch: async () => did.push('patch'), save: async () => did.push('save') }, base: {}, resave: () => did.push('resave') })
  await save({ vibrateMsg: true })
  assert.deepEqual(did, ['patch'])
})

test('#3186 手機不放電腦的提示音、不叫右下角通知；電腦照舊', () => {
  const msg = { sound: 'msg', toast: true }, all = { msg: true, nudge: true, file: true, toast: true }
  assert.deepEqual([notifyPlan(msg, { desktopPrefs: all, status: 'online', desktop: capsAndroid.desktopToast }).sound, notifyPlan(msg, { desktopPrefs: all, status: 'online', desktop: capsAndroid.desktopToast }).toast], [null, false])
  assert.deepEqual([notifyPlan(msg, { desktopPrefs: all, status: 'online', desktop: capsDesktop.desktopToast }).sound, notifyPlan(msg, { desktopPrefs: all, status: 'online', desktop: capsDesktop.desktopToast }).toast], ['msg', true])
})

test('#3186 手機通知分頁有兩個震動開關；清單頁、舊手機頁都走同一個出口', () => {
  const keys = notifyItems({ push: capsAndroid.push, vibrate: capsAndroid.vibrate }).map(i => i.key)
  assert.deepEqual(keys, ['push', 'vibrateNudge', 'vibrateMsg'])
  const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  assert.match(read('lib/settings/settings-panel.mjs'), /notifyItems\(\{ push: caps\.push, vibrate: caps\.vibrate \}\)/)
  assert.match(read('pages/list/list.js'), /core\.on\('notify', n => phoneVibrate\.onNotice\(n, view\.value === 'chat' && paneOnly\.value !== 'list' \? ui\.active : ''\)\)/)
  assert.match(read('pages/list/list.js'), /if \(!phoneVibrate\?\.set\(value\?\.key, value\?\.on\)\) notifyPrefs\.value = notifyWith/)
  assert.match(read('pages/list/chat-open.mjs'), /notifyPlan\(n, \{ desktopPrefs: notifyPrefs\.value, status: me\.status, desktop: caps\.desktopToast \}\)/)
})
