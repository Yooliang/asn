import { t } from '../lib/i18n/t.mjs'
import { AsnStatus } from '../lib/core/ui-kit.mjs'
import { launchSteps, launchStage } from '../lib/launch/launch-stage.mjs'

export const AsnLaunchStage = {
  name: 'AsnLaunchStage',
  components: { AsnStatus },
  props: {
    formStep: { type: Number, default: 1 },
    picked: { type: Boolean, default: false },
    progress: { type: Object, default: null },
    canView: { type: Boolean, default: false },
    chips: { type: Array, default: () => [] },
  },
  setup(props) {
    const { computed, ref, onBeforeUnmount } = globalThis.Vue
    const hidden = () => globalThis.document?.visibilityState === 'hidden'
    const paused = ref(hidden())
    const onVisibility = () => { paused.value = hidden() }
    globalThis.document?.addEventListener?.('visibilitychange', onVisibility)
    onBeforeUnmount(() => globalThis.document?.removeEventListener?.('visibilitychange', onVisibility))
    const stage = computed(() => launchStage({ formStep: props.formStep, picked: props.picked, progress: props.progress, canView: props.canView }))
    const toneOf = i => (i + 1 < stage.value.step ? 'done' : i + 1 > stage.value.step ? '' : stage.value.tone)
    return { launchSteps, t, paused, stage, toneOf }
  },
  template: `<div class="lst" :class="{ 'is-auto': !!progress, 'is-paused': paused }">
    <ol class="lst-steps" :aria-label="t('launch_stage.steps')"><li v-for="(name, i) in launchSteps()" :key="name" :class="toneOf(i) ? 'is-' + toneOf(i) : null" :aria-current="i + 1 === stage.step ? 'step' : null"><i aria-hidden="true"></i>{{ name }}</li></ol>
    <div class="lst-stage"><svg class="lst-bot" :data-state="stage.bot" viewBox="0 0 160 170" width="160" height="170" aria-hidden="true" focusable="false">
      <ellipse cx="80" cy="162" rx="40" ry="6" fill="#0b2a4a" opacity=".14"/>
      <g class="lst-body">
        <g class="lst-antenna"><circle class="lst-halo" cx="80" cy="12" r="13"/><rect x="78" y="16" width="4" height="20" rx="2" fill="#5b6d80"/><circle class="lst-bulb" cx="80" cy="12" r="7" stroke="#fff" stroke-width="2"/></g>
        <rect class="lst-arm-l" x="34" y="98" width="14" height="34" rx="7" fill="#c3def6" stroke="#1f7ad6" stroke-width="3"/>
        <rect class="lst-arm-r" x="112" y="98" width="14" height="34" rx="7" fill="#c3def6" stroke="#1f7ad6" stroke-width="3"/>
        <rect x="54" y="144" width="22" height="12" rx="6" fill="#8fbfec" stroke="#1f7ad6" stroke-width="3"/>
        <rect x="84" y="144" width="22" height="12" rx="6" fill="#8fbfec" stroke="#1f7ad6" stroke-width="3"/>
        <rect x="48" y="100" width="64" height="46" rx="14" fill="#dcebfa" stroke="#1f7ad6" stroke-width="3"/>
        <rect x="62" y="114" width="36" height="18" rx="9" fill="#0b2a4a"/><circle class="lst-chest" cx="80" cy="123" r="5"/>
        <rect x="24" y="56" width="10" height="22" rx="5" fill="#8fbfec" stroke="#1f7ad6" stroke-width="3"/>
        <rect x="126" y="56" width="10" height="22" rx="5" fill="#8fbfec" stroke="#1f7ad6" stroke-width="3"/>
        <rect x="32" y="34" width="96" height="66" rx="24" fill="#fff" stroke="#1f7ad6" stroke-width="3"/>
        <rect x="42" y="44" width="76" height="46" rx="16" fill="#0b2a4a"/>
        <g class="lst-eyes"><ellipse class="lst-eye" cx="63" cy="67" rx="7.5" ry="10" fill="#7fe3ff"/><ellipse class="lst-eye" cx="97" cy="67" rx="7.5" ry="10" fill="#7fe3ff"/></g>
        <g class="lst-happy" fill="none" stroke="#7fe3ff" stroke-width="5" stroke-linecap="round"><path d="M54 72 Q63 60 72 72"/><path d="M88 72 Q97 60 106 72"/></g>
        <g class="lst-cross" fill="none" stroke="#ff8a80" stroke-width="5" stroke-linecap="round"><path d="M57 60 L70 74 M70 60 L57 74"/><path d="M90 60 L103 74 M103 60 L90 74"/></g>
      </g>
      <g fill="#5b6d80" font-family="sans-serif" font-weight="700"><text class="lst-z lst-z1" x="124" y="40" font-size="12">z</text><text class="lst-z lst-z2" x="130" y="28" font-size="15">z</text></g>
      <text class="lst-q" x="122" y="34" font-size="28" font-weight="700" font-family="sans-serif" fill="#f0a020">?</text>
      <g transform="translate(22 48)"><path class="lst-spark lst-s1" d="M0-8L2-2L8 0L2 2L0 8L-2 2L-8 0L-2-2Z" fill="#f0a020"/></g>
      <g transform="translate(142 64)"><path class="lst-spark lst-s2" d="M0-8L2-2L8 0L2 2L0 8L-2 2L-8 0L-2-2Z" fill="#3cb521"/></g>
      <g transform="translate(130 16)"><path class="lst-spark lst-s3" d="M0-8L2-2L8 0L2 2L0 8L-2 2L-8 0L-2-2Z" fill="#1f7ad6"/></g>
    </svg></div>
    <div role="status"><h2 class="lst-title">{{ stage.title }}</h2></div>
    <p class="lst-sub" v-if="stage.sub">{{ stage.sub }}</p>
    <ul class="lst-sum" v-if="progress && chips.length"><li v-for="c in chips" :key="c">{{ c }}</li></ul>
    <div class="lst-reason" v-if="stage.why"><asn-status :kind="stage.tone === 'bad' ? 'fail' : 'unreadable'" :text="stage.why"></asn-status></div>
  </div>`,
}
