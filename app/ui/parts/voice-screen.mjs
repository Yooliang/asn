import { t } from '../lib/i18n/t.mjs'
import { AsnButton, AsnStatus } from '../lib/core/ui-kit.mjs'
import { DICT_LEVELS } from '../lib/mobile/mobile-dictation.mjs'

export const VOICE_QUIET_LEVEL = 0.25
export const VOICE_QUIET_SAMPLES = 17
export const VOICE_TEXT = Object.freeze({
  get title() { return t('voice_screen.title') },
  get starting() { return t('voice_screen.starting') },
  get live() { return t('voice_screen.live') },
  get reconnect() { return t('voice_screen.reconnect') },
  get quiet() { return t('voice_screen.quiet') },
  get stopped() { return t('voice_screen.stopped') },
  get blank() { return t('voice_screen.blank') },
  get edit() { return t('voice_screen.edit') },
  get send() { return t('common.send') },
  get retry() { return t('voice_screen.retry') },
})

export function voiceStatus({ phase, levels, reconnecting }) {
  if (phase === 'starting') return 'starting'
  if (phase !== 'listening') return 'stopped'
  if (reconnecting) return 'reconnect'
  return levels.length >= VOICE_QUIET_SAMPLES && levels.slice(-VOICE_QUIET_SAMPLES).every(v => v < VOICE_QUIET_LEVEL) ? 'quiet' : 'live'
}

export function voiceBars({ phase, levels, reconnecting }) {
  const status = voiceStatus({ phase, levels, reconnecting })
  const full = [...Array(Math.max(0, DICT_LEVELS - levels.length)).fill(0), ...levels]
  return full.map(v => (status === 'live' ? Math.round(4 + v * 44) : 3))
}

export const VoiceScreen = {
  name: 'VoiceScreen',
  components: { AsnButton, AsnStatus },
  props: { view: { type: Object, required: true } },
  emits: ['edit', 'send', 'retry'],
  setup(props) {
    const { computed, ref, watch, nextTick, onMounted } = globalThis.Vue
    const box = ref(null)
    const scrolled = ref(false)
    let stick = true
    const follow = () => {
      const el = box.value
      if (!el) return
      if (stick) el.scrollTop = el.scrollHeight
      scrolled.value = el.scrollTop > 4
    }
    const onScroll = () => {
      const el = box.value
      stick = el.scrollHeight - el.scrollTop - el.clientHeight < 32
      scrolled.value = el.scrollTop > 4
    }
    watch(() => props.view.confirmed + props.view.partial, () => { void nextTick(follow) })
    onMounted(follow)
    const status = computed(() => voiceStatus(props.view))
    const bars = computed(() => voiceBars(props.view))
    const hasText = computed(() => (props.view.confirmed + props.view.partial).trim() !== '')
    return { box, scrolled, onScroll, status, bars, hasText, text: VOICE_TEXT }
  },
  template: `<teleport to="body">
<div class="voice-screen asn-frost" role="dialog" aria-modal="true" :aria-label="text.title">
  <p class="voice-state" :class="'is-' + status" aria-live="polite">{{ text[status] }}</p>
  <div class="voice-text" :class="{ 'is-scrolled': scrolled }" ref="box" @scroll="onScroll">
    <p v-if="hasText">{{ view.confirmed }}<span class="voice-partial">{{ view.partial }}</span><span class="voice-caret" v-if="status !== 'stopped'"></span></p>
    <asn-status v-else kind="empty" :text="text.blank"></asn-status>
  </div>
  <asn-status kind="fail" v-if="status === 'stopped' && view.note" :text="view.note"></asn-status>
  <div class="voice-foot">
    <asn-button class="voice-edit" @click="$emit('edit')">{{ text.edit }}</asn-button>
    <asn-button class="voice-retry" v-if="status === 'stopped'" @click="$emit('retry')">{{ text.retry }}</asn-button>
    <div class="voice-wave" v-else aria-hidden="true"><i v-for="(h, i) in bars" :key="i" :style="{ height: h + 'px' }"></i></div>
    <asn-button class="voice-send" level="primary" :disabled="!hasText" @click="$emit('send')">{{ text.send }}</asn-button>
  </div>
</div>
</teleport>`,
}
