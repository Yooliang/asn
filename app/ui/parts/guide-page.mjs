import { GuideDoc } from '../lib/settings/guide-doc.mjs'

export const AsnGuidePage = {
  components: { 'guide-doc': GuideDoc },
  props: { guides: { type: Array, required: true }, open: { type: Object, default: null } },
  emits: ['pick'],
  template: `<template v-if="open">
    <p class="m-guide-note" v-if="open.note" role="note">{{ open.note }}</p>
    <guide-doc :guide="open.guide"></guide-doc>
  </template>
  <ul class="m-guide-list" v-else>
    <li v-for="g in guides" :key="g.key">
      <button class="m-row-btn" type="button" @click="$emit('pick', g.key)"><span class="m-row-tx"><b>{{ g.title }}</b><small>{{ g.sub }}</small><em class="m-guide-badge" :class="'is-' + g.fit" v-if="g.badge">{{ g.badge }}</em></span><span class="m-caret" aria-hidden="true">▸</span></button>
    </li>
  </ul>`,
}
