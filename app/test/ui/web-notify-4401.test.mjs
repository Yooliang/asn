import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BROWSER_NOTIFY_KEY, BROWSER_NOTIFY_TEXT, browserNotifyView, createBrowserNotify, pageAway, permissionOf, readBrowserNotify, setBrowserNotify, showBrowserNotify } from '../../ui/lib/notice/browser-notify.mjs'
import { notifyPlan } from '../../ui/lib/notice/notify-plan.mjs'
import { notifyFromSaved, unreadTitle } from '../../ui/lib/settings/prefs.mjs'
import { LOCAL_KEYS } from '../../ui/lib/settings/local-prefs.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const read = rel => fs.readFileSync(path.join(ui, rel), 'utf8')

const memStore = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), map: m } }
const fakeNotification = (permission, answer = permission) => {
  const made = []
  const N = function (title, opts) { this.title = title; this.opts = opts; this.closed = false; this.close = () => { this.closed = true }; made.push(this) }
  N.permission = permission
  N.asked = 0
  N.requestPermission = async () => { N.asked++; N.permission = answer; return answer }
  N.made = made
  return N
}

const msg = { kind: 'msg', sound: 'msg', toast: true, friend: { id: 'A', nick: '甲' }, line: '晚上開會' }
const plan = (n, opts) => notifyPlan(n, { caps: capsWeb, notifyPrefs: notifyFromSaved({}), ...opts })

test('#4401 瀏覽器通知：開關存在這台瀏覽器的 asnBrowserNotify，登記在本機偏好允許清單', () => {
  assert.ok(LOCAL_KEYS.includes(BROWSER_NOTIFY_KEY))
  const s = memStore()
  assert.equal(readBrowserNotify(s), false, '沒存過就是關')
  s.setItem(BROWSER_NOTIFY_KEY, '1')
  assert.equal(readBrowserNotify(s), true)
  s.setItem(BROWSER_NOTIFY_KEY, 'true')
  assert.equal(readBrowserNotify(s), false, '只有 1 算開')
})

test('#4401 瀏覽器通知：打開時先問瀏覽器，允許才存成開；拒絕存成關並寫原因；不支援時不問', async () => {
  const s1 = memStore(); const yes = fakeNotification('default', 'granted')
  assert.deepEqual(await setBrowserNotify(true, { N: yes, storage: s1 }), { on: true, note: '' })
  assert.equal(yes.asked, 1); assert.equal(s1.map.get(BROWSER_NOTIFY_KEY), '1')
  const s2 = memStore(); const no = fakeNotification('default', 'denied')
  assert.deepEqual(await setBrowserNotify(true, { N: no, storage: s2 }), { on: false, note: BROWSER_NOTIFY_TEXT.denied })
  assert.equal(s2.map.get(BROWSER_NOTIFY_KEY), '0')
  const s3 = memStore(); const already = fakeNotification('granted')
  assert.deepEqual(await setBrowserNotify(true, { N: already, storage: s3 }), { on: true, note: '' })
  assert.equal(already.asked, 0, '已經允許過就不再問')
  const s4 = memStore()
  assert.deepEqual(await setBrowserNotify(true, { N: undefined, storage: s4 }), { on: false, note: BROWSER_NOTIFY_TEXT.unsupported })
  assert.equal(s4.map.get(BROWSER_NOTIFY_KEY), '0')
  const s5 = memStore(); s5.setItem(BROWSER_NOTIFY_KEY, '1'); const off = fakeNotification('granted')
  assert.deepEqual(await setBrowserNotify(false, { N: off, storage: s5 }), { on: false, note: '' })
  assert.equal(off.asked, 0); assert.equal(s5.map.get(BROWSER_NOTIFY_KEY), '0')
})

