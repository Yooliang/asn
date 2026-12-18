import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PREVIEW_FAIL_TEXT, PREVIEW_TEXT, createPhoneVoice } from '../../ui/pages/list/phone-voice.mjs'
import { voiceItems } from '../../ui/parts/voice-panel.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
const NOW = 1_800_000_000_000
const msg = extra => ({ kind: 'msg', friend: { id: 'A' }, line: '哈囉', at: NOW - 1000, ...extra })

function rig(value, read, call) {
  const saved = [], prefs = { value }
  return { saved, prefs, voice: createPhoneVoice({ prefs, save: p => saved.push(p), read, call }) }
}

test('#2304 清單頁手機語音：改聲音與自動念存進手機自己的偏好，震動等其他偏好原樣留著', () => {
  const { voice, saved, prefs } = rig({ vibrateMsg: true, push: false })
  assert.deepEqual(voice.cfg(), { tts_voice: '', tts_auto: false, stt_lang: 'zh' })
  voice.set({ tts_auto: true })
  voice.set({ tts_voice: 'zh-TW-x-a' })
  assert.deepEqual(prefs.value, { vibrateMsg: true, push: false, voice: { tts_voice: 'zh-TW-x-a', tts_auto: true, stt_lang: 'zh' } })
  assert.equal(saved.length, 2)
  assert.deepEqual(saved.at(-1), prefs.value)
  assert.equal(voice.view().cfg.tts_auto, true)
})

test('#2304 清單頁手機語音：聲音清單走外殼，只留中文、台灣在前；讀不到或沒有外殼時標讀不到', async () => {
  const ok = rig({}, { voices: async () => ({ voices: [{ id: 'en', lang: 'en-US' }, { id: 'cn', lang: 'zh-CN' }, { id: 'tw', lang: 'zh-TW' }] }) })
  assert.equal(ok.voice.view().voices, null)
  await ok.voice.load()
  assert.deepEqual(ok.voice.view().voices.map(v => v.id), ['tw', 'cn'])
  assert.equal(ok.voice.view().voicesFailed, false)
  const err = rig({}, { voices: async () => ({ voices: [], error: '等太久' }) })
  await err.voice.load()
  assert.equal(err.voice.view().voicesFailed, true)
  const thrown = rig({}, { voices: async () => { throw new Error('壞了') } })
  await thrown.voice.load()
  assert.deepEqual([thrown.voice.view().voices, thrown.voice.view().voicesFailed], [[], true])
  const none = rig({}, undefined)
  await none.voice.load()
  assert.deepEqual([none.voice.view().voices, none.voice.view().voicesFailed], [[], true])
})

test('#2304 清單頁手機自動念看手機自己的設定：關著不念；開著只念前景、對方、新的、不在通話中', () => {
  const off = rig({})
  assert.equal(off.voice.autoSpeak(msg(), { now: NOW }), false)
  const on = rig({ voice: { tts_auto: true } })
  assert.equal(on.voice.autoSpeak(msg(), { now: NOW }), true)
  assert.equal(on.voice.autoSpeak(msg({ mine: true }), { now: NOW }), false, '自己發的')
  assert.equal(on.voice.autoSpeak(msg({ at: NOW - 10 * 60_000 }), { now: NOW }), false, '補收的歷史')
  assert.equal(on.voice.autoSpeak(msg(), { now: NOW, foreground: false }), false, 'App 在背景')
  assert.equal(on.voice.autoSpeak(msg(), { now: NOW, calling: true }), false, '通話中')
})

test('#2304 清單頁手機語音：試聽用選好的聲音念一句，再按停止，念完或失敗都回到可按', () => {
  const spoken = [], stopped = []
  let handler = null
  const read = { speak: (id, text, voiceId) => spoken.push([id, text, voiceId]), stop: () => stopped.push(1), onEvent: fn => { handler = fn; return () => {} } }
  const { voice } = rig({ voice: { tts_voice: 'zh-TW-x-a' } }, read)
  assert.equal(voice.view().preview, false)
  assert.equal(voice.preview(), true)
  assert.deepEqual(spoken, [[spoken[0][0], PREVIEW_TEXT, 'zh-TW-x-a']])
  assert.equal(voice.view().preview, true)
  handler({ t: 'read-done', id: '別人的' })
  assert.equal(voice.view().preview, true, '別人的念完事件不能停掉試聽狀態')
  assert.equal(voice.preview(), false, '再按是停止')
  assert.equal(stopped.length, 1)
  assert.equal(voice.preview(), true)
  handler({ t: 'read-error', id: spoken[1][0], message: '引擎壞了' })
  assert.equal(voice.view().preview, false)
  assert.equal(voice.view().note, PREVIEW_FAIL_TEXT)
  const none = rig({}, undefined)
  assert.equal(none.voice.view().previewOff, true)
  assert.equal(none.voice.preview(), false)
  assert.equal(none.voice.view().note, PREVIEW_FAIL_TEXT)
})

