import { AsnButton, AsnStatus } from '../lib/core/ui-kit.mjs'
import { LOGIN_LOST_TEXT, SUB_LAPSED_TEXT, DEVICE_BUTTON_TEXT, DEVICE_ROW_TEXT, CLOUD_SLOT_TEXT, CLOUD_PAIR_VENDORS, cloudTitleOf } from '../lib/account/account-roster.mjs'
import { PLAN_UNKNOWN, planLabel } from '../lib/account/account-quota.mjs'
import { quotaRingView } from '../lib/account/quota-ring.mjs'
import { AsnQuotaRing } from './quota-ring.mjs'
import { accountCardKey, accountStatusOf } from '../lib/device/device-account-lines.mjs'
import { useLayout } from './layout.mjs'

export const HOLD_MS = 500
export const SHOW_MS = 2500

export const AsnAccountCard = {
  name: 'AsnAccountCard',
  components: { AsnButton, AsnStatus, AsnQuotaRing },
  props: {
    vendor: { type: String, required: true },
    acct: { type: Object, required: true },
    rows: { type: Array, default: () => [] },
    loginLost: { type: Boolean, default: false },
    busy: { type: Boolean, default: false },
    layout: { type: String, default: 'split' },
    resultOf: { type: Function, default: () => null },
    reloginLabel: { type: String, default: '' },
    reloginDisabled: { type: Function, default: () => false },
    cloud: { type: Object, default: null },
    pairable: { type: Boolean, default: false },
  },
  emits: ['switch', 'relogin', 'pair', 'partners'],
  setup(props) {
    const { computed, ref, onBeforeUnmount } = globalThis.Vue
    const { lay } = useLayout(props)
    const quota = computed(() => props.acct.quota ?? {})
    const view = computed(() => quotaRingView(quota.value, { loginLost: props.loginLost, subLapsed: props.acct.subLapsed === true }))
    const status = computed(() => accountStatusOf({ loginLost: props.loginLost, subLapsed: props.acct.subLapsed === true, exhausted: quota.value.exhausted === true }))
    const plan = computed(() => planLabel(props.acct.plan) || PLAN_UNKNOWN)
    const cardKey = computed(() => accountCardKey(props.vendor, props.acct.account))
    const ring = computed(() => (view.value.kind === 'ring' ? view.value.ring : null))
    const heading = computed(() => (ring.value ? ring.value.label : view.value.title))
    const subline = computed(() => (ring.value ? ring.value.reset : view.value.sub))
    const ageOf = b => (quota.value.ageLabel && (quota.value.readNodes || []).includes(b.node) ? quota.value.ageLabel : '')
    const whyId = b => `asn-acct-why-${props.vendor}-${props.acct.account}-${b.node}`
    const tipNode = ref('')
    let holdTimer = 0, hideTimer = 0
    const clearTimers = () => { clearTimeout(holdTimer); clearTimeout(hideTimer); holdTimer = 0; hideTimer = 0 }
    const showTip = node => { clearTimeout(hideTimer); tipNode.value = node }
    const hideTip = () => { clearTimers(); tipNode.value = '' }
    const holdThen = (node, after) => { clearTimeout(holdTimer); holdTimer = setTimeout(() => { holdTimer = 0; showTip(node); after?.() }, HOLD_MS) }
    const hoverIn = (node, ev) => { if (ev?.pointerType === 'mouse' || ev?.pointerType === undefined) holdThen(node) }
    const hoverOut = ev => { if (ev?.pointerType === 'mouse' || ev?.pointerType === undefined) hideTip() }
    const pressDown = (node, ev) => { if (ev?.pointerType !== 'mouse') holdThen(node, () => { hideTimer = setTimeout(hideTip, SHOW_MS) }) }
    const pressUp = () => { clearTimeout(holdTimer); holdTimer = 0 }
    onBeforeUnmount(clearTimers)
    const pairableVendor = computed(() => CLOUD_PAIR_VENDORS.includes(props.vendor))
    const hasCloud = computed(() => Boolean(props.cloud) || pairableVendor.value)
    const cloudTitle = computed(() => cloudTitleOf(props.vendor))
    return { hasCloud, pairableVendor, cloudTitle, lay, view, status, plan, cardKey, ring, heading, subline, ageOf, whyId, tipNode, showTip, hideTip, hoverIn, hoverOut, pressDown, pressUp, CLOUD_SLOT_TEXT, LOGIN_LOST_TEXT, SUB_LAPSED_TEXT, DEVICE_BUTTON_TEXT, DEVICE_ROW_TEXT }
  },
  template: `<li :class="['asn-acct', lay]" :data-acct-card="cardKey" :data-status="status">
    <header class="asn-acct-head">
      <span class="asn-acct-mail" :title="acct.account">{{ acct.account }}</span>
      <span class="asn-acct-tags">
        <span class="asn-tag-fail" v-if="acct.subLapsed">{{ SUB_LAPSED_TEXT.tag }}</span>
        <span class="asn-acct-plan" v-else>{{ plan }}</span>
        <span class="asn-acct-lost" v-if="loginLost">{{ LOGIN_LOST_TEXT.tag }}</span>
        <slot name="menu"></slot>
      </span>
    </header>
    <div class="asn-acct-body">
      <div :class="['asn-acct-quota', { 'is-stale': view.stale }]">
        <asn-quota-ring :pct="ring ? ring.pct : null" :level="ring ? ring.level : ''" :aria="ring ? ring.aria : view.aria"></asn-quota-ring>
        <b class="asn-acct-qname" v-if="heading">{{ heading }}</b>
        <span class="asn-acct-qreset" v-if="subline">{{ subline }}</span>
        <div :class="['asn-acct-five', 'lv-' + view.bar.level]" v-if="view.bar">
          <span class="asn-acct-five-top"><span>{{ view.bar.label }}</span><b>{{ view.bar.pct }}%</b></span>
          <div class="asn-acct-five-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="view.bar.pct" :aria-label="view.bar.aria"><span class="asn-acct-five-fill" :style="{ width: view.bar.pct + '%' }"></span></div>
          <span class="asn-acct-qreset" v-if="view.bar.reset">{{ view.bar.reset }}</span>
        </div>
        <small class="asn-acct-fivegone" v-if="view.note">{{ view.note }}</small>
      </div>
      <div class="asn-acct-devs" v-if="rows.length || hasCloud" role="group" :aria-label="DEVICE_BUTTON_TEXT.group + ' ' + acct.account">
        <div v-if="hasCloud" :class="['asn-acct-cloud', cloud ? (cloud.online ? 'is-on' : 'is-off') : 'is-empty']" :data-cloud="cloud ? cloud.node : ''">
          <span class="asn-acct-devname">
            <span class="asn-acct-devn" v-if="cloud"><span class="asn-acct-devlabel asn-acct-cloudname" :title="cloud.label">{{ cloud.label }}</span><span class="asn-acct-age" v-if="cloud.ageLabel">{{ cloud.ageLabel }}</span><i class="asn-acct-clouddot" role="img" :title="cloud.text" :aria-label="cloud.text"></i></span>
            <span class="asn-acct-devn" v-else><span class="asn-acct-devlabel asn-acct-cloudtitle" :title="cloudTitle">{{ cloudTitle }}</span><span class="asn-acct-cloudstate">{{ CLOUD_SLOT_TEXT.empty }}</span></span>
          </span>
          <asn-button fixed class="asn-acct-cloudpartners" v-if="cloud && pairable" :disabled="busy" :aria-label="CLOUD_SLOT_TEXT.partners + ' ' + cloud.label" @click="$emit('partners', { node: cloud.node, label: cloud.label, vendor })">{{ CLOUD_SLOT_TEXT.partners }}</asn-button>
          <asn-button fixed class="asn-acct-cloudpair" v-if="pairable && pairableVendor" :disabled="busy" :aria-label="(cloud ? CLOUD_SLOT_TEXT.pairAgain : CLOUD_SLOT_TEXT.pair) + ' ' + acct.account" @click="$emit('pair', { vendor, account: acct.account, again: Boolean(cloud) })">{{ cloud ? CLOUD_SLOT_TEXT.pairAgain : CLOUD_SLOT_TEXT.pair }}</asn-button>
        </div>
        <div :class="['asn-acct-devrow', { lost: (b.state === 'relogin' || b.state === 'expired') && b.authState?.phase !== 'pending' }]" v-for="b in rows" :key="b.node">
          <div class="asn-acct-dev">
            <span class="asn-acct-devname">
              <span class="asn-acct-devn"><span class="asn-acct-devlabel">{{ b.label }}</span><template v-if="ageOf(b)"><span class="asn-acct-age" tabindex="0" :aria-label="DEVICE_ROW_TEXT.readTip + '：' + ageOf(b)" @focus="showTip(b.node)" @blur="hideTip" @pointerenter="hoverIn(b.node, $event)" @pointerleave="hoverOut($event)" @pointerdown="pressDown(b.node, $event)" @pointerup="pressUp" @pointercancel="pressUp" @contextmenu.prevent>{{ ageOf(b) }}</span><span class="asn-acct-bubble" role="tooltip" v-if="tipNode === b.node">{{ DEVICE_ROW_TEXT.readTip }}</span></template></span>
              <small class="asn-acct-reason" v-if="b.reason" :id="whyId(b)">{{ b.reason }}</small>
            </span>
            <asn-button fixed class="dv-devbtn" v-if="b.state !== 'expired' && b.state !== 'relogin'" :state="b.look === 'switch' ? '' : b.look" :disabled="b.state !== 'switch' || busy" :aria-describedby="b.reason ? whyId(b) : null" @click="$emit('switch', b)">{{ DEVICE_ROW_TEXT[b.state] }}</asn-button>
            <asn-button fixed class="dv-devbtn dv-relogin-btn" :state="b.state" v-else-if="b.state === 'relogin'" :disabled="busy || reloginDisabled(b) || b.authState?.phase === 'pending'" @click="$emit('relogin', b)">{{ reloginLabel || LOGIN_LOST_TEXT.button }}</asn-button>
          </div>
          <small class="asn-acct-quotafail" v-if="b.quotaNote">{{ b.quotaNote }}</small>
          <asn-status v-if="b.authState" :kind="b.authState.kind" :text="b.authState.text"></asn-status>
          <slot name="dev-extra" :b="b"></slot>
          <asn-status v-if="resultOf(b.node)" :kind="resultOf(b.node).kind" :text="resultOf(b.node).text"></asn-status>
          <asn-button fixed class="dv-devcancel" v-if="resultOf(b.node)?.cancel" :aria-label="resultOf(b.node).cancel.aria" @click="resultOf(b.node).cancel.run()">{{ resultOf(b.node).cancel.label }}</asn-button>
        </div>
      </div>
    </div>
    <slot name="foot"></slot>
  </li>`,
}

