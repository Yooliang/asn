import { t } from '../lib/i18n/t.mjs'
import { LineIcon } from '../lib/chat/line-icons.mjs'
import { ACCT_TABS } from '../lib/mobile/mobile-acct.mjs'
import { GUIDE_ENTRY_LABEL, GUIDE_ENTRY_SUB } from '../lib/mobile/mobile-guides.mjs'

export const AsnSettingHome = {
  components: { 'line-icon': LineIcon },
  props: { rows: { type: Array, required: true }, hasDot: { type: Function, default: () => false } },
  emits: ['open', 'guides'],
  setup: () => ({ t, GUIDE_ENTRY_LABEL, GUIDE_ENTRY_SUB }),
  template: `<div class="m-card m-form m-set-list">
    <ul class="m-guide-list">
      <li v-for="r in rows" :key="r.key">
        <button class="m-row-btn" type="button" @click="$emit('open', r.key)"><svg class="m-row-ic" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path :d="r.icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg><line-icon class="m-row-lic" :name="r.lic" :size="24"></line-icon><span class="m-row-tx"><b>{{ r.title }}</b><small>{{ r.summary }}</small></span><i class="red m-row-dot" v-if="hasDot(r.key)" :aria-label="t('setting_home.new_version')"></i><span class="m-caret" aria-hidden="true">▸</span></button>
      </li>
    </ul>
  </div>
  <div class="m-card m-form m-guide-entry">
    <button class="m-row-btn" type="button" @click="$emit('guides')"><line-icon class="m-row-lic" name="guide" :size="24"></line-icon><span class="m-row-tx"><b>{{ GUIDE_ENTRY_LABEL }}</b><small>{{ GUIDE_ENTRY_SUB }}</small></span><span class="m-caret" aria-hidden="true">▸</span></button>
  </div>`,
}

export const AsnAcctTabs = {
  props: { tab: { type: String, required: true } },
  emits: ['pick'],
  setup: () => ({ t, ACCT_TABS }),
  template: `<div class="m-dv-seg" role="tablist" :aria-label="t('setting_home.device_or_account')">
    <button type="button" role="tab" class="m-dv-segbtn" :class="{ on: tab === t.key }" :aria-selected="tab === t.key ? 'true' : 'false'" v-for="t in ACCT_TABS" :key="t.key" :data-tab="t.key" @click="$emit('pick', t.key)">{{ t.label }}</button>
  </div>`,
}