test('#2304 清單頁手機語音：麥克風權限狀態進 view，到系統設定開啟失敗要講白話', async () => {
  let mic = 'ask', opened = 0
  const call = { micState: () => mic, openMicSettings: () => { opened++; return true } }
  const { voice } = rig({}, { voices: async () => ({ voices: [] }) }, call)
  await voice.load()
  assert.equal(voice.view().micState, 'ask')
  assert.equal(voice.view().micSettings, true)
  assert.equal(voice.openMicSettings(), true)
  assert.equal(opened, 1)
  mic = 'granted'
  voice.refreshMic()
  assert.equal(voice.view().micState, 'granted', '從系統設定回來重讀')
  const stuck = rig({}, undefined, { micState: () => 'ask', openMicSettings: () => false })
  assert.equal(stuck.voice.openMicSettings(), false)
  assert.match(stuck.voice.view().note, /打不開系統設定/)
  const none = rig({}, undefined, undefined)
  await none.voice.load()
  assert.equal(none.voice.view().micState, '', '讀不到狀態就不假裝沒權限')
})

test('#2304 清單頁手機語音：語音輸入語言存進 prefs.voice，自動判斷退回中文', () => {
  const { voice, prefs } = rig({})
  voice.set({ stt_lang: 'en' })
  assert.equal(prefs.value.voice.stt_lang, 'en')
  voice.set({ stt_lang: 'auto' })
  assert.equal(prefs.value.voice.stt_lang, 'zh')
})

test('#2304 守門：清單頁在手機上的語音設定接到手機偏好，不走電腦的 voice_cfg_set', () => {
  assert.ok(voiceItems(capsAndroid).some(i => i.kind === 'voice'), '手機能力表有語音設定')
  const open = read('pages/list/chat-open.mjs'), list = read('pages/list/list.js'), sub = read('pages/list/use-devices-voice.mjs'), panel = read('lib/settings/settings-panel.mjs')
  assert.match(open, /export const phoneVoice = createPhoneVoice\(\{ prefs: phonePrefs, save: savePhonePrefs, read: phoneShell\?\.read, call: phoneShell\?\.call,/)
  assert.match(open, /lang: \(\) => phoneVoice\.cfg\(\)\.stt_lang/, '語音輸入與通話都用設定頁選的語言')
  assert.match(list, /case 'voice-preview': if \(caps\.shellVoice\) phoneVoice\.preview\(\)/)
  assert.match(list, /case 'voice-mic-settings': if \(caps\.shellVoice\) phoneVoice\.openMicSettings\(\)/)
  assert.match(panel, /@preview="act\('voice-preview'\)"/)
  assert.match(panel, /@mic-settings="act\('voice-mic-settings'\)"/)
  assert.match(panel, /:mic-state="st\.voice\.micState \|\| ''"/)
  assert.match(open, /voice: \(\) => phoneVoice\.cfg\(\)\.tts_voice/, '念的聲音和設定頁同一份')
  assert.match(open, /if \(caps\.shellVoice \? phoneVoice\.autoSpeak\(n, \{ foreground: document\.visibilityState === 'visible', calling: callBeats\.anyCall\(\) \}\) : shouldAutoSpeak\(n, voiceCfg, me\.status\)/)
  assert.match(list, /case 'voice-save': if \(caps\.shellVoice\) phoneVoice\.set\(value\); else await saveVoice\(value\)/)
  assert.match(list, /voice: caps\.shellVoice \? phoneVoice\.view\(\) :/)
  assert.match(list, /narrowSet\.panel\?\.catKey === 'notify'[^\n]*phoneVoice\.load\(\)/, '打開「提醒與聲音」才讀聲音清單')
  assert.match(sub, /ttsAuto: \(caps\.shellVoice \? phoneVoice\.cfg\(\) : voiceCfg\)\.tts_auto/)
  assert.match(panel, /:voices-failed="st\.voice\.voicesFailed === true"/)
  assert.equal(list.split('phonePrefsSaver(').length - 1, 0, '手機偏好的存檔只建一份（在 chat-open）')
  assert.equal(open.split('phonePrefsSaver(').length - 1, 1)
})
