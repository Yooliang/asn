import { t } from '../../lib/i18n/t.mjs'
import { normalizeVoicePrefs } from '../../lib/mobile/mobile.mjs'
import { autoSpeakPlan } from '../../lib/mobile/mobile-speak.mjs'
import { phoneVoices } from '../../parts/voice-panel.mjs'

export const PREVIEW_TEXT = '你好，這是念出訊息的聲音。'
export const previewFailText = () => t('phone_voice.preview_failed')
export const micSettingsFailText = () => t('phone_voice.mic_settings_failed')

export function createPhoneVoice({ prefs, save, read, call, reactive = x => x, log = () => {} }) {
  const st = reactive({ voices: null, failed: false, mic: '', preview: false, note: '' })
  const cfg = () => normalizeVoicePrefs(prefs.value?.voice)
  const loaded = (voices, failed) => { st.voices = voices; st.failed = failed }
  let previewId = '', seq = 0
  const refreshMic = () => { st.mic = typeof call?.micState === 'function' ? call.micState() : '' }
  if (typeof read?.onEvent === 'function') read.onEvent(e => {
    if (!previewId || e?.id !== previewId) return
    if (e.t === 'read-done') { previewId = ''; st.preview = false }
    if (e.t === 'read-error') { previewId = ''; st.preview = false; st.note = previewFailText(); log(`試聽失敗：${String(e.message ?? '')}`) }
  })
  return {
    cfg,
    refreshMic,
    set(patch) {
      prefs.value = { ...prefs.value, voice: normalizeVoicePrefs({ ...cfg(), ...patch }) }
      save(prefs.value)
    },
    async load() {
      refreshMic()
      loaded(null, false)
      if (typeof read?.voices !== 'function') return loaded([], true)
      try { const r = await read.voices(); loaded(phoneVoices(r?.voices), !!r?.error) } catch (e) { log(`讀聲音清單沒成功：${String(e?.message ?? e)}`); loaded([], true) }
    },
    preview() {
      if (st.preview) {
        previewId = ''; st.preview = false
        try { read?.stop?.() } catch (e) { log(`停止試聽失敗：${String(e?.message ?? e)}`) }
        return false
      }
      if (typeof read?.speak !== 'function') { st.note = previewFailText(); return false }
      st.note = ''
      previewId = `preview:${++seq}`
      st.preview = true
      try { read.speak(previewId, PREVIEW_TEXT, cfg().tts_voice) } catch (e) { previewId = ''; st.preview = false; st.note = previewFailText(); log(`試聽失敗：${String(e?.message ?? e)}`); return false }
      return true
    },
    openMicSettings() {
      st.note = ''
      let ok = false
      try { ok = typeof call?.openMicSettings === 'function' && call.openMicSettings() === true } catch (e) { log(`打開系統設定失敗：${String(e?.message ?? e)}`) }
      if (!ok) st.note = micSettingsFailText()
      return ok
    },
    autoSpeak: (n, { foreground = true, calling = false, now } = {}) => autoSpeakPlan(n, { cfg: cfg(), foreground, calling, ...(now === undefined ? {} : { now }) }).ok,
    view: () => ({ cfg: { ...cfg() }, enabled: true, voices: st.voices, voicesFailed: st.failed, sttReady: false, installBusy: false, note: st.note, preview: st.preview, previewOff: typeof read?.speak !== 'function', micState: st.mic, micSettings: typeof call?.openMicSettings === 'function' }),
  }
}