const PRESSABLE = Object.freeze(['switch', 'busy', 'blocked', 'offline'])

export const AsnAccountSwitch = {
  name: 'AsnAccountSwitch',
  components: { AsnButton },
  props: { row: { type: Object, default: null }, busy: { type: Boolean, default: false } },
  emits: ['switch'],
  setup(props) {
    const { computed } = globalThis.Vue
    return { DEVICE_ROW_TEXT, shown: computed(() => PRESSABLE.includes(props.row?.state)) }
  },
  template: `<template v-if="shown">
      <small v-if="row.reason">{{ row.reason }}</small>
      <asn-button fixed class="dv-devbtn" :state="row.look === 'switch' ? '' : row.look" :disabled="row.state !== 'switch' || busy" @click="$emit('switch', row)">{{ DEVICE_ROW_TEXT[row.state] }}</asn-button>
    </template>`,
}

export const AsnAccountSwitchResult = {
  name: 'AsnAccountSwitchResult',
  components: { AsnButton, AsnStatus },
  props: { result: { type: Object, default: null } },
  template: `<template v-if="result">
      <asn-status :kind="result.kind" :text="result.text"></asn-status>
      <asn-button fixed class="dv-devcancel" v-if="result.cancel" :aria-label="result.cancel.aria" @click="result.cancel.run()">{{ result.cancel.label }}</asn-button>
    </template>`,
}
