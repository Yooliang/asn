import { PHONE_STT_LANGS, PHONE_STT_LANG_LABEL, STT_LANGS, STT_LANG_LABEL, STT_MODELS, STT_MODEL_LABEL } from '../lib/voice/voice-prefs.mjs'
import { useLayout } from './layout.mjs'
import { AsnSettingRow, AsnSettingSection, AsnToggle } from './setting-parts.mjs'
import { AsnButton, AsnNote } from '../lib/core/ui-kit.mjs'

export const VOICE_LAYOUTS = Object.freeze(['split', 'stack'])
export const VOICE_PANEL_TEXT = Object.freeze({
  readTitle: '念出訊息',
  sttTitle: '語音輸入',
  autoHelp: '關著也可以按對話裡每則對方訊息旁的喇叭鈕聽。',
  sttModelHelp: '越準的模型檔案越大，下載與辨識也越久。',
  stt: '語音辨識',
  sttNeeded: '語音辨識（還沒下載）',
  sttDone: '語音辨識（已下載）',
  micRowGranted: '麥克風權限：已允許',
  micRowAsk: '麥克風權限：還沒允許',
  voice: '念出訊息的聲音',
  auto: '收到新訊息自動念',
  sttLang: '語音輸入的語言',
  sttModel: '語音辨識模型',
  install: '下載語音辨識',
  def: '預設',
  disabled: '念出訊息要由維護者在後台啟用；對話裡每則對方的訊息旁有喇叭鈕，啟用後才念得出聲。',
  desktopNote: '念出訊息時，那則訊息的文字會經 ASN 送到語音代理合成（微軟 Edge 的非公開介面，僅個人用）。語音輸入則完全在這台電腦上辨識。',
  phoneStt: '語音輸入用這支手機系統的辨識，沒有模型可以選，也沒有自動判斷語言。用手機內建的語音辨識，可能會經過手機廠商的服務。',
  preview: '試聽',
  previewStop: '停止試聽',
  micGranted: '語音輸入和通話都能用。',
  micAsk: '還沒有麥克風權限，語音輸入和通話都不能用。',
  micSettings: '到系統設定開啟',
  loadingVoices: '正在讀這支手機的聲音清單…',
  loadingAny: '正在讀聲音清單…',
  noneAny: '現在沒有聲音可以選；自動念仍可改，念出訊息時用預設的聲音。',
  noVoices: '這支手機沒有中文聲音可以選；自動念仍可改，念出訊息時用系統預設的聲音。',
  voicesUnread: '聲音清單暫時讀不到，關掉這一頁再打開會重讀；現在選的聲音照用。',
  voiceKept: '現在選的聲音',
  voicesFailed: '聲音清單讀不到，暫時不能選聲音；自動念仍可改，念出訊息時用系統預設的聲音。',
})

