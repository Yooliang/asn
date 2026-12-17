import { AsnStatus } from '../lib/core/ui-kit.mjs'
import { GuideDoc } from '../lib/settings/guide-doc.mjs'

export const AsnGuidePage = {
  components: { 'guide-doc': GuideDoc, AsnStatus },
  props: { guides: { type: Array, required: true }, open: { type: Object, default: null } },
  emits: ['pick'],
  template: `<template v-if="open">
    <asn-status v-if="open.note" kind="warn" :text="open.note"></asn-status>
    <guide-doc :guide="open.guide"></guide-doc>
  </template>
  <ul class="m-guide-list" v-else>
    <li v-for="g in guides" :key="g.key">
      <button class="m-row-btn" type="button" @click="$emit('pick', g.key)"><span class="m-row-tx"><b>{{ g.title }}</b><small>{{ g.sub }}</small><em class="m-guide-badge" :class="'is-' + g.fit" v-if="g.badge">{{ g.badge }}</em></span><span class="m-caret" aria-hidden="true">▸</span></button>
    </li>
  </ul>`,
}
