import { AsnButton } from '../lib/core/ui-kit.mjs'
import { SHARE_LOG_TEXT } from '../lib/update/about-info.mjs'
import { useLayout } from './layout.mjs'

export const ABOUT_LAYOUTS = Object.freeze(['split', 'stack'])

export const AsnAboutPanel = {
  name: 'AsnAboutPanel',
  components: { AsnButton },
  props: {
    about: { type: Object, required: true },
    version: { type: String, default: '' },
    layout: { type: String, default: 'split' },
    showLogViewer: { type: Boolean, default: false },
    showLogShare: { type: Boolean, default: false },
    logMsg: { type: String, default: '' },
  },
  emits: ['open-link', 'open-update', 'open-guide', 'open-log', 'share-log'],
  setup(props, { emit }) {
    const { stack, lay } = useLayout(props)
    const pick = l => { if (l.kind === 'link') emit('open-link', l.url); else if (l.kind === 'update') emit('open-update'); else emit('open-guide') }
    const caret = l => (l.kind === 'link' ? '↗' : '▸')
    return { stack, lay, pick, caret, SHARE_LOG_TEXT }
  },
  template: `<template v-if="!stack">
    <p class="asn-about-intro" :class="lay">{{ about.intro }}</p>
    <small class="asn-about-ver" :class="lay">版本 {{ version }}</small>
    <small class="asn-about-device" :class="lay" v-if="about.deviceLine">{{ about.deviceLine }}</small>
    <section class="set-card asn-about-links" :class="lay" aria-label="連結">
      <div class="upd-row">
        <asn-button v-for="l in about.items" :key="l.key" :class="'asn-about-' + l.key" @click="pick(l)">{{ l.label }}</asn-button>
      </div>
    </section>
    <section class="set-card" aria-label="記錄" v-if="showLogViewer">
      <b>記錄</b>
      <small>出問題時可以看這份記錄</small>
      <div class="upd-row">
        <asn-button @click="$emit('open-log')">檢視記錄</asn-button>
      </div>
      <small v-if="logMsg" role="status">{{ logMsg }}</small>
    </section>
    <small class="asn-about-maker" :class="lay">{{ about.maker }}</small>
    <small class="asn-about-art" :class="lay">{{ about.art }}</small>
  </template>
  <template v-else>
    <div class="m-card m-form asn-about-card">
      <p class="asn-about-intro" :class="lay">{{ about.intro }}</p>
      <p class="m-ver">版本 {{ version }}</p>
      <p class="m-ver asn-about-device" :class="lay" v-if="about.deviceLine">{{ about.deviceLine }}</p>
    </div>
    <div class="m-card m-form m-set-list asn-about-links" :class="lay">
      <ul class="m-guide-list">
        <li v-for="l in about.items" :key="l.key">
          <button class="m-row-btn" :class="'asn-about-' + l.key" type="button" @click="pick(l)"><span class="m-row-tx"><b>{{ l.label }}</b></span><span class="m-caret" aria-hidden="true">{{ caret(l) }}</span></button>
        </li>
      </ul>
    </div>
    <div class="m-card m-form m-set-list asn-about-log" :class="lay" v-if="showLogShare">
      <ul class="m-guide-list">
        <li><button class="m-row-btn asn-about-share-log" type="button" @click="$emit('share-log')"><span class="m-row-tx"><b>{{ SHARE_LOG_TEXT.button }}</b><small>{{ SHARE_LOG_TEXT.note }}</small></span><span class="m-caret" aria-hidden="true">↗</span></button></li>
      </ul>
      <p class="m-ver" v-if="logMsg" role="status">{{ logMsg }}</p>
    </div>
    <p class="m-ver asn-about-maker" :class="lay">{{ about.maker }}</p>
    <p class="m-ver asn-about-art" :class="lay">{{ about.art }}</p>
  </template>`,
}
