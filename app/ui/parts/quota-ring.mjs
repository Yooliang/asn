import { RING_R, RING_TEXT, arcOf } from '../lib/account/quota-ring.mjs'

export const AsnQuotaRing = {
  name: 'AsnQuotaRing',
  props: {
    pct: { type: Number, default: null },
    level: { type: String, default: '' },
    aria: { type: String, default: '' },
  },
  setup(props) {
    const { computed } = globalThis.Vue
    const filled = computed(() => props.pct !== null)
    const ringClass = computed(() => ['asn-ring', filled.value ? `lv-${props.level}` : 'is-blank'])
    const arc = computed(() => (filled.value && props.pct > 0 ? arcOf(props.pct) : ''))
    return { filled, ringClass, arc, RING_R, RING_TEXT }
  },
  template: `<div :class="ringClass" role="img" :aria-label="aria">
          <svg class="asn-ring-svg" viewBox="0 0 100 100" aria-hidden="true" focusable="false"><circle class="asn-ring-track" cx="50" cy="50" :r="RING_R"></circle><circle class="asn-ring-arc" v-if="arc" cx="50" cy="50" :r="RING_R" :stroke-dasharray="arc" transform="rotate(-90 50 50)"></circle></svg>
          <span class="asn-ring-num" aria-hidden="true">{{ filled ? pct : RING_TEXT.blank }}<small v-if="filled">%</small></span>
        </div>`,
}