export function voiceItems(caps) {
  if (caps?.readAloud !== true) return []
  const out = [
    { kind: 'voice', key: 'tts_voice', label: VOICE_PANEL_TEXT.voice, token: caps.shellVoice === true ? 'prefs.voice' : 'voice-save' },
    { kind: 'auto', key: 'tts_auto', label: VOICE_PANEL_TEXT.auto, token: caps.shellVoice === true ? 'prefs.voice' : 'voice-save' },
  ]
  if (caps.localSpeech === true) {
    out.push({ kind: 'sttLang', key: 'stt_lang', label: VOICE_PANEL_TEXT.sttLang, token: 'voice-save' })
    out.push({ kind: 'sttModel', key: 'stt_model', label: VOICE_PANEL_TEXT.sttModel, token: 'voice-save' })
    out.push({ kind: 'install', key: 'install', label: VOICE_PANEL_TEXT.install, token: 'voice-install' })
  } else if (caps.shellVoice === true) {
    out.push({ kind: 'preview', key: 'preview', label: VOICE_PANEL_TEXT.preview, token: 'voice-preview' })
    out.push({ kind: 'sttLang', key: 'stt_lang', label: VOICE_PANEL_TEXT.sttLang, token: 'prefs.voice' })
    out.push({ kind: 'mic', key: 'mic', label: VOICE_PANEL_TEXT.micAsk, token: 'voice-mic-settings' })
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
  components: { AsnButton, AsnNote, AsnSettingRow, AsnSettingSection, AsnToggle },
  props: {
    sttHelp: { type: String, default: '' },
    items: { type: Array, default: () => [] },
    cfg: { type: Object, default: () => ({}) },
    voices: { type: Array, default: null },
    voicesFailed: { type: Boolean, default: false },
    enabled: { type: Boolean, default: true },
    note: { type: String, default: '' },
    installBusy: { type: Boolean, default: false },
    sttReady: { type: Boolean, default: false },
    preview: { type: Boolean, default: null },
    previewOff: { type: Boolean, default: false },
    micState: { type: String, default: '' },
    micSettings: { type: Boolean, default: false },
    layout: { type: String, default: 'split' },
  },
  emits: ['save', 'install', 'preview', 'mic-settings'],
  setup(props) {
    const { computed } = globalThis.Vue
    const { lay } = useLayout(props)
    const has = kind => props.items.some(i => i.kind === kind)
    const local = computed(() => has('install'))
    const onPhone = computed(() => has('preview'))
    const voicesLoaded = computed(() => Array.isArray(props.voices))
    const voiceList = computed(() => (Array.isArray(props.voices) ? props.voices : []))
    const voiceKept = computed(() => !voiceList.value.length && (props.voicesFailed || !voicesLoaded.value) && !!props.cfg.tts_voice)
    const phoneNoVoices = computed(() => !local.value && !props.voicesFailed && voicesLoaded.value && !voiceList.value.length)
    const sttLangs = computed(() => (local.value ? STT_LANGS : PHONE_STT_LANGS))
    const sttLangLabel = l => (local.value ? STT_LANG_LABEL[l] : PHONE_STT_LANG_LABEL[l])
    return { lay, has, local, onPhone, voicesLoaded, voiceList, voiceKept, phoneNoVoices, sttLangs, sttLangLabel, STT_MODELS, STT_MODEL_LABEL, VOICE_PANEL_TEXT }
  },
  template: `<div class="voice-set asn-voice" :class="lay">
    <asn-setting-section v-if="has('auto') || has('voice')" :title="VOICE_PANEL_TEXT.readTitle">
      <asn-setting-row v-if="has('auto')" :label="VOICE_PANEL_TEXT.auto" :help="VOICE_PANEL_TEXT.autoHelp">
        <asn-toggle class="asn-voice-auto" :model-value="!!cfg.tts_auto" :disabled="!enabled" :aria-label="VOICE_PANEL_TEXT.auto" @change="v => $emit('save', { tts_auto: v })"></asn-toggle>
        <template #under><asn-note v-if="!enabled">{{ VOICE_PANEL_TEXT.disabled }}</asn-note></template>
      </asn-setting-row>
      <asn-setting-row v-if="has('voice')" :label="VOICE_PANEL_TEXT.voice" :help="local ? VOICE_PANEL_TEXT.desktopNote : ''">
        <asn-button @click="$emit('preview')" v-if="has('preview') && preview !== null" :disabled="previewOff">{{ preview ? VOICE_PANEL_TEXT.previewStop : VOICE_PANEL_TEXT.preview }}</asn-button>
        <select class="asn-select" :value="cfg.tts_voice || ''" @change="$emit('save', { tts_voice: $event.target.value })" :aria-label="VOICE_PANEL_TEXT.voice" :disabled="!enabled || !voiceList.length">
          <option value="">{{ VOICE_PANEL_TEXT.def }}</option>
          <option v-if="voiceKept" :value="cfg.tts_voice">{{ VOICE_PANEL_TEXT.voiceKept }}</option>
          <option v-for="v in voiceList" :key="v.id" :value="v.id">{{ v.label || v.name || v.id }}</option>
        </select>
        <template #under>
          <small v-if="voicesFailed && !voiceList.length" role="status">{{ onPhone ? VOICE_PANEL_TEXT.voicesFailed : VOICE_PANEL_TEXT.voicesUnread }}</small>
          <small v-else-if="enabled && !voicesLoaded" role="status">{{ onPhone ? VOICE_PANEL_TEXT.loadingVoices : VOICE_PANEL_TEXT.loadingAny }}</small>
          <small v-else-if="enabled && phoneNoVoices" role="status">{{ onPhone ? VOICE_PANEL_TEXT.noVoices : VOICE_PANEL_TEXT.noneAny }}</small>
        </template>
      </asn-setting-row>
    </asn-setting-section>
    <asn-setting-section v-if="has('sttLang')" :title="VOICE_PANEL_TEXT.sttTitle">
      <asn-setting-row :label="VOICE_PANEL_TEXT.sttLang" :help="local ? '' : VOICE_PANEL_TEXT.phoneStt">
        <select class="asn-select" :value="cfg.stt_lang" @change="$emit('save', { stt_lang: $event.target.value })" :aria-label="VOICE_PANEL_TEXT.sttLang"><option v-for="l in sttLangs" :key="l" :value="l">{{ sttLangLabel(l) }}</option></select>
      </asn-setting-row>
      <asn-setting-row v-if="has('sttModel')" :label="VOICE_PANEL_TEXT.sttModel" :help="VOICE_PANEL_TEXT.sttModelHelp">
        <select class="asn-select" :value="cfg.stt_model" @change="$emit('save', { stt_model: $event.target.value })" :aria-label="VOICE_PANEL_TEXT.sttModel"><option v-for="m in STT_MODELS" :key="m" :value="m">{{ STT_MODEL_LABEL[m] }}</option></select>
      </asn-setting-row>
      <asn-setting-row v-if="has('install')" :label="sttReady ? VOICE_PANEL_TEXT.sttDone : sttHelp ? VOICE_PANEL_TEXT.sttNeeded : VOICE_PANEL_TEXT.stt" :help="sttHelp">
        <asn-button @click="$emit('install')" :disabled="installBusy || sttReady">{{ VOICE_PANEL_TEXT.install }}</asn-button>
      </asn-setting-row>
      <asn-setting-row v-if="has('mic') && (micState === 'granted' || micState === 'ask')" :label="micState === 'granted' ? VOICE_PANEL_TEXT.micRowGranted : VOICE_PANEL_TEXT.micRowAsk" :help="micState === 'granted' ? VOICE_PANEL_TEXT.micGranted : VOICE_PANEL_TEXT.micAsk">
        <asn-button @click="$emit('mic-settings')" v-if="micState === 'ask' && micSettings">{{ VOICE_PANEL_TEXT.micSettings }}</asn-button>
      </asn-setting-row>
    </asn-setting-section>
    <small role="status" v-if="note">{{ note }}</small>
  </div>`,
}
