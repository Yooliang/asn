import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { MOBILE_SETTING_KEYS, mobileSettingRows } from '../../ui/lib/mobile/mobile-settings.mjs'
import { phoneVoices, voiceItems, VOICE_PANEL_TEXT } from '../../ui/parts/voice-panel.mjs'
import { normalizeVoicePrefs } from '../../ui/lib/mobile/mobile.mjs'

const src = f => readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')

test('#2304 手機的語音設定在「提醒與聲音」那一列，摘要寫自動念', () => {
  const row = mobileSettingRows({ ttsAuto: true, sttLang: 'zh' }).find(r => r.key === 'notify')
  assert.ok(MOBILE_SETTING_KEYS.includes('notify'))
  assert.equal(row.title, '提醒與聲音')
  assert.match(row.summary, /自動念：開/)
})

test('#2304 手機語音頁有自動念、聲音、試聽、語音輸入語言與麥克風狀態，電腦另有模型與下載，網頁只有聲音與自動念', () => {
  assert.deepEqual(voiceItems(capsAndroid).map(i => i.kind), ['voice', 'auto', 'preview', 'sttLang', 'mic'])
  assert.deepEqual(voiceItems(capsDesktop).map(i => i.kind), ['voice', 'auto', 'sttLang', 'sttModel', 'install'])
  assert.deepEqual(voiceItems(capsWeb).map(i => i.kind), ['voice', 'auto'])
  assert.match(VOICE_PANEL_TEXT.phoneStt, /沒有自動判斷/)
  assert.match(VOICE_PANEL_TEXT.phoneStt, /可能會經過手機廠商的服務/)
  const panel = src('parts/voice-panel.mjs')
  assert.match(panel, /local\.value \? STT_LANGS : PHONE_STT_LANGS/, '手機語言選項只給中文（台灣）與英文，不假裝自動判斷')
  assert.match(panel, /has\('preview'\) && preview !== null/, '沒有接試聽的頁面不出現死按鈕')
  assert.match(panel, /micState === 'ask'/, '沒麥克風權限要寫說明')
  assert.match(panel, /micState === 'granted'/, '有麥克風權限也要寫狀態')
  assert.match(panel, /\$emit\('mic-settings'\)/, '附到系統設定開啟')
})

test('#2304 手機改自動念與聲音存回 prefs.voice，壞值退回預設', () => {
  assert.deepEqual(normalizeVoicePrefs({ tts_voice: 'v1', tts_auto: true, stt_lang: 'en' }), { tts_voice: 'v1', tts_auto: true, stt_lang: 'en' })
  assert.deepEqual(normalizeVoicePrefs({ tts_voice: 3, tts_auto: 'yes', stt_lang: 'xx' }), { tts_voice: '', tts_auto: false, stt_lang: 'zh' })
  assert.equal(normalizeVoicePrefs({ stt_lang: 'auto' }).stt_lang, 'zh', '手機不支援自動判斷，舊值退回中文，不假裝支援')
})

test('#2304 電腦與手機共用同一個語音設定元件，手機接 prefs.voice 與外殼聲音清單', () => {
  assert.match(src('lib/settings/settings-panel.mjs'), /<asn-voice-panel v-if="cat === 'notify' && st\.voice"/)
  assert.match(src('lib/settings/settings-panel.mjs'), /:enabled="st\.voice\.enabled === true"/, 'enabled 未定時要停用，不能套元件預設 true')
})

test('#2304 手機聲音只留中文、台灣優先、名稱給人看得懂', () => {
  const out = phoneVoices([
    { id: 'en-us-x-sfg', name: 'en-us-x-sfg', lang: 'en-US', quality: 400 },
    { id: 'zh-cn-x-ccc', name: 'zh-cn-x-ccc', lang: 'zh-CN', quality: 400 },
    { id: 'zh-tw-x-ctc', name: 'zh-tw-x-ctc', lang: 'zh-TW', quality: 300 },
    { id: 'zh-tw-x-tpd', name: 'zh-tw-x-tpd', lang: 'zh-TW', quality: 400, needsNet: true },
    { id: 'ja-jp-x-abc', name: 'ja-jp-x-abc', lang: 'ja-JP', quality: 400 },
    null, { name: 'zh-tw-no-id', lang: 'zh-TW' },
  ])
  assert.deepEqual(out.map(v => v.id), ['zh-tw-x-tpd', 'zh-tw-x-ctc', 'zh-cn-x-ccc'])
  assert.deepEqual(out.map(v => v.label), ['中文（台灣）聲音 1（需要網路）', '中文（台灣）聲音 2', '中文（中國）聲音 1'])
  assert.deepEqual(phoneVoices(null), [])
  assert.deepEqual(phoneVoices([{ id: 'en', lang: 'en-US' }]), [])
})

test('#2304 手機語音頁五個值有接進 m.js，讀取中、讀取失敗與沒有中文聲音分開寫', () => {
  assert.match(VOICE_PANEL_TEXT.loadingVoices, /正在讀/)
  assert.match(VOICE_PANEL_TEXT.noVoices, /沒有中文聲音/)
  assert.match(VOICE_PANEL_TEXT.voicesFailed, /讀不到/)
  assert.doesNotMatch(VOICE_PANEL_TEXT.voicesFailed, /沒有中文聲音/)
  assert.doesNotMatch(VOICE_PANEL_TEXT.noVoices, /自動念先不能改/)
})

test('#2304 沒有聲音清單時自動念仍可改（開著的人關得掉），版面走共用的段落與列、不重複頁名', () => {
  const panel = src('parts/voice-panel.mjs')
  assert.doesNotMatch(panel, /:disabled="!enabled \|\| phoneNoVoices"/, '自動念不隨聲音清單灰掉')
  assert.match(panel, /<asn-setting-section[\s\S]*<asn-setting-row/, '跟提醒段同一套段落與列')
  assert.doesNotMatch(panel, /m-card|<b\b/, '併進「提醒與聲音」後不再自己畫卡片與頁名')
})
