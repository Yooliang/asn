import { VENDOR_LABEL } from '../lib/device/device-tree.mjs'
import { t } from '../lib/i18n/t.mjs'
import { STATE } from '../lib/device/device-state.mjs'
import { CURRENT_LABEL, INCOMPLETE_LABEL, loginIncomplete } from '../lib/account/claude-accounts.mjs'
import { LOGIN_LOST_TEXT } from '../lib/account/account-roster.mjs'

import { AsnButton, AsnStatus } from '../lib/core/ui-kit.mjs'
import { planLabel } from '../lib/account/account-quota.mjs'

export const AUTH_VENDORS = Object.freeze(['claude', 'codex', 'gemini', 'grok'])
export const AUTH_TEXT = Object.freeze({ tab: '授權', noAccount: '這台沒有回報帳號', get serviceOnly() { return t('device.service_only') } })
const USAGE_TAB_TEXT = Object.freeze({ tab: '用量' })

export const showsAuth = dev => !dev.phone && dev.cloud !== true && Array.isArray(dev.vendors)

export const authSections = dev => (dev.serviceOnly ? [] : AUTH_VENDORS).map(key => {
  const found = [...(dev.vendors ?? []), ...(dev.missing ?? [])].find(v => v.key === key)
  const accounts = found?.accounts ?? []
  const stale = found?.state === STATE.NO_REPORT
  return { key, label: found?.label ?? VENDOR_LABEL[key], note: !accounts.length || stale ? (found?.stateText ?? AUTH_TEXT.noAccount) : '', accounts }
})

export const AsnDeviceTabs = {
  name: 'AsnDeviceTabs',
  components: { AsnButton },
  props: { pane: { type: String, required: true }, auth: { type: Boolean, default: false }, usage: { type: Boolean, default: false } },
  emits: ['pick'],
  setup() {
    return { AUTH_TEXT, USAGE_TAB_TEXT }
  },
  template: `<div class="dv-tabs" role="group" aria-label="這台設備的內容">
      <slot></slot>
      <asn-button :aria-pressed="pane === 'info'" @click="$emit('pick', 'info')">詳情</asn-button>
      <asn-button class="dv-auth-tab" v-if="auth" :aria-pressed="pane === 'auth'" @click="$emit('pick', 'auth')">{{ AUTH_TEXT.tab }}</asn-button>
      <asn-button class="dv-usage-tab" v-if="usage" :aria-pressed="pane === 'usage'" @click="$emit('pick', 'usage')">{{ USAGE_TAB_TEXT.tab }}</asn-button>
    </div>`,
}

export const AsnDeviceAuth = {
  name: 'AsnDeviceAuth',
  components: { AsnStatus },
  props: { dev: { type: Object, required: true } },
  setup(props) {
    const { computed } = globalThis.Vue
    const sections = computed(() => authSections(props.dev))
    return { AUTH_TEXT, sections, loginIncomplete, planLabel, CURRENT_LABEL, INCOMPLETE_LABEL, LOGIN_LOST_TEXT }
  },
  template: `<div class="dv-cards dv-auth">
      <small role="status" v-if="dev.reportNote && !dev.serviceOnly">{{ dev.reportNote.text }}</small>
      <small role="status" v-if="dev.serviceOnly">{{ AUTH_TEXT.serviceOnly }}</small>
      <section class="set-card" v-for="s in sections" :key="s.key" :data-vendor="s.key" :aria-label="s.label">
        <h3 class="set-h">{{ s.label }}</h3>
        <small v-if="s.note">{{ s.note }}</small>
        <asn-status v-if="s.key === 'claude' && dev.authState && !s.accounts.some(a => a.authState)" :kind="dev.authState.kind" :text="dev.authState.text"></asn-status>
        <ul class="dv-accts" v-if="s.accounts.length">
          <li class="dv-acct" v-for="a in s.accounts" :key="a.email" :data-email="a.email">
            <span class="dv-mail">{{ a.email }}</span>
            <span class="dv-side">
              <span class="dv-tag" v-if="a.plan">{{ planLabel(a.plan) }}</span>
              <span class="dv-tag on" v-if="a.current">{{ CURRENT_LABEL }}</span>
              <span class="asn-acct-lost" v-if="a.loginFailed && a.authState?.phase !== 'pending'">{{ LOGIN_LOST_TEXT.tag }}</span>
              <span class="asn-acct-lost" v-else-if="loginIncomplete(a)">{{ INCOMPLETE_LABEL }}</span>
              <slot name="auth-side" v-if="s.key === 'claude'" :dev="dev" :account="a"></slot>
            </span>
            <asn-status v-if="a.authState" :kind="a.authState.kind" :text="a.authState.text"></asn-status>
            <slot name="auth-row" v-if="s.key === 'claude'" :dev="dev" :account="a"></slot>
          </li>
        </ul>
        <slot name="auth-new" v-if="s.key === 'claude'" :dev="dev"></slot>
      </section>
      <slot name="auth-more" :dev="dev"></slot>
    </div>`,
}
