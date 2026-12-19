export const AsnGroupHead = {
  name: 'AsnGroupHead',
  props: {
    heading: { type: String, default: '' },
    collapsed: { type: Boolean, default: false },
  },
  emits: ['toggle'],
  template: `<button class="g-head" type="button" :aria-expanded="!collapsed" @click="$emit('toggle')">
    <span class="box">{{ collapsed ? '+' : '−' }}</span>{{ heading }}
    <slot></slot>
  </button>`,
}
