export const AsnPageHead = {
  name: 'AsnPageHead',
  props: {
    head: { type: Object, required: true },
  },
  template: `<div class="m-head-tx m-dv-headtx"><div class="m-title">{{ head.title }}</div><span class="m-dv-tag" :class="t.cls" v-for="t in head.tags" :key="t.cls">{{ t.text }}</span></div>`,
}