test('#4401 瀏覽器通知：問權限的視窗被直接關掉（仍是未決定）時存成關，寫「再按一次會再問」，不寫被擋下', async () => {
  const s = memStore(); const closed = fakeNotification('default', 'default')
  assert.deepEqual(await setBrowserNotify(true, { N: closed, storage: s }), { on: false, note: BROWSER_NOTIFY_TEXT.dismissed })
  assert.equal(s.map.get(BROWSER_NOTIFY_KEY), '0')
  assert.notEqual(BROWSER_NOTIFY_TEXT.dismissed, BROWSER_NOTIFY_TEXT.denied)
  assert.deepEqual(await setBrowserNotify(true, { N: closed, storage: s }), { on: false, note: BROWSER_NOTIFY_TEXT.dismissed })
  assert.equal(closed.asked, 2, '再按一次真的會再問')
})

test('#4401 沒在看這個頁面：分頁在背景，或分頁在前面但視窗沒有焦點（被別的程式蓋住）都算；看得到又有焦點才不算', () => {
  assert.equal(pageAway({ visibilityState: 'hidden', hasFocus: () => true }), true)
  assert.equal(pageAway({ visibilityState: 'visible', hasFocus: () => false }), true)
  assert.equal(pageAway({ visibilityState: 'visible', hasFocus: () => true }), false)
  assert.equal(pageAway({ visibilityState: 'visible' }), false, '沒有 hasFocus 時只看分頁')
  assert.equal(pageAway(undefined), false)
})

test('#4401 瀏覽器通知：設定頁的開關只在「自己打開過且瀏覽器現在仍允許」時是開；之後在瀏覽器收回權限，開關變關並寫原因', () => {
  assert.deepEqual(browserNotifyView(true, fakeNotification('granted')), { checked: true, note: '' })
  assert.deepEqual(browserNotifyView(false, fakeNotification('granted')), { checked: false, note: '' })
  assert.deepEqual(browserNotifyView(true, fakeNotification('denied')), { checked: false, note: BROWSER_NOTIFY_TEXT.denied })
  assert.deepEqual(browserNotifyView(true, undefined), { checked: false, note: BROWSER_NOTIFY_TEXT.unsupported })
  assert.equal(permissionOf(fakeNotification('weird')), 'default')
})

test('#4401 瀏覽器通知：問權限時出錯，記一行 log、開關存成關、畫面寫原因', async () => {
  const logs = []
  const N = fakeNotification('default'); N.requestPermission = async () => { throw new Error('boom') }
  const s = memStore()
  const bn = createBrowserNotify({ N: () => N, storage: s, log: m => logs.push(m) })
  await bn.set(true)
  assert.equal(logs.length, 1); assert.match(logs[0], /boom/)
  assert.deepEqual(bn.view(), { checked: false, note: BROWSER_NOTIFY_TEXT.failed })
  assert.equal(bn.isOn(), false)
  assert.equal(s.map.get(BROWSER_NOTIFY_KEY), '0', '存檔也寫成關，重新整理後不會又變開')
  N.permission = 'granted'
  assert.equal(createBrowserNotify({ N: () => N, storage: s }).isOn(), false)
})

test('#4401 瀏覽器不准直接建通知（例如手機上的 Chrome 丟 Illegal constructor）：記一行 log、不丟出去、開關改關並寫不支援', () => {
  const logs = []
  const N = fakeNotification('granted')
  const Bad = function () { throw new TypeError('Illegal constructor') }
  Bad.permission = 'granted'; Bad.requestPermission = N.requestPermission
  assert.equal(showBrowserNotify({ id: 'A', nick: '甲', line: 'x' }, { N: Bad, log: m => logs.push(m) }), null)
  assert.equal(logs.length, 1); assert.match(logs[0], /Illegal constructor/)
  const s = memStore(); s.setItem(BROWSER_NOTIFY_KEY, '1')
  const bn = createBrowserNotify({ N: () => Bad, storage: s, log: m => logs.push(m) })
  assert.equal(bn.isOn(), true)
  assert.equal(bn.show({ id: 'A', nick: '甲', line: 'x' }), null)
  assert.equal(logs.length, 2)
  assert.equal(bn.isOn(), false); assert.equal(s.map.get(BROWSER_NOTIFY_KEY), '0')
  assert.deepEqual(bn.view(), { checked: false, note: BROWSER_NOTIFY_TEXT.unsupported })
  const ok = createBrowserNotify({ N: () => N, storage: memStore() })
  assert.equal(ok.show({ id: 'A', nick: '甲', line: 'x' }), null, '開關關著不畫')
})

