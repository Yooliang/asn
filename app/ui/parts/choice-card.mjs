import { AsnButton } from '../lib/core/ui-kit.mjs'

export const AsnChoiceCard = {
  name: 'AsnChoiceCard',
  components: { AsnButton },
  inheritAttrs: false,
  emits: ['go'],
  props: {
    label: { type: String, required: true },
    icon: { type: String, default: '' },
    tag: { type: String, default: '' },
    tagAccent: { type: Boolean, default: false },
    selected: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
    go: { type: String, default: '' },
    why: { type: String, default: '' },
  },
  template: `<div v-if="go" class="asn-choice off has-go"><span class="asn-choice-ic" :data-icon="icon || null"></span><span class="asn-choice-lb">{{ label }}</span><small class="asn-choice-tag" :class="{ 'is-accent': tagAccent }" v-if="tag">{{ tag }}</small><asn-button class="asn-choice-go" :aria-label="go" :title="go" @click="$emit('go')">→</asn-button></div>
  <button v-else v-bind="$attrs" type="button" class="asn-choice" :class="{ on: selected, off: disabled, 'has-why': why }" role="radio" :aria-checked="selected ? 'true' : 'false'" :disabled="disabled"><span class="asn-choice-ic" :data-icon="icon || null"></span><span v-if="why"><span class="asn-choice-lb">{{ label }}</span><small class="asn-why">{{ why }}</small></span><span v-else class="asn-choice-lb">{{ label }}</span><small class="asn-choice-tag" :class="{ 'is-accent': tagAccent }" v-if="tag">{{ tag }}</small></button>`,
}

export const AsnChoiceGroup = {
  name: 'AsnChoiceGroup',
  props: { label: { type: String, default: '' } },
  template: `<div class="asn-choice-group" role="radiogroup" :aria-label="label || null"><slot></slot></div>`,
}
