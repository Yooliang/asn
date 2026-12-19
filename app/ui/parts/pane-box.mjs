export const AsnPaneBox = {
  name: 'AsnPaneBox',
  props: {
    tone: { type: String, default: 'ask', validator: v => ['ask', 'confirm'].includes(v) },
    label: { type: String, default: '' },
    title: { type: String, default: '' },
  },
  template: `<div class="asn-pane-box" :class="'asn-pane-box--' + tone" :role="label ? 'group' : null" :aria-label="label || null"><p class="asn-pane-box-title" v-if="title">{{ title }}</p><slot></slot></div>`,
}
