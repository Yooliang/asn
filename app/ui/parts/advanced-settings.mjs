import { ADVANCED_TEXT, ADVANCED_VENDORS, advancedVendor } from '../lib/settings/advanced.mjs'
import { vendorIconSvg } from '../lib/roster/vendor-icons.mjs'
import { DEVICE_TEXT } from '../lib/device/device-order.mjs'
import { AsnButton, AsnStatus } from '../lib/core/ui-kit.mjs'
import { useStack } from './layout.mjs'

export const AsnAdvancedSettings = {
  name: 'AsnAdvancedSettings',
  components: { AsnButton, AsnStatus },
  props: {
    layout: { type: String, default: 'split' },   // split＝電腦、stack＝手機（填別的值一律當 split）
    vendor: { type: String, default: '' },        // 正在看哪一家；空字串（或認不得的）＝各家清單
  },
  emits: ['open', 'back'],
  setup(props) {
    const { computed } = globalThis.Vue
    const page = computed(() => advancedVendor(props.vendor))
    const own = computed(() => ['claude', 'pi'].includes(page.value?.key))
    return { stack: useStack(props), page, own, ADVANCED_TEXT, ADVANCED_VENDORS, DEVICE_TEXT, vendorIconSvg }
  },
  template: `<template v-if="!stack">
      <div class="dv-set">
        <ul class="dv-list" v-if="!page">
          <li v-for="v in ADVANCED_VENDORS" :key="v.key" class="dv-row" :data-adv="v.key">
            <span class="dv-vicon" aria-hidden="true" v-html="vendorIconSvg(v.key)"></span>
            <span class="dv-row-go"><span class="dv-name">{{ v.title }}</span><small class="dv-sub">{{ v.sub }}</small></span>
            <asn-button fixed :aria-label="DEVICE_TEXT.detailLabel(v.title)" @click="$emit('open', v.key)">{{ DEVICE_TEXT.detail }}</asn-button>
          </li>
        </ul>
        <template v-else>
          <div><asn-button class="dv-back" @click="$emit('back')">{{ DEVICE_TEXT.backMark }} {{ ADVANCED_TEXT.title }}</asn-button></div>
          <slot name="tools" :vendor="page.key"><asn-status v-if="!own" kind="empty" :text="ADVANCED_TEXT.phoneTools"></asn-status></slot>
          <slot v-if="page.key === 'claude'" name="claude"></slot>
          <slot v-else-if="page.key === 'pi'" name="pi"></slot>
          <slot v-else-if="page.key === 'minimax'" name="minimax"></slot>
        </template>
      </div>
    </template>
    <template v-else>
      <ul class="m-dv-list" v-if="!page">
        <li v-for="v in ADVANCED_VENDORS" :key="v.key" class="m-dv-row" :data-adv="v.key">
          <span class="m-dv-rowinfo">
            <span class="m-dv-vi" aria-hidden="true" v-html="vendorIconSvg(v.key)"></span>
            <span class="m-dv-rn"><b>{{ v.title }}</b><span class="m-dv-rs">{{ v.sub }}</span></span>
          </span>
          <asn-button fixed class="m-dv-detail" :aria-label="DEVICE_TEXT.detailLabel(v.title)" @click="$emit('open', v.key)">{{ DEVICE_TEXT.detail }}</asn-button>
        </li>
      </ul>
      <template v-else>
        <slot name="tools" :vendor="page.key"><div class="m-card" v-if="!own"><asn-status kind="empty" :text="ADVANCED_TEXT.phoneTools"></asn-status></div></slot>
        <slot v-if="page.key === 'claude'" name="claude"></slot>
        <slot v-else-if="page.key === 'pi'" name="pi"></slot>
        <slot v-else-if="page.key === 'minimax'" name="minimax"></slot>
      </template>
    </template>`,
}
