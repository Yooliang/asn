export const AsnGroupHead = {
  name: 'AsnGroupHead',
  props: {
    heading: { type: String, default: '' },
    collapsed: { type: Boolean, default: false },
    unread: { type: Number, default: 0 },
  },
  emits: ['toggle'],
  template: `<button class="g-head" type="button" :aria-expanded="!collapsed" @click="$emit('toggle')">
    <span class="box">{{ collapsed ? '+' : '−' }}</span>{{ heading }}
    <span class="unread" v-if="unread > 0" :aria-label="unread + ' 則未讀'">{{ unread > 99 ? '99+' : unread }}</span>
    <slot></slot>
  </button>`,
}
