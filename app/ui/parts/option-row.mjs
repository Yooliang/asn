import { t } from '../lib/i18n/t.mjs'
import { AsnButton } from '../lib/core/ui-kit.mjs'

export const AsnOptionRow = {
  name: 'AsnOptionRow',
  components: { AsnButton },
  props: {
    options: { type: Array, required: true },
    selected: { type: Number, default: null },
    disabled: { type: Boolean, default: false },
    stacked: { type: Boolean, default: false },
  },
  emits: ['pick'],
  setup: () => ({ t }),
  template: `<div :class="stacked ? 'opt-row opt-row--stacked' : 'asn-actions opt-row'" :role="stacked ? 'group' : null" :aria-label="stacked ? t('acct_page.options') : null">
    <asn-button v-for="o in options" :key="o.n" class="opt-row-btn" :class="{ on: selected === o.n }" :aria-pressed="stacked ? selected === o.n : null" :disabled="disabled" @click="$emit('pick', o.n)">{{ o.n }}. {{ o.label }}</asn-button>
  </div>`,
}
