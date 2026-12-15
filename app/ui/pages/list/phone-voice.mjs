import { normalizeVoicePrefs } from '../../lib/mobile/mobile.mjs'
import { autoSpeakPlan } from '../../lib/mobile/mobile-speak.mjs'
import { phoneVoices } from '../../parts/voice-panel.mjs'

export function createPhoneVoice({ prefs, save, read, reactive = x => x, log = () => {} }) {
  const st = reactive({ voices: null, failed: false })
  const cfg = () => normalizeVoicePrefs(prefs.value?.voice)
  const loaded = (voices, failed) => { st.voices = voices; st.failed = failed }
  return {
    cfg,
    set(patch) {
      prefs.value = { ...prefs.value, voice: normalizeVoicePrefs({ ...cfg(), ...patch }) }
      save(prefs.value)
    },
    async load() {
      loaded(null, false)
      if (typeof read?.voices !== 'function') return loaded([], true)
      try { const r = await read.voices(); loaded(phoneVoices(r?.voices), !!r?.error) } catch (e) { log(`讀聲音清單沒成功：${String(e?.message ?? e)}`); loaded([], true) }
    },
    autoSpeak: (n, { foreground = true, calling = false, now } = {}) => autoSpeakPlan(n, { cfg: cfg(), foreground, calling, ...(now === undefined ? {} : { now }) }).ok,
    view: () => ({ cfg: { ...cfg() }, enabled: true, voices: st.voices, voicesFailed: st.failed, sttReady: false, installBusy: false, note: '' }),
  }
}
