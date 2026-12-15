import { vendorIconSvg } from '../lib/roster/vendor-icons.mjs'
import { ACCOUNT_LIST_TEXT, CLOUD_PAIR_VENDORS, accountAccordionOn } from '../lib/account/account-roster.mjs'
import { AsnButton } from '../lib/core/ui-kit.mjs'
import { useStack } from './layout.mjs'

export const ACCOUNT_LIST_LAYOUTS = Object.freeze(['split', 'stack'])

export const AsnAccountList = {
  name: 'AsnAccountList',
  components: { AsnButton },
  props: {
    layout: { type: String, default: 'split' },
    vendors: { type: Array, default: () => [] },
    title: { type: String, default: '' },
    empty: { type: String, default: '' },
    notices: { type: Array, default: () => [] },
    pairable: { type: Boolean, default: false },
    deviceCount: { type: Number, default: 0 },
  },
  emits: ['add'],
  setup(props) {
    const { computed, ref } = globalThis.Vue
    const accountCount = computed(() => props.vendors.reduce((n, v) => n + (v.accounts?.length ?? 0), 0))
    const accordion = computed(() => accountAccordionOn({ accounts: accountCount.value, devices: props.deviceCount }))
    const openKeys = ref(null)
    const isOpen = v => !accordion.value || (openKeys.value ? openKeys.value.has(v.key) : false)
    const toggle = v => {
      if (!accordion.value) return
      const next = new Set(openKeys.value ?? [])
      if (next.has(v.key)) next.delete(v.key)
      else next.add(v.key)
      openKeys.value = next
    }
    const canAdd = v => props.pairable && CLOUD_PAIR_VENDORS.includes(v.key)
    const emptyText = v => (canAdd(v) ? ACCOUNT_LIST_TEXT.emptyPair : ACCOUNT_LIST_TEXT.empty)
    return { stack: useStack(props), vendorIconSvg, accordion, isOpen, toggle, canAdd, emptyText, T: ACCOUNT_LIST_TEXT }
  },
  template: `<section v-if="!stack" class="dv-my" :aria-label="title">
      <small v-if="empty">{{ empty }}</small>
      <ul class="dv-lostnotes" role="status" v-if="notices.length"><li v-for="n in notices" :key="n.key">{{ n.text }}</li></ul>
      <div class="dv-my-v" v-for="v in vendors" :key="v.key" :data-vendor="v.key">
        <header class="dv-vh">
          <asn-button class="dv-vtoggle" v-if="accordion" :aria-expanded="String(isOpen(v))" :aria-label="isOpen(v) ? T.collapse(v.label) : T.expand(v.label)" @click="toggle(v)"><span class="dv-vicon" aria-hidden="true" v-html="vendorIconSvg(v.key)"></span><b>{{ v.label }}</b><span class="dv-vchev" aria-hidden="true">{{ isOpen(v) ? '▾' : '▸' }}</span></asn-button>
          <template v-else><span class="dv-vicon" aria-hidden="true" v-html="vendorIconSvg(v.key)"></span><b>{{ v.label }}</b></template>
          <asn-button class="dv-vadd" v-if="canAdd(v)" :aria-label="T.addLabel(v.label)" :title="T.addLabel(v.label)" @click="$emit('add', v.key)">{{ T.add }}</asn-button>
        </header>
        <ul class="dv-accts" v-if="isOpen(v)">
          <li class="dv-vempty" v-if="!v.accounts.length">{{ emptyText(v) }}</li>
          <slot name="card" v-for="a in v.accounts" :key="a.account" :vendor="v" :acct="a"></slot>
        </ul>
      </div>
      <slot></slot>
    </section>
    <section v-else class="m-dv-my" role="region" :aria-label="title">
      <p class="m-fine" v-if="empty">{{ empty }}</p>
      <ul class="m-dv-lostnotes" role="status" v-if="notices.length"><li v-for="n in notices" :key="n.key">{{ n.text }}</li></ul>
      <div class="m-dv-my-v" v-for="v in vendors" :key="v.key" :data-vendor="v.key">
        <header class="m-dv-vh">
          <asn-button class="m-dv-vtoggle" v-if="accordion" :aria-expanded="String(isOpen(v))" :aria-label="isOpen(v) ? T.collapse(v.label) : T.expand(v.label)" @click="toggle(v)"><span class="m-dv-vi" aria-hidden="true" v-html="vendorIconSvg(v.key)"></span><b>{{ v.label }}</b><span class="m-dv-vchev" aria-hidden="true">{{ isOpen(v) ? '▾' : '▸' }}</span></asn-button>
          <template v-else><span class="m-dv-vi" aria-hidden="true" v-html="vendorIconSvg(v.key)"></span><b>{{ v.label }}</b></template>
          <asn-button class="m-dv-vadd" v-if="canAdd(v)" :aria-label="T.addLabel(v.label)" :title="T.addLabel(v.label)" @click="$emit('add', v.key)">{{ T.add }}</asn-button>
        </header>
        <ul class="m-dv-accts" v-if="isOpen(v)">
          <li class="m-dv-vempty" v-if="!v.accounts.length">{{ emptyText(v) }}</li>
          <slot name="card" v-for="a in v.accounts" :key="a.account" :vendor="v" :acct="a"></slot>
        </ul>
      </div>
      <slot></slot>
    </section>`,
}
