// 平台能力表（#1763 F1）：三張表的鍵一致、能力名稱快照、入口拿到的表、needs 只用表裡有的能力、
// 手機與電腦的設定類別由能力算出來（快照，等於 F1 之前手寫的清單）。純邏輯，不開視窗。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { CAT_NEEDS, ITEM_NEEDS, catsFor, isRegistered, missingCatNeeds, settingNeeds } from '../../ui/lib/settings/setting-needs.mjs'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'
import { MOBILE_SETTING_KEYS } from '../../ui/lib/mobile/mobile-settings.mjs'
import { confirmViewer, confirmWithToken } from '../../ui/lib/mobile/mobile-confirm.mjs'
import { normalizeQr } from '../../ui/lib/device/fp-qr.mjs'
import { bindShellEvents } from '../../ui/lib/mobile/shell-events.mjs'
import { createEventHub } from '../../ui/lib/core/event-hub.mjs'

const NAMES = ['tray', 'desktopWindow', 'autostart', 'guard', 'bridge', 'localSpeech', 'readAloud', 'hostAgents', 'claudeLocalLogs', 'push', 'shellSelfUpdate', 'vibrate', 'desktopToast', 'quotaReader', 'taskManager', 'biometric', 'qrShow', 'shellVoice', 'storeUpdate', 'touchKeyboard', 'perfTrace', 'notifySound', 'browserNotify', 'knownPeers', 'accountRoster', 'cloudAdd']
const catKeys = SETTING_CATS.map(c => c.key)
const src = f => readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')

test('三張表的鍵完全一樣，值都是 true／false，而且表已凍結', () => {
  for (const [n, t] of [['電腦', capsDesktop], ['手機', capsAndroid], ['網頁', capsWeb]]) {
    assert.deepEqual(Object.keys(t), Object.keys(capsDesktop), `${n}那張的鍵跟電腦不一樣`)
    assert.ok(Object.isFrozen(t), `${n}那張沒有凍結`)
    for (const [k, v] of Object.entries(t)) assert.equal(typeof v, 'boolean', `${n}.${k} 不是 true／false`)
  }
})

test('能力名稱快照：能力名稱定了不能改，#1853 會引用', () => {
  assert.deepEqual(Object.keys(capsDesktop), NAMES, '能力名稱定了不能改，#1853 會引用')
})

test('電腦與手機的能力互補（這幾個本來就一邊有一邊沒有）；外殼自己更新電腦與手機都有、網頁沒有；網頁其餘全部沒有', () => {
  for (const k of ['tray', 'desktopWindow', 'autostart', 'guard', 'bridge', 'localSpeech', 'hostAgents', 'claudeLocalLogs', 'desktopToast', 'quotaReader', 'taskManager']) {
    assert.equal(capsDesktop[k], true, `電腦 ${k}`); assert.equal(capsAndroid[k], false, `手機 ${k}`)
  }
  for (const k of ['push', 'vibrate', 'shellVoice', 'storeUpdate', 'touchKeyboard', 'perfTrace']) {
    assert.equal(capsDesktop[k], false, `電腦 ${k}`); assert.equal(capsAndroid[k], true, `手機 ${k}`)
  }
  assert.equal(capsDesktop.readAloud, true, '電腦 readAloud'); assert.equal(capsAndroid.readAloud, true, '手機 readAloud'); assert.equal(capsWeb.readAloud, true, '網頁 readAloud（念出走後台的 tts）')
  assert.equal(capsDesktop.shellSelfUpdate, true, '電腦 shellSelfUpdate')
  assert.equal(capsAndroid.shellSelfUpdate, false, '手機 shellSelfUpdate（由 Google Play 更新）')
  assert.equal(capsWeb.shellSelfUpdate, false, '網頁 shellSelfUpdate')
  for (const k of ['knownPeers', 'accountRoster', 'cloudAdd']) assert.deepEqual([capsDesktop[k], capsAndroid[k], capsWeb[k]], [true, true, false], k)
  assert.deepEqual(Object.entries(capsWeb).filter(([, v]) => v).map(([k]) => k), ['readAloud', 'notifySound', 'browserNotify'])
  assert.deepEqual([capsDesktop.notifySound, capsDesktop.browserNotify, capsAndroid.notifySound, capsAndroid.browserNotify], [true, false, false, false])
})