test('#4401 瀏覽器通知：createBrowserNotify 讀存檔起步，isOn 還要看瀏覽器現在允不允許', async () => {
  const s = memStore(); s.setItem(BROWSER_NOTIFY_KEY, '1')
  const N = fakeNotification('granted')
  const bn = createBrowserNotify({ N: () => N, storage: s })
  assert.equal(bn.isOn(), true)
  N.permission = 'denied'
  assert.equal(bn.isOn(), false)
  assert.deepEqual(bn.view(), { checked: false, note: BROWSER_NOTIFY_TEXT.denied })
})

test('#4401 createBrowserNotify 的 show 把「點了打開哪位的對話」交給畫通知的那一支', () => {
  const s = memStore(); s.setItem(BROWSER_NOTIFY_KEY, '1')
  const N = fakeNotification('granted')
  const opened = []
  const note = createBrowserNotify({ N: () => N, storage: s }).show({ id: 'C', nick: '丙', line: '嗨' }, { open: id => opened.push(id) })
  note.onclick()
  assert.deepEqual(opened, ['C'])
})

test('#4401 畫出通知：標題是夥伴名、內文是那行字、同一位用同一個 tag；點了回到分頁、打開那位夥伴的對話並收掉；沒允許就不畫', () => {
  const N = fakeNotification('granted')
  let focused = 0
  const opened = []
  const note = showBrowserNotify({ id: 'A', nick: '甲', line: '晚上開會' }, { N, focus: () => { focused++ }, open: id => opened.push(id) })
  assert.equal(note.title, '甲'); assert.deepEqual(note.opts, { body: '晚上開會', tag: 'asn-A', renotify: true })
  note.onclick()
  assert.equal(focused, 1); assert.equal(note.closed, true); assert.deepEqual(opened, ['A'])
  const logs = []
  const bad = showBrowserNotify({ id: 'B', nick: '乙', line: 'x' }, { N, focus: () => {}, open: () => { throw new Error('沒有這位') }, log: m => logs.push(m) })
  bad.onclick()
  assert.equal(bad.closed, true, '打不開對話也照樣收掉通知')
  assert.equal(logs.length, 1); assert.match(logs[0], /沒有這位/)
  assert.equal(showBrowserNotify({ id: 'B', nick: '', line: '' }, { N }).title, BROWSER_NOTIFY_TEXT.fallbackTitle)
  assert.equal(showBrowserNotify({ id: 'A', nick: '甲', line: 'x' }, { N: fakeNotification('denied') }), null)
  assert.equal(showBrowserNotify(null, { N }), null)
})

test('#4401 點瀏覽器通知：開對話是非同步、之後才失敗，也記一行 log', async () => {
  const N = fakeNotification('granted')
  const logs = []
  const note = showBrowserNotify({ id: 'D', nick: '丁', line: 'x' }, { N, focus: () => {}, open: async () => { throw new Error('對話開不起來') }, log: m => logs.push(m) })
  note.onclick()
  await new Promise(r => setTimeout(r, 0))
  assert.equal(note.closed, true)
  assert.equal(logs.length, 1); assert.match(logs[0], /對話開不起來/)
})

test('#4401 來信提醒規則：瀏覽器通知走 notifyPlan，只在網頁、開關開、分頁在背景、是訊息或震動時才跳', () => {
  assert.deepEqual(plan(msg, { browserOn: true, tabHidden: true }).browser, { id: 'A', nick: '甲', line: '晚上開會', status: undefined, hue: undefined })
  assert.equal(plan({ ...msg, kind: 'nudge', sound: 'nudge' }, { browserOn: true, tabHidden: true }).browser?.id, 'A')
  assert.equal(plan(msg, { browserOn: true, tabHidden: false }).browser, null, '正在看這個分頁就不跳')
  assert.equal(plan(msg, { browserOn: false, tabHidden: true }).browser, null, '開關關著不跳')
  assert.equal(plan({ ...msg, kind: 'context' }, { browserOn: true, tabHidden: true }).browser, null, '不是訊息或震動不跳')
  assert.equal(plan({ ...msg, friend: null }, { browserOn: true, tabHidden: true }).browser, null)
  assert.equal(plan(msg, {}).browser, null, '沒傳就當關著、分頁在前面')
  for (const caps of [capsDesktop, capsAndroid]) assert.equal(notifyPlan(msg, { caps, notifyPrefs: notifyFromSaved({}), browserOn: true, tabHidden: true }).browser, null)
  assert.equal(notifyPlan(msg, { caps: { ...capsWeb, browserNotify: false }, notifyPrefs: notifyFromSaved({}), browserOn: true, tabHidden: true }).browser, null, '能力表關掉瀏覽器通知就不跳')
})

