export const AsnChoiceCard = {
  name: 'AsnChoiceCard',
  props: {
    label: { type: String, required: true },
    icon: { type: String, default: '' },
    tag: { type: String, default: '' },
    tagAccent: { type: Boolean, default: false },
    selected: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
  },
  template: `<button type="button" class="asn-choice" :class="{ on: selected, off: disabled }" role="radio" :aria-checked="selected ? 'true' : 'false'" :disabled="disabled"><span class="asn-choice-ic" :data-icon="icon || null"></span><span class="asn-choice-lb">{{ label }}</span><small class="asn-choice-tag" :class="{ 'is-accent': tagAccent }" v-if="tag">{{ tag }}</small></button>`,
}

export const AsnChoiceGroup = {
  name: 'AsnChoiceGroup',
  props: { label: { type: String, default: '' } },
  template: `<div class="asn-choice-group" role="radiogroup" :aria-label="label || null"><slot></slot></div>`,
}
