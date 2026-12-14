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

test('#2304 手機設定清單有語音類，摘要寫自動念與輸入語言', () => {
  assert.ok(MOBILE_SETTING_KEYS.includes('voice'))
  const row = mobileSettingRows({ ttsAuto: true, sttLang: 'zh' }).find(r => r.key === 'voice')
  assert.equal(row.title, '語音')
  assert.match(row.summary, /自動念：開/)
  assert.match(row.summary, /輸入語言：中文/)
})

test('#2304 手機語音頁只有自動念、聲音與固定辨識說明，電腦另有語言模型與下載，網頁沒有', () => {
  assert.deepEqual(voiceItems(capsAndroid).map(i => i.kind), ['voice', 'auto', 'fixedStt'])
  assert.deepEqual(voiceItems(capsDesktop).map(i => i.kind), ['voice', 'auto', 'sttLang', 'sttModel', 'install'])
  assert.deepEqual(voiceItems(capsWeb), [])
  assert.match(VOICE_PANEL_TEXT.phoneStt, /中文（台灣）/)
  assert.match(VOICE_PANEL_TEXT.phoneStt, /可能會經過手機廠商的服務/)
})

test('#2304 手機改自動念與聲音存回 prefs.voice，壞值退回預設', () => {
  assert.deepEqual(normalizeVoicePrefs({ tts_voice: 'v1', tts_auto: true, stt_lang: 'en' }), { tts_voice: 'v1', tts_auto: true, stt_lang: 'en' })
  assert.deepEqual(normalizeVoicePrefs({ tts_voice: 3, tts_auto: 'yes', stt_lang: 'xx' }), { tts_voice: '', tts_auto: false, stt_lang: 'zh' })
})

test('#2304 電腦與手機共用同一個語音設定元件，手機接 prefs.voice 與外殼聲音清單', () => {
  assert.match(src('lib/settings/settings-panel.mjs'), /<asn-voice-panel v-if="catKey === 'voice'"/)
  assert.match(src('lib/settings/settings-panel.mjs'), /:enabled="st\.voice\.enabled === true"/, 'enabled 未定時要停用，不能套元件預設 true')
  assert.match(src('pages/m/m.html'), /settingCat === 'voice'/)
  assert.match(src('pages/m/m.html'), /<asn-voice-panel :items="voiceList" :cfg="prefs\.voice" :voices="voiceVoices"/)
  assert.match(src('pages/m/use-peers-settings.mjs'), /readVoices\(\)/)
  assert.match(src('pages/m/use-peers-settings.mjs'), /prefs\.voice = normalizeVoicePrefs/)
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
  const m = src('pages/m/m.js')
  for (const name of ['voiceList', 'voiceLayout', 'voiceVoices', 'voiceVoicesFailed', 'setVoicePref']) {
    assert.ok(m.split(name).length >= 3, `${name} 要出現在取值與交給樣板兩份清單`)
  }
  assert.match(VOICE_PANEL_TEXT.loadingVoices, /正在讀/)
  assert.match(VOICE_PANEL_TEXT.noVoices, /沒有中文聲音/)
  assert.match(VOICE_PANEL_TEXT.voicesFailed, /讀不到/)
  assert.doesNotMatch(VOICE_PANEL_TEXT.voicesFailed, /沒有中文聲音/)
  assert.doesNotMatch(VOICE_PANEL_TEXT.noVoices, /自動念先不能改/)
  assert.match(src('pages/m/use-peers-settings.mjs'), /phoneVoices\(r\?\.voices\)/)
  assert.match(src('pages/m/use-peers-settings.mjs'), /console\.info\('\[ASN\] 讀聲音清單沒成功'/)
})

test('#2304 沒有聲音清單時自動念仍可改（開著的人關得掉），手機版面是卡片且不重複標題', () => {
  const panel = src('parts/voice-panel.mjs')
  assert.doesNotMatch(panel, /:disabled="!enabled \|\| phoneNoVoices"/, '自動念不隨聲音清單灰掉')
  assert.match(panel, /stack \? 'm-card m-form'/, '手機（stack）要用卡片與留白，跟提醒頁同一套')
  assert.match(panel, /<b v-if="!stack">/, '手機頁首已有「語音」標題，面板不再重複')
  assert.match(src('pages/m/m.html'), /:voices-failed="voiceVoicesFailed"/)
  assert.match(src('pages/m/use-peers-settings.mjs'), /voiceVoicesFailed\.value = !!r\?\.error/)
})
