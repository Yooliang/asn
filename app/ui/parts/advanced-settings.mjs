// 「進階設定」的各家清單與各家頁面（#2923）：電腦設定（lib/settings/settings-panel.mjs）與手機內頁（pages/m/m.html）用這一份。
//   split＝電腦（清單沿用設備列表的 dv-*；進到某一家時上方有「‹ 進階設定」）
//   stack＝手機（清單沿用 m-dv-*；返回鈕在內頁標頭，這裡不畫）
// 這裡只畫清單、返回鈕與沒有設定的那幾家。Claude、pi 頁的內容兩邊能設的項目不同，由殼放進同名插槽。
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
    return { stack: useStack(props), page, ADVANCED_TEXT, ADVANCED_VENDORS, DEVICE_TEXT, vendorIconSvg }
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
          <slot v-if="page.key === 'claude'" name="claude"></slot>
          <slot v-else-if="page.key === 'pi'" name="pi"></slot>
          <asn-status v-else kind="empty" :text="ADVANCED_TEXT.empty"></asn-status>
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
      <slot v-else-if="page.key === 'claude'" name="claude"></slot>
      <slot v-else-if="page.key === 'pi'" name="pi"></slot>
      <div class="m-card" v-else><asn-status kind="empty" :text="ADVANCED_TEXT.empty"></asn-status></div>
    </template>`,
}