test('入口：panel.js 拿電腦那張、m.js 拿手機那張，list.js 依跑在哪個平台挑（current-shell）', () => {
  assert.match(src('pages/panel/panel.js'), /import \{ capsDesktop \} from '\.\.\/\.\.\/shells\/caps-desktop\.mjs'/)
  assert.match(src('pages/panel/panel.js'), /export const caps = capsDesktop\b/)
  assert.match(src('pages/list/list.js'), /export \{ caps \} from '\.\.\/\.\.\/shells\/current-shell\.mjs'/)
})

test('needs 裡出現的每個能力名稱都在表裡；類別層每一類都有登記', () => {
  for (const [token, needs] of [...Object.entries(CAT_NEEDS), ...Object.entries(ITEM_NEEDS)]) {
    for (const n of needs) assert.ok(n in capsDesktop, `${token} 需要的「${n}」不在能力表裡`)
  }
  assert.deepEqual(Object.keys(CAT_NEEDS), catKeys.map(k => `cat.${k}`), '類別層要跟 SETTING_CATS 同一組、同順序')
  assert.deepEqual(settingNeeds('cat.window'), ['tray', 'desktopWindow'])
  for (const t of ['dpMode', 'toolbar', 'bubble', 'tabDim', 'groupDim']) assert.deepEqual(settingNeeds(t), [], `${t} 是設計選擇，不放進能力表`)
  assert.deepEqual(settingNeeds('mode'), ['desktopWindow'])
  assert.deepEqual(settingNeeds('不存在的指令'), [])
})

test('沒登記就紅：SETTING_CATS 每一類都要在類別需求表明確出現；沒登記的類別不放行', () => {
  assert.deepEqual(missingCatNeeds(catKeys), [])
  const { 'cat.notify': _removed, ...noNotify } = CAT_NEEDS
  assert.deepEqual(missingCatNeeds(catKeys, noNotify), ['cat.notify'], '刪掉一類登記要被抓到')
  assert.deepEqual(missingCatNeeds([...catKeys, 'brandNew']), ['cat.brandNew'], 'SETTING_CATS 多一類沒登記要被抓到')
  assert.ok(!catsFor(capsDesktop, [...catKeys, 'brandNew']).includes('brandNew'), '沒登記的類別預設不放行')
  assert.ok(isRegistered('frame') && isRegistered('mode') && !isRegistered('不存在的指令'), '需求是 [] 也算登記')
})

test('手機的設定類別由 caps-android 算出來，等於 11 類（F1 之前的 7 類加 #2923 的進階設定、#5998 的安全性、#5961 的協作與 #4568 的通知設定，順序固定；語音併在提醒與聲音）', () => {
  assert.deepEqual(MOBILE_SETTING_KEYS, ['me', 'devices', 'accounts', 'advanced', 'security', 'collab', 'look', 'notify', 'notices', 'update', 'about'])
  assert.deepEqual(catsFor(capsAndroid, catKeys), MOBILE_SETTING_KEYS)
})

test('電腦的設定類別由 caps-desktop 算出來，等於電腦的 12 類（快照；#5998 拿掉啟動設定、#5961 加協作）', () => {
  assert.deepEqual(catsFor(capsDesktop, catKeys), ['me', 'devices', 'accounts', 'advanced', 'security', 'collab', 'look', 'notify', 'notices', 'window', 'update', 'about'])
  assert.deepEqual(catsFor(capsDesktop, catKeys), catKeys)
  assert.deepEqual(catsFor(capsWeb, catKeys).filter(k => settingNeeds(`cat.${k}`).length), [], '網頁已打開的三項能力都不被任何設定類別需要，需要能力的類別在網頁不該出現')
})

