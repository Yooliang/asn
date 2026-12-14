import { AUTO_CHOICES, AUTO_LABEL, STT_LANGS, STT_LANG_LABEL, STT_MODELS, STT_MODEL_LABEL } from '../lib/voice/voice-prefs.mjs'
import { useLayout } from './layout.mjs'

export const VOICE_LAYOUTS = Object.freeze(['split', 'stack'])
export const VOICE_TEXT = Object.freeze({
  title: '語音',
  voice: '念出訊息的聲音',
  auto: '收到新訊息自動念',
  sttLang: '語音輸入的語言',
  sttModel: '語音辨識模型',
  install: '下載語音辨識',
  def: '預設',
  disabled: '念出訊息要由維護者在後台啟用；對話裡每則對方的訊息旁有喇叭鈕，啟用後才念得出聲。',
  desktopNote: '念出訊息時，那則訊息的文字會經 ASN 送到語音代理合成（微軟 Edge 的非公開介面，僅個人用）。語音輸入則完全在這台電腦上辨識。',
  phoneStt: '語音輸入用這支手機系統的中文（台灣）辨識，沒有語言與模型可以選。',
  noVoices: '這支手機目前沒有可選的聲音，先用系統預設的聲音念。',
})

export function voiceItems(caps) {
  if (caps?.readAloud !== true) return []
  const out = [
    { kind: 'voice', key: 'tts_voice', label: VOICE_TEXT.voice, token: caps.localSpeech === true ? 'voice-save' : 'prefs.voice' },
    { kind: 'auto', key: 'tts_auto', label: VOICE_TEXT.auto, token: caps.localSpeech === true ? 'voice-save' : 'prefs.voice' },
  ]
  if (caps.localSpeech === true) {
    out.push({ kind: 'sttLang', key: 'stt_lang', label: VOICE_TEXT.sttLang, token: 'voice-save' })
    out.push({ kind: 'sttModel', key: 'stt_model', label: VOICE_TEXT.sttModel, token: 'voice-save' })
    out.push({ kind: 'install', key: 'install', label: VOICE_TEXT.install, token: 'voice-install' })
  } else {
    out.push({ kind: 'fixedStt', key: 'stt_fixed', label: VOICE_TEXT.phoneStt, token: 'prefs.voice' })
  }
  return out
}

export const AsnVoicePanel = {
  name: 'AsnVoicePanel',
  props: {
    items: { type: Array, default: () => [] },
    cfg: { type: Object, default: () => ({}) },
    voices: { type: Array, default: () => [] },
    enabled: { type: Boolean, default: true },
    note: { type: String, default: '' },
    installBusy: { type: Boolean, default: false },
    sttReady: { type: Boolean, default: false },
    layout: { type: String, default: 'split' },
  },
  emits: ['save', 'install'],
  setup(props) {
    const { computed } = globalThis.Vue
    const { stack, lay } = useLayout(props)
    const has = kind => props.items.some(i => i.kind === kind)
    const local = computed(() => has('install'))
    return { stack, lay, has, local, AUTO_CHOICES, AUTO_LABEL, STT_LANGS, STT_LANG_LABEL, STT_MODELS, STT_MODEL_LABEL, VOICE_TEXT }
  },
  template: `<div class="voice-set asn-voice" :class="lay">
    <b>{{ VOICE_TEXT.title }}</b>
    <label v-if="has('voice')">{{ VOICE_TEXT.voice }}
      <select class="set-sel" :value="cfg.tts_voice || ''" @change="$emit('save', { tts_voice: $event.target.value })" :aria-label="VOICE_TEXT.voice" :disabled="!enabled || (!local && !voices.length)">
        <option value="">{{ VOICE_TEXT.def }}</option>
        <option v-for="v in voices" :key="v.id" :value="v.id">{{ v.label || v.name || v.id }}</option>
      </select>
    </label>
    <small v-if="!local && !voices.length" role="status">{{ VOICE_TEXT.noVoices }}</small>
    <label v-if="has('auto')">{{ VOICE_TEXT.auto }}
      <select class="set-sel" :value="cfg.tts_auto ? 'on' : 'off'" @change="$emit('save', { tts_auto: $event.target.value === 'on' })" :aria-label="VOICE_TEXT.auto" :disabled="!enabled"><option v-for="c in AUTO_CHOICES" :key="c" :value="c">{{ AUTO_LABEL[c] }}</option></select>
    </label>
    <small v-if="!enabled">{{ VOICE_TEXT.disabled }}</small>
    <small v-else-if="local">{{ VOICE_TEXT.desktopNote }}</small>
    <label v-if="has('sttLang')">{{ VOICE_TEXT.sttLang }}
      <select class="set-sel" :value="cfg.stt_lang" @change="$emit('save', { stt_lang: $event.target.value })" :aria-label="VOICE_TEXT.sttLang"><option v-for="l in STT_LANGS" :key="l" :value="l">{{ STT_LANG_LABEL[l] }}</option></select>
    </label>
    <label v-if="has('sttModel')">{{ VOICE_TEXT.sttModel }}
      <select class="set-sel" :value="cfg.stt_model" @change="$emit('save', { stt_model: $event.target.value })" :aria-label="VOICE_TEXT.sttModel"><option v-for="m in STT_MODELS" :key="m" :value="m">{{ STT_MODEL_LABEL[m] }}</option></select>
    </label>
    <div class="av-btns" v-if="has('install')"><asn-button @click="$emit('install')" :disabled="installBusy || sttReady">{{ VOICE_TEXT.install }}</asn-button></div>
    <small v-if="has('fixedStt')">{{ VOICE_TEXT.phoneStt }}</small>
    <small role="status" v-if="note">{{ note }}</small>
  </div>`,
}
