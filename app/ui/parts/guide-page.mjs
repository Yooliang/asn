import { AsnStatus } from '../lib/core/ui-kit.mjs'
import { t } from '../lib/i18n/t.mjs'
import { LineIcon } from '../lib/chat/line-icons.mjs'
import { GuideDoc } from '../lib/settings/guide-doc.mjs'
import { groupGuides, searchGuides } from '../lib/settings/guide-search.mjs'

const GuideRow = {
  components: { 'line-icon': LineIcon },
  props: { guide: { type: Object, required: true }, wide: { type: Boolean, default: false } },
  emits: ['pick'],
  template: `<button v-if="wide" class="buddy guide-item" type="button" @click="$emit('pick', guide.key)">
    <span class="guide-ic" aria-hidden="true"></span><line-icon class="cat-lic" name="guide"></line-icon>
    <span class="b-text"><span class="b-line"><span class="b-nick"><slot name="title">{{ guide.title }}</slot></span></span><span class="b-psm"><slot name="sub">{{ guide.sub }}</slot></span><em class="m-guide-badge" :class="'is-' + guide.fit" v-if="guide.badge">{{ guide.badge }}</em></span>
  </button>
  <button v-else class="m-row-btn" type="button" @click="$emit('pick', guide.key)"><span class="m-row-tx"><b><slot name="title">{{ guide.title }}</slot></b><small><slot name="sub">{{ guide.sub }}</slot></small><em class="m-guide-badge" :class="'is-' + guide.fit" v-if="guide.badge">{{ guide.badge }}</em></span><span class="m-caret" aria-hidden="true">▸</span></button>`,
}

const GuideMark = {
  props: { parts: { type: Array, required: true } },
  template: `<template v-for="(p, i) in parts" :key="i"><mark v-if="p.hit" class="guide-hit">{{ p.t }}</mark><template v-else>{{ p.t }}</template></template>`,
}

export const AsnGuideList = {
  components: { GuideRow, GuideMark, AsnStatus },
  props: { guides: { type: Array, required: true }, query: { type: String, default: '' }, wide: { type: Boolean, default: false } },
  emits: ['pick', 'update:query'],
  setup(props) {
    const { computed } = globalThis.Vue
    const asked = computed(() => props.query.trim() !== '')
    return { t, asked, groups: computed(() => groupGuides(props.guides)), hits: computed(() => (asked.value ? searchGuides(props.guides, props.query) : [])) }
  },
  template: `<div class="search guide-search"><input :value="query" enterkeyhint="search" autocomplete="off" :placeholder="t('guide.search_hint')" :aria-label="t('guide.search_label')" @input="$emit('update:query', $event.target.value)"></div>
  <template v-if="!asked"><section v-for="s in groups" :key="s.key" class="guide-sec" :aria-label="s.title">
    <h3 class="guide-sec-head">{{ s.title }}</h3>
    <ul :class="{ 'm-guide-list': !wide }"><li v-for="g in s.items" :key="g.key"><guide-row :guide="g" :wide="wide" @pick="$emit('pick', $event)"></guide-row></li></ul>
  </section></template>
  <ul v-else-if="hits.length" :class="{ 'm-guide-list': !wide }"><li v-for="g in hits" :key="g.key"><guide-row :guide="g" :wide="wide" @pick="$emit('pick', $event)"><template #title><guide-mark :parts="g.titleParts"></guide-mark></template><template #sub><guide-mark :parts="g.subParts"></guide-mark></template></guide-row></li></ul>
  <div v-else class="gl-pad"><asn-status kind="empty" :text="t('guide.search_none')"></asn-status></div>`,
}

export const AsnGuidePage = {
  components: { 'guide-doc': GuideDoc, AsnGuideList, AsnStatus },
  props: { guides: { type: Array, required: true }, open: { type: Object, default: null }, wide: { type: Boolean, default: false } },
  emits: ['pick'],
  setup(props) {
    const { nextTick, ref, watch } = globalThis.Vue
    const root = ref(null)
    let listAt = 0
    watch(() => props.open?.guide.key ?? '', (key, was) => {
      const box = root.value?.closest('.nf-body')
      if (!box) return
      if (!was) listAt = box.scrollTop
      void nextTick(() => { box.scrollTop = key ? 0 : listAt })
    })
    return { query: ref(''), root }
  },
  template: `<div ref="root"><template v-if="open">
    <asn-status v-if="open.note" kind="warn" :text="open.note"></asn-status>
    <guide-doc :guide="open.guide"></guide-doc>
  </template>
  <asn-guide-list v-else v-model:query="query" :guides="guides" :wide="wide" @pick="$emit('pick', $event)"></asn-guide-list></div>`,
}
