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
import { confirmViewer, confirmWithToken, scanFingerprint } from '../../ui/lib/mobile/mobile-confirm.mjs'
import { normalizeQr } from '../../ui/lib/device/fp-qr.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { bindShellEvents } from '../../ui/lib/mobile/shell-events.mjs'
import { createEventHub } from '../../ui/lib/core/event-hub.mjs'

// 11-26 依調查員審查定案，之後不改（#1853 會引用）
const NAMES = ['tray', 'desktopWindow', 'autostart', 'guard', 'bridge', 'localSpeech', 'readAloud', 'hostAgents', 'claudeLocalLogs', 'push', 'shellSelfUpdate', 'vibrate', 'desktopToast', 'quotaReader', 'taskManager', 'biometric', 'qrShow', 'qrScan']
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
  for (const k of ['push', 'vibrate']) {
    assert.equal(capsDesktop[k], false, `電腦 ${k}`); assert.equal(capsAndroid[k], true, `手機 ${k}`)
  }
  assert.equal(capsDesktop.readAloud, true, '電腦 readAloud'); assert.equal(capsAndroid.readAloud, true, '手機 readAloud'); assert.equal(capsWeb.readAloud, false, '網頁 readAloud')
  assert.equal(capsDesktop.shellSelfUpdate, true, '電腦 shellSelfUpdate')
  assert.equal(capsAndroid.shellSelfUpdate, false, '手機 shellSelfUpdate（由 Google Play 更新）')
  assert.equal(capsWeb.shellSelfUpdate, false, '網頁 shellSelfUpdate')
  assert.ok(Object.values(capsWeb).every(v => v === false))
})

test('入口：panel.js 拿電腦那張、m.js 拿手機那張，list.js 依跑在哪個平台挑（current-shell）', () => {
  assert.match(src('pages/panel/panel.js'), /import \{ capsDesktop \} from '\.\.\/\.\.\/shells\/caps-desktop\.mjs'/)
  assert.match(src('pages/panel/panel.js'), /export const caps = capsDesktop\b/)
  assert.match(src('pages/list/list.js'), /export \{ caps \} from '\.\.\/\.\.\/shells\/current-shell\.mjs'/)
  assert.match(jsSource('ui/pages/m/m.js'), /import \{ capsAndroid \} from '\.\.\/\.\.\/shells\/caps-android\.mjs'/)
  assert.match(jsSource('ui/pages/m/m.js'), /export const caps = capsAndroid\b/)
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
  const { 'cat.voice': _removed, ...noVoice } = CAT_NEEDS
  assert.deepEqual(missingCatNeeds(catKeys, noVoice), ['cat.voice'], '刪掉一類登記要被抓到')
  assert.deepEqual(missingCatNeeds([...catKeys, 'brandNew']), ['cat.brandNew'], 'SETTING_CATS 多一類沒登記要被抓到')
  assert.ok(!catsFor(capsDesktop, [...catKeys, 'brandNew']).includes('brandNew'), '沒登記的類別預設不放行')
  assert.ok(isRegistered('frame') && isRegistered('mode') && !isRegistered('不存在的指令'), '需求是 [] 也算登記')
})

test('手機的設定類別由 caps-android 算出來，等於 10 類（F1 之前的 8 類加 #2923 的進階設定、#2304 的語音，順序固定）', () => {
  assert.deepEqual(MOBILE_SETTING_KEYS, ['me', 'devices', 'accounts', 'advanced', 'cloud', 'look', 'notify', 'voice', 'update', 'about'])
  assert.deepEqual(catsFor(capsAndroid, catKeys), MOBILE_SETTING_KEYS)
})

test('電腦的設定類別由 caps-desktop 算出來，等於電腦的 13 類（快照）', () => {
  assert.deepEqual(catsFor(capsDesktop, catKeys), ['me', 'devices', 'accounts', 'advanced', 'cloud','look', 'notify', 'voice', 'window', 'launch', 'usage', 'update', 'about'])
  assert.deepEqual(catsFor(capsDesktop, catKeys), catKeys)
  assert.deepEqual(catsFor(capsWeb, catKeys).filter(k => settingNeeds(`cat.${k}`).length), [], '網頁沒有任何能力，需要能力的類別都不該出現')
})

// #2627：biometric／qrShow／qrScan 每個殼的值，以及值的依據（現有程式真的做得到、或真的沒有）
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

test('biometric／qrShow／qrScan 三項在三個殼的值', () => {
  assert.deepEqual([capsAndroid.biometric, capsAndroid.qrShow, capsAndroid.qrScan], [true, false, true])
  assert.deepEqual([capsDesktop.biometric, capsDesktop.qrShow, capsDesktop.qrScan], [false, true, false])
  assert.deepEqual([capsWeb.biometric, capsWeb.qrShow, capsWeb.qrScan], [false, false, false])
})

test('手機 biometric／qrScan 為 true 的依據：外殼有這幾個方法時，現有函式真的呼叫到外殼並回 ok', async () => {
  const { win, calls } = fakeWin(['confirmViewer', 'confirmWithToken', 'scanFingerprint'])
  assert.equal(await confirmViewer(win), 'ok')
  assert.equal(await confirmWithToken(FP, win), 'ok')
  assert.equal(await scanFingerprint(FP, win), 'ok')
  assert.deepEqual(calls, ['confirmViewer', 'confirmWithToken', 'scanFingerprint'])
  assert.equal(capsAndroid.biometric && capsAndroid.qrScan, true)
})

test('電腦與網頁 biometric／qrScan 為 false 的依據：沒有安卓外殼時一律 cancel，不可能通過', async () => {
  assert.equal(await confirmViewer({}), 'cancel')
  assert.equal(await confirmWithToken(FP, {}), 'cancel')
  assert.equal(await scanFingerprint(FP, {}), 'cancel')
  for (const c of [capsDesktop, capsWeb]) assert.equal(c.biometric || c.qrScan, false)
})

test('qrShow 的依據：畫 QR 的資料驗證在，只有電腦的 panel.js 用，手機 m.js 不畫 QR', () => {
  assert.ok(normalizeQr(QR21), '合規的格子要能通過驗證')
  assert.match(src('pages/panel/panel.js'), /from '\.\.\/\.\.\/lib\/device\/fp-qr\.mjs'/)
  assert.doesNotMatch(jsSource('ui/pages/m/m.js'), /fp-qr\.mjs/)
  assert.doesNotMatch(src('pages/list/list.js'), /fp-qr\.mjs/)
  assert.deepEqual([capsDesktop.qrShow, capsAndroid.qrShow, capsWeb.qrShow], [true, false, false])
})
