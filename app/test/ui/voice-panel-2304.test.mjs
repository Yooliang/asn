import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { MOBILE_SETTING_KEYS, mobileSettingRows } from '../../ui/lib/mobile/mobile-settings.mjs'
import { voiceItems, VOICE_TEXT } from '../../ui/parts/voice-panel.mjs'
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
  assert.match(VOICE_TEXT.phoneStt, /中文（台灣）/)
})

test('#2304 手機改自動念與聲音存回 prefs.voice，壞值退回預設', () => {
  assert.deepEqual(normalizeVoicePrefs({ tts_voice: 'v1', tts_auto: true, stt_lang: 'en' }), { tts_voice: 'v1', tts_auto: true, stt_lang: 'en' })
  assert.deepEqual(normalizeVoicePrefs({ tts_voice: 3, tts_auto: 'yes', stt_lang: 'xx' }), { tts_voice: '', tts_auto: false, stt_lang: 'zh' })
})

test('#2304 電腦與手機共用同一個語音設定元件，手機接 prefs.voice 與外殼聲音清單', () => {
  assert.match(src('lib/settings/settings-panel.mjs'), /<asn-voice-panel v-if="catKey === 'voice'"/)
  assert.match(src('pages/m/m.html'), /settingCat === 'voice'/)
  assert.match(src('pages/m/m.html'), /<asn-voice-panel :items="voiceList" :cfg="prefs\.voice" :voices="voiceVoices"/)
  assert.match(src('pages/m/use-peers-settings.mjs'), /readVoices\(\)/)
  assert.match(src('pages/m/use-peers-settings.mjs'), /prefs\.voice = normalizeVoicePrefs/)
})