test('#4401 提示音在網頁可關：通知聲音關了就不響，開著才響', () => {
  assert.equal(plan(msg, {}).sound, 'msg')
  assert.equal(notifyPlan(msg, { caps: capsWeb, notifyPrefs: { ...notifyFromSaved({}), msg: false } }).sound, null)
  assert.equal(notifyPlan(msg, { caps: { ...capsWeb, notifySound: false }, notifyPrefs: notifyFromSaved({}) }).sound, null, '能力表關掉提示音就不響')
})

test('#4401 分頁標題顯示未讀數：沒有未讀照原標題，超過 99 寫 99+', () => {
  const base = 'Agent Sync Network Messenger (0.4.0)'
  assert.equal(unreadTitle(base, 0), base)
  assert.equal(unreadTitle(base, 3), `(3) ${base}`)
  assert.equal(unreadTitle(base, 99), `(99) ${base}`)
  assert.equal(unreadTitle(base, 120), `(99+) ${base}`)
  assert.equal(unreadTitle(base, -1), base)
  assert.equal(unreadTitle(base, undefined), base)
})

test('#4401 接線：沒有系統匣的殼把未讀數寫在分頁標題，有系統匣的照舊寫系統匣；來信時帶開關與分頁是否在背景，跳通知只走 showBrowserNotify', () => {
  const src = read('pages/list/chat-open.mjs')
  assert.ok(src.includes("if (caps.tray) void trayApi.setUnread(n).catch(() => {}); else document.title = unreadTitle(tabTitleBase, n)"))
  assert.ok(src.includes('browserOn: browserNotify.isOn(), tabHidden: pageAway(document), seenElsewhere: lookedAtElsewhere(n.friend?.id) })'))
  assert.ok(src.includes('if (plan.browser) browserNotify.show(plan.browser, { open: id => openChat(id) })'))
  assert.ok(read('pages/list/startup-prefs.mjs').includes('document.title = tabTitleBase'))
  const list = read('pages/list/list.js')
  assert.ok(list.includes('browserNotify: caps.browserNotify ? browserNotify.view() : null'))
  assert.ok(list.includes("case 'browser-notify': await browserNotify.set(value === true); break"))
  assert.ok(read('lib/settings/settings-panel.mjs').includes('notifyItems(caps)'), '電腦與網頁的提醒項目看注入的能力表，不寫死電腦表')
})

test('#4401 唯一出口：前端只有 browser-notify.mjs 碰瀏覽器的 Notification', () => {
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === 'vendor' ? [] : walk(path.join(dir, e.name))) : [path.join(dir, e.name)]))
  const hits = walk(ui).filter(f => /\.(?:mjs|js|html)$/.test(f) && /\bNotification\b/.test(fs.readFileSync(f, 'utf8'))).map(f => path.relative(ui, f).split(path.sep).join('/'))
  assert.deepEqual(hits, ['lib/notice/browser-notify.mjs'])
})

test('#8466 瀏覽器通知的說明寫清楚只有一對一會跳：設定頁和網頁版使用說明都一樣', () => {
  const guide = fs.readFileSync(new URL('../../../docs/網頁版使用說明.md', import.meta.url), 'utf8')
  for (const text of [BROWSER_NOTIFY_TEXT.help, guide]) {
    assert.match(text, /一對一的新訊息會跳/)
    assert.match(text, /群組的不會/)
  }
})
