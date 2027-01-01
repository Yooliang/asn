import { doingView, earlierText, markText, stepText, tookText } from '../lib/partner/doing.mjs'
import { t } from '../lib/i18n/t.mjs'

const { computed, ref } = Vue

const DoingSteps = {
  name: 'DoingSteps',
  props: { run: { type: Object, required: true } },
  setup: () => ({ earlierText, markText, stepText, t }),
  template: `<ol class="asn-doing-steps" :aria-label="t('doing.steps')">
    <li class="asn-doing-earlier" v-if="earlierText(run)">{{ earlierText(run) }}</li>
    <li v-for="(s, i) in run.steps" :key="i" :class="'is-' + s.how">
      <span class="asn-doing-mark" role="img" :aria-label="markText(s)" :title="markText(s)"><i class="asn-spin" v-if="s.how === 'doing'"></i><svg v-else viewBox="0 0 24 24" width="16" height="16"><path :d="s.how === 'done' ? 'M5 12.5l4.5 4.5L19 7.5' : 'M7 7l10 10M17 7L7 17'" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
      <span class="asn-doing-step"><span>{{ stepText(s) }}</span><small v-if="s.note">{{ s.note }}</small></span>
    </li>
  </ol>`,
}

const DoingArrow = {
  name: 'DoingArrow',
  props: { up: { type: Boolean, default: false } },
  template: `<svg class="asn-doing-arrow" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path :d="up ? 'M5 15l7-7 7 7' : 'M5 9l7 7 7-7'" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
}

const useOpen = emit => {
  const open = ref(false)
  const toggle = () => { open.value = !open.value; emit('size') }
  return { open, toggle, t }
}

export const AsnDoing = {
  name: 'AsnDoing',
  components: { DoingSteps, DoingArrow },
  props: { run: { type: Object, required: true }, now: { type: Number, required: true }, cut: { type: Boolean, default: false } },
  emits: ['size'],
  setup(props, { emit }) {
    return { ...useOpen(emit), view: computed(() => doingView(props.run, props.now, props.cut)) }
  },
  template: `<div class="m-body tone-them asn-doing" :class="{ 'is-still': view.still, 'is-cut': view.cut }" aria-live="off">
    <component :is="run.steps.length ? 'button' : 'div'" class="asn-doing-top" :type="run.steps.length ? 'button' : null" :aria-expanded="run.steps.length ? open : null" @click="run.steps.length && toggle()">
      <span class="asn-doing-dots" aria-hidden="true"><i></i><i></i><i></i></span>
      <span class="asn-doing-head">{{ view.head }}</span>
      <span class="asn-doing-more" v-if="run.steps.length">{{ open ? t('doing.hide') : t('doing.show') }} <doing-arrow :up="open"></doing-arrow></span>
      <span class="asn-doing-sub">{{ view.sub }}</span>
    </component>
    <doing-steps v-if="open && run.steps.length" :run="run"></doing-steps>
  </div>`,
}

export const AsnDoingDone = {
  name: 'AsnDoingDone',
  components: { DoingSteps, DoingArrow },
  props: { run: { type: Object, required: true }, tab: { type: Number, default: 0 } },
  emits: ['size'],
  setup(props, { emit }) {
    return { ...useOpen(emit), tookText }
  },
  template: `<button class="asn-doing-done" type="button" :tabindex="tab" :aria-expanded="open" @click.stop="toggle">{{ tookText(run) }} <doing-arrow :up="open"></doing-arrow></button>
  <div class="m-body tone-them asn-doing" v-if="open"><doing-steps :run="run"></doing-steps></div>`,
}
