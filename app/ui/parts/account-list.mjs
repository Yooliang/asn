import { vendorIconSvg } from '../lib/roster/vendor-icons.mjs'
import { ACCOUNT_LIST_TEXT, ADD_BUTTON_TEXT, ADD_PICK_TEXT, CLOUD_PAIR_VENDORS, accountAccordionOn } from '../lib/account/account-roster.mjs'
import { AsnButton, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnAddPickDrawer } from './add-pick-drawer.mjs'
import { useStack } from './layout.mjs'

export const ACCOUNT_LIST_LAYOUTS = Object.freeze(['split', 'stack'])

export const AsnAccountList = {
  name: 'AsnAccountList',
  components: { AsnButton, AsnStatus, AsnAddPickDrawer },
  props: {
    layout: { type: String, default: 'split' },
    vendors: { type: Array, default: () => [] },
    title: { type: String, default: '' },
    empty: { type: String, default: '' },
    notices: { type: Array, default: () => [] },
    pairable: { type: Boolean, default: false },
    deviceCount: { type: Number, default: 0 },
    addsDevice: { type: Boolean, default: false },
    openVendors: { type: Array, default: () => [] },
    addPick: { type: Object, default: null },
  },
  emits: ['add', 'add-pc', 'open-change'],
  setup(props, { emit }) {
    const { computed, ref, watch, onBeforeUnmount } = globalThis.Vue
    const accountCount = computed(() => props.vendors.reduce((n, v) => n + (v.accounts?.length ?? 0), 0))
    const accordion = computed(() => accountAccordionOn({ accounts: accountCount.value, devices: props.deviceCount }))
    const openKeys = ref(new Set(props.openVendors))
    const isOpen = v => !accordion.value || openKeys.value.has(v.key)
    const toggle = v => {
      if (!accordion.value) return
      const next = new Set(openKeys.value)
      if (next.has(v.key)) next.delete(v.key)
      else next.add(v.key)
      openKeys.value = next
      emit('open-change', [...next])
    }
    const stack = useStack(props)
    const canAdd = v => props.pairable && CLOUD_PAIR_VENDORS.includes(v.key)
    const adds = v => {
      if (!props.addsDevice) return [{ event: 'add', kind: null, text: ACCOUNT_LIST_TEXT.add, name: ACCOUNT_LIST_TEXT.addLabel(v.label) }]
      if (props.addPick && stack.value) return [{ event: 'pick', kind: 'pick', text: ACCOUNT_LIST_TEXT.add, name: ADD_PICK_TEXT.title(v.label) }]
      return [['add-pc', 'pc'], ['add', 'agent']].map(([event, kind]) => ({ event, kind, text: ADD_BUTTON_TEXT[kind], name: `${ADD_BUTTON_TEXT[kind]}（${v.label}）` }))
    }
    const emptyText = v => (canAdd(v) && !props.addsDevice ? ACCOUNT_LIST_TEXT.emptyPair : ACCOUNT_LIST_TEXT.empty)
    const pickable = key => props.vendors.some(x => x.key === key && canAdd(x))
    watch([() => props.addPick?.st.vendor, stack, () => props.pairable, () => props.vendors], () => {
      const key = props.addPick?.st.vendor
      if (key && (!stack.value || !pickable(key))) props.addPick.close()
    })
    onBeforeUnmount(() => props.addPick?.close())
    const pickLabel = computed(() => props.vendors.find(v => v.key === props.addPick?.st.vendor)?.label ?? '')
    const addClick = (b, v) => { if (b.event === 'pick') props.addPick.open(v.key); else emit(b.event, v.key) }
    const choose = kind => props.addPick.choose(vendor => emit(kind === 'pc' ? 'add-pc' : 'add', vendor))
    return { stack, pickLabel, addClick, choose, vendorIconSvg, accordion, isOpen, toggle, canAdd, adds, emptyText, T: ACCOUNT_LIST_TEXT }
  },
  template: `<section v-if="!stack" class="dv-my" :aria-label="title">
      <small v-if="empty">{{ empty }}</small>
      <div class="dv-lostlist" v-if="notices.length"><asn-status v-for="n in notices" :key="n.key" kind="warn" :text="n.text"></asn-status></div>
      <div class="dv-my-v" v-for="v in vendors" :key="v.key" :data-vendor="v.key">
        <header class="dv-vh">
          <asn-button class="dv-vtoggle" v-if="accordion" :aria-expanded="String(isOpen(v))" :aria-label="isOpen(v) ? T.collapse(v.label) : T.expand(v.label)" @click="toggle(v)"><span class="dv-vicon" aria-hidden="true" v-html="vendorIconSvg(v.key)"></span><b>{{ v.label }}</b><span class="dv-vchev" aria-hidden="true">{{ isOpen(v) ? '▾' : '▸' }}</span></asn-button>
          <template v-else><span class="dv-vicon" aria-hidden="true" v-html="vendorIconSvg(v.key)"></span><b>{{ v.label }}</b></template>
          <span data-addbar v-if="canAdd(v)"><asn-button class="dv-vadd" v-for="b in adds(v)" :key="b.event" :data-adds="b.kind" :aria-label="b.name" :title="b.name" @click="$emit(b.event, v.key)">{{ b.text }}</asn-button></span>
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
      <div class="dv-lostlist" v-if="notices.length"><asn-status v-for="n in notices" :key="n.key" kind="warn" :text="n.text"></asn-status></div>
      <div class="m-dv-my-v" v-for="v in vendors" :key="v.key" :data-vendor="v.key">
        <header class="m-dv-vh">
          <asn-button class="m-dv-vtoggle" v-if="accordion" :aria-expanded="String(isOpen(v))" :aria-label="isOpen(v) ? T.collapse(v.label) : T.expand(v.label)" @click="toggle(v)"><span class="m-dv-vi" aria-hidden="true" v-html="vendorIconSvg(v.key)"></span><b>{{ v.label }}</b><span class="m-dv-vchev" aria-hidden="true">{{ isOpen(v) ? '▾' : '▸' }}</span></asn-button>
          <template v-else><span class="m-dv-vi" aria-hidden="true" v-html="vendorIconSvg(v.key)"></span><b>{{ v.label }}</b></template>
          <span data-addbar v-if="canAdd(v)"><asn-button class="m-dv-vadd" v-for="b in adds(v)" :key="b.event" :data-adds="b.kind" :aria-label="b.name" :title="b.name" @click="addClick(b, v)">{{ b.text }}</asn-button></span>
        </header>
        <ul class="m-dv-accts" v-if="isOpen(v)">
          <li class="m-dv-vempty" v-if="!v.accounts.length">{{ emptyText(v) }}</li>
          <slot name="card" v-for="a in v.accounts" :key="a.account" :vendor="v" :acct="a"></slot>
        </ul>
      </div>
      <slot></slot>
      <asn-add-pick-drawer v-if="addPick && addPick.st.vendor" :label="pickLabel" @pick="choose" @close="addPick.close()"></asn-add-pick-drawer>
    </section>`,
}
