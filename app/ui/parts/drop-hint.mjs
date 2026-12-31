export const AsnDropHint = {
  name: 'AsnDropHint',
  props: { st: { type: Object, required: true } },
  template: `<div class="drop-hint" :class="{ 'drop-no': !st.ok }" v-if="st.over" role="status" aria-live="polite"><div class="drop-text">{{ st.text }}</div></div>`,
}
