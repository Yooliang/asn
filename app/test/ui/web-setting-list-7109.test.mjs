import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createNarrowFourth, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { narrowNormalizePage, narrowSettingRows, wideSettingCats } from '../../ui/lib/roster/narrow-settings.mjs'
import { SETTING_KEYS, catSummary } from '../../ui/lib/settings/settings-cats.mjs'
import { notifyFromSaved } from '../../ui/lib/settings/prefs.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const NOW = { accountCount: 0, skin: 'aero', frame: 'custom', mode: 'merged', dpMode: 'left', toolbar: 'top', bubble: 'none', tabDim: 'device', groupDim: 'activity', sortBy: 'last', notify: notifyFromSaved(null), ttsAuto: false }
const summary = (key, caps, more = {}) => catSummary(key, { ...NOW, ...more }, { caps })

test('#7109 網頁版設定清單沒有「視窗與系統匣」，寬窄都一樣，直接指定也打不開；其他類別都在', () => {
  const want = SETTING_KEYS.filter(k => k !== 'window')
  assert.deepEqual(wideSettingCats({ phone: false, caps: capsWeb }).map(c => c.key), want)
  assert.deepEqual(narrowSettingRows(() => '', { phone: false, caps: capsWeb }).map(r => r.key), want)
  assert.equal(narrowNormalizePage({ kind: 'setting', cat: 'window' }, { caps: capsWeb }), null)
})

test('#7109 網頁窄版的第四格打不開「視窗與系統匣」，其他類別照開；電腦版打得開', () => {
  const opened = (caps, cat) => {
    const history = { state: null, length: 1, pushState(s) { this.state = s }, replaceState(s) { this.state = s }, go() {} }
    const st = narrowFourthState()
    createNarrowFourth({ history, st, isNarrow: () => true, column: () => 'list', showList: () => {}, caps }).open({ kind: 'setting', cat })
    return st.fourth?.page?.cat ?? null
  }
  assert.equal(opened(capsWeb, 'window'), null)
  assert.equal(opened(capsWeb, 'look'), 'look')
  assert.equal(opened(capsDesktop, 'window'), 'window')
  assert.match(jsSource('ui/pages/list/core-roster.mjs'), /createNarrowFourth\(\{[^}]*(?:\}[^}]*)?\n  caps,\n\}\)/)
})

test('#7109 電腦版十二類都在、手機照舊沒有「視窗與系統匣」', () => {
  assert.deepEqual(wideSettingCats({ phone: false, caps: capsDesktop }).map(c => c.key), SETTING_KEYS)
  assert.ok(!wideSettingCats({ phone: true, caps: capsAndroid }).some(c => c.key === 'window'))
})

test('#7109 網頁版摘要：帳號不說「還沒有加入過帳號」，外觀不列視窗外框與視窗模式，提醒不列右下角通知', () => {
  assert.equal(summary('accounts', capsWeb), '各家 AI 的帳號與額度')
  assert.doesNotMatch(summary('look', capsWeb), /自訂|整合/)
  assert.match(summary('look', capsWeb), /頭像左/)
  assert.equal(summary('notify', capsWeb), '通知聲音、震動聲音、收到檔案聲音、自動念：關')
  assert.equal(summary('notify', capsWeb, { browserNotifyOn: true }), '通知聲音、震動聲音、收到檔案聲音、瀏覽器通知、自動念：關')
})

test('#7109 電腦版摘要照舊', () => {
  assert.equal(summary('accounts', capsDesktop), '還沒有加入過帳號')
  assert.match(summary('look', capsDesktop), /自訂（Aero 風）、整合/)
  assert.match(summary('notify', capsDesktop), /^右下角通知、通知聲音/)
})

test('#7109 名單頁把平台能力表交給設定清單與摘要', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /wideSettingCats\(\{ phone: isPhone, caps \}\)/)
  assert.match(jsSource('ui/pages/list/use-devices-voice.mjs'), /mobile: isPhone, caps[,\s}]/)
})
