import { AUTO_CHOICES, AUTO_LABEL, STT_LANGS, STT_LANG_LABEL, STT_MODELS, STT_MODEL_LABEL } from '../lib/voice/voice-prefs.mjs'
import { useLayout } from './layout.mjs'

export const VOICE_LAYOUTS = Object.freeze(['split', 'stack'])
export const VOICE_PANEL_TEXT = Object.freeze({
  title: '語音',
  voice: '念出訊息的聲音',
  auto: '收到新訊息自動念',
  sttLang: '語音輸入的語言',
  sttModel: '語音辨識模型',
  install: '下載語音辨識',
  def: '預設',
  disabled: '念出訊息要由維護者在後台啟用；對話裡每則對方的訊息旁有喇叭鈕，啟用後才念得出聲。',
  desktopNote: '念出訊息時，那則訊息的文字會經 ASN 送到語音代理合成（微軟 Edge 的非公開介面，僅個人用）。語音輸入則完全在這台電腦上辨識。',
  phoneStt: '語音輸入用這支手機系統的中文（台灣）辨識，沒有語言與模型可以選。用手機內建的語音辨識，可能會經過手機廠商的服務。',
  loadingVoices: '正在讀這支手機的聲音清單…',
  noVoices: '這支手機沒有中文聲音可以選；自動念仍可改，念出訊息時用系統預設的聲音。',
  voicesFailed: '聲音清單讀不到，暫時不能選聲音；自動念仍可改，念出訊息時用系統預設的聲音。',
})

export function voiceItems(caps) {
  if (caps?.readAloud !== true) return []
  const out = [
    { kind: 'voice', key: 'tts_voice', label: VOICE_PANEL_TEXT.voice, token: caps.localSpeech === true ? 'voice-save' : 'prefs.voice' },
    { kind: 'auto', key: 'tts_auto', label: VOICE_PANEL_TEXT.auto, token: caps.localSpeech === true ? 'voice-save' : 'prefs.voice' },
  ]
  if (caps.localSpeech === true) {
    out.push({ kind: 'sttLang', key: 'stt_lang', label: VOICE_PANEL_TEXT.sttLang, token: 'voice-save' })
    out.push({ kind: 'sttModel', key: 'stt_model', label: VOICE_PANEL_TEXT.sttModel, token: 'voice-save' })
    out.push({ kind: 'install', key: 'install', label: VOICE_PANEL_TEXT.install, token: 'voice-install' })
  } else {
    out.push({ kind: 'fixedStt', key: 'stt_fixed', label: VOICE_PANEL_TEXT.phoneStt, token: 'prefs.voice' })
  }
  return out
}

const VOICE_REGION = Object.freeze({ TW: '台灣', HK: '香港', MO: '澳門', CN: '中國', SG: '新加坡', MY: '馬來西亞' })
export function phoneVoices(list) {
  const zh = (Array.isArray(list) ? list : []).filter(v => v && typeof v.id === 'string' && /^(zh|cmn)([-_]|$)/i.test(String(v.lang ?? '')))
  zh.sort((a, b) => {
    const tw = v => (/-TW$/i.test(String(v.lang)) || /-TW-/i.test(String(v.lang)) ? 0 : 1)
    return tw(a) - tw(b) || (Number(b.quality) || 0) - (Number(a.quality) || 0) || String(a.id).localeCompare(String(b.id))
  })
  const seen = new Map()
  return zh.map(v => {
    const region = String(v.lang).split(/[-_]/).map(x => x.toUpperCase()).find(x => VOICE_REGION[x])
    const base = region ? `中文（${VOICE_REGION[region]}）` : '中文'
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    return { id: v.id, label: `${base}聲音 ${n}${v.needsNet ? '（需要網路）' : ''}` }
  })
}

export const AsnVoicePanel = {
  name: 'AsnVoicePanel',
  props: {
    items: { type: Array, default: () => [] },
    cfg: { type: Object, default: () => ({}) },
    voices: { type: Array, default: null },
    voicesFailed: { type: Boolean, default: false },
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
    const voicesLoaded = computed(() => Array.isArray(props.voices))
    const voiceList = computed(() => (Array.isArray(props.voices) ? props.voices : []))
    const phoneNoVoices = computed(() => !local.value && !props.voicesFailed && voicesLoaded.value && !voiceList.value.length)
    return { stack, lay, has, local, voicesLoaded, voiceList, phoneNoVoices, AUTO_CHOICES, AUTO_LABEL, STT_LANGS, STT_LANG_LABEL, STT_MODELS, STT_MODEL_LABEL, VOICE_PANEL_TEXT }
  },
  template: `<div class="voice-set asn-voice" :class="[lay, stack ? 'm-card m-form' : '']">
    <b v-if="!stack">{{ VOICE_PANEL_TEXT.title }}</b>
    <label v-if="has('voice')">{{ VOICE_PANEL_TEXT.voice }}
      <select class="set-sel" :value="cfg.tts_voice || ''" @change="$emit('save', { tts_voice: $event.target.value })" :aria-label="VOICE_PANEL_TEXT.voice" :disabled="!enabled || (!local && !voiceList.length)">
        <option value="">{{ VOICE_PANEL_TEXT.def }}</option>
        <option v-for="v in voiceList" :key="v.id" :value="v.id">{{ v.label || v.name || v.id }}</option>
      </select>
    </label>
    <small v-if="!local && voicesFailed" role="status">{{ VOICE_PANEL_TEXT.voicesFailed }}</small>
    <small v-else-if="!local && !voicesLoaded" role="status">{{ VOICE_PANEL_TEXT.loadingVoices }}</small>
    <small v-else-if="phoneNoVoices" role="status">{{ VOICE_PANEL_TEXT.noVoices }}</small>
    <label v-if="has('auto')">{{ VOICE_PANEL_TEXT.auto }}
      <select class="set-sel" :value="cfg.tts_auto ? 'on' : 'off'" @change="$emit('save', { tts_auto: $event.target.value === 'on' })" :aria-label="VOICE_PANEL_TEXT.auto" :disabled="!enabled"><option v-for="c in AUTO_CHOICES" :key="c" :value="c">{{ AUTO_LABEL[c] }}</option></select>
    </label>
    <small v-if="!enabled">{{ VOICE_PANEL_TEXT.disabled }}</small>
    <small v-else-if="local">{{ VOICE_PANEL_TEXT.desktopNote }}</small>
    <label v-if="has('sttLang')">{{ VOICE_PANEL_TEXT.sttLang }}
      <select class="set-sel" :value="cfg.stt_lang" @change="$emit('save', { stt_lang: $event.target.value })" :aria-label="VOICE_PANEL_TEXT.sttLang"><option v-for="l in STT_LANGS" :key="l" :value="l">{{ STT_LANG_LABEL[l] }}</option></select>
    </label>
    <label v-if="has('sttModel')">{{ VOICE_PANEL_TEXT.sttModel }}
      <select class="set-sel" :value="cfg.stt_model" @change="$emit('save', { stt_model: $event.target.value })" :aria-label="VOICE_PANEL_TEXT.sttModel"><option v-for="m in STT_MODELS" :key="m" :value="m">{{ STT_MODEL_LABEL[m] }}</option></select>
    </label>
    <div class="av-btns" v-if="has('install')"><asn-button @click="$emit('install')" :disabled="installBusy || sttReady">{{ VOICE_PANEL_TEXT.install }}</asn-button></div>
    <small v-if="has('fixedStt')">{{ VOICE_PANEL_TEXT.phoneStt }}</small>
    <small role="status" v-if="note">{{ note }}</small>
  </div>`,
}
