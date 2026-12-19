export const AsnChoiceGroup = {
  name: 'AsnChoiceGroup',
  props: { label: { type: String, default: '' } },
  template: `<div class="asn-choice-group" role="radiogroup" :aria-label="label || null"><slot></slot></div>`,
}

export const AsnChoiceCard = {
  name: 'AsnChoiceCard',
  props: {
    label: { type: String, default: '' },
    icon: { type: String, default: '' },
    tag: { type: String, default: '' },
    tagEmphasis: { type: Boolean, default: false },
    selected: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
  },
  emits: ['click'],
  template: `<button type="button" class="asn-choice-card" role="radio" :class="{ on: selected, off: disabled }" :aria-checked="selected ? 'true' : 'false'" :disabled="disabled" @click="$emit('click', $event)"><span class="asn-choice-ic" :data-icon="icon" aria-hidden="true" v-if="icon"></span><span class="asn-choice-lb">{{ label }}</span><small class="asn-choice-tag" :class="{ 'is-out': tagEmphasis }" v-if="tag">{{ tag }}</small></button>`,
}