test('網頁能力表已打開的只有念出、提示音、瀏覽器通知三項（#8959）：多開或關掉任一項都要改這支並說明', () => {
  assert.deepEqual(Object.keys(capsWeb).filter(k => capsWeb[k] === true), ['readAloud', 'notifySound', 'browserNotify'])
})

const FP = 'a'.repeat(64)
const fakeWin = (methods) => {
  const calls = []
  const bridge = {}
  const win = { AsnAndroid: bridge }
  bindShellEvents(win, createEventHub())
  for (const m of methods) bridge[m] = (id) => { calls.push(m); win.__asnConfirmViewer(id, 'ok') }
  return { win, calls }
}
const QR21 = { size: 21, rows: Array.from({ length: 21 }, () => '0'.repeat(21)) }

test('biometric／qrShow 在三個殼的值；手機沒有掃 QR Code 這一項', () => {
  assert.deepEqual([capsAndroid.biometric, capsAndroid.qrShow], [true, false])
  assert.deepEqual([capsDesktop.biometric, capsDesktop.qrShow], [false, true])
  assert.deepEqual([capsWeb.biometric, capsWeb.qrShow], [false, false])
  for (const c of [capsAndroid, capsDesktop, capsWeb]) assert.equal('qrScan' in c, false)
})

test('手機 biometric 為 true 的依據：外殼有這幾個方法時，現有函式真的呼叫到外殼並回 ok', async () => {
  const { win, calls } = fakeWin(['confirmViewer', 'confirmWithToken'])
  assert.equal(await confirmViewer(win), 'ok')
  assert.equal(await confirmWithToken(FP, win), 'ok')
  assert.deepEqual(calls, ['confirmViewer', 'confirmWithToken'])
  assert.equal(capsAndroid.biometric, true)
})

test('電腦與網頁 biometric 為 false 的依據：沒有安卓外殼時一律 cancel，不可能通過', async () => {
  assert.equal(await confirmViewer({}), 'cancel')
  assert.equal(await confirmWithToken(FP, {}), 'cancel')
  for (const c of [capsDesktop, capsWeb]) assert.equal(c.biometric, false)
})

test('qrShow 的依據：畫 QR 的資料驗證在，只有電腦的 panel.js 用，手機 m.js 不畫 QR', () => {
  assert.ok(normalizeQr(QR21), '合規的格子要能通過驗證')
  assert.match(src('pages/panel/panel.js'), /from '\.\.\/\.\.\/lib\/device\/fp-qr\.mjs'/)
  assert.doesNotMatch(src('pages/list/list.js'), /fp-qr\.mjs/)
  assert.deepEqual([capsDesktop.qrShow, capsAndroid.qrShow, capsWeb.qrShow], [true, false, false])
})

test('#4381 三個新能力跟相近的那個分開：語音交給外殼不是本機語音、商店更新不是外殼自己更新、觸控鍵盤只管 Enter', async () => {
  const { narrowChatPaneProps } = await import('../../ui/lib/roster/narrow-chat-view.mjs')
  const pair = (a, b) => [capsDesktop, capsAndroid, capsWeb].map(c => [c[a], c[b]])
  assert.deepEqual(pair('localSpeech', 'shellVoice'), [[true, false], [false, true], [false, false]], 'localSpeech 是這台電腦自己跑語音；shellVoice 是念出、聽寫、通話交給手機外殼')
  assert.deepEqual(pair('shellSelfUpdate', 'storeUpdate'), [[true, false], [false, true], [false, false]], 'shellSelfUpdate 是外殼自己下載安裝；storeUpdate 是只帶人去商店頁更新')
  assert.deepEqual({ ...narrowChatPaneProps({ touchKeyboard: true }) }, { ...narrowChatPaneProps(), enterSends: false }, 'touchKeyboard 只讓 Enter 換行，不動別的參數')
  const shake = src('pages/list/use-narrow-chat.mjs').match(/const shakeFor = id => \{[\s\S]*?\n  \}/)
  assert.ok(shake, '找不到 shakeFor，對話抖一下改名了要跟著改這支')
  assert.doesNotMatch(shake[0], /touchKeyboard/, '對話抖一下跟鍵盤無關，不掛在 touchKeyboard 底下')
})
