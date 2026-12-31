import { AsnButton, AsnActions, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnDialog } from '../lib/core/dialog.mjs'
import { FpMark, phoneFpMark } from '../lib/device/fp-mark.mjs'
import { useStack } from './layout.mjs'

export const PEER_BLOCKED_LAYOUTS = Object.freeze(['split', 'stack'])

export const AsnPeerBlocked = {
  name: 'AsnPeerBlocked',
  components: { AsnButton, AsnActions, AsnStatus },
  props: {
    layout: { type: String, default: 'split' },
    notice: { type: String, default: '' },
    reaccept: { type: String, default: '' },
    busy: { type: Boolean, default: false },
    confirming: { type: Boolean, default: false },
    confirmText: { type: String, default: '' },
    cancel: { type: String, default: '' },
    yes: { type: String, default: '' },
  },
  emits: ['ask', 'yes', 'no'],
  setup(props) {
    return { stack: useStack(props) }
  },
  template: `<div class="dv-block" role="alert" v-if="!stack">
      <asn-status kind="fail" :text="notice"></asn-status>
      <asn-actions class="dv-card-act"><asn-button state="danger" class="dv-reaccept" :disabled="busy" @click="$emit('ask')">{{ reaccept }}</asn-button></asn-actions>
    </div>
    <div class="m-dv-block" role="alert" v-else>
      <asn-status kind="fail" :text="notice"></asn-status>
      <div class="m-dv-confirm" role="alertdialog" v-if="confirming">
        <p>{{ confirmText }}</p>
        <div class="m-dv-sbtns"><asn-button @click="$emit('no')">{{ cancel }}</asn-button><asn-button state="danger" :disabled="busy" @click="$emit('yes')">{{ yes }}</asn-button></div>
      </div>
      <asn-button state="danger" v-else :disabled="busy" @click="$emit('ask')">{{ reaccept }}</asn-button>
    </div>`,
}

export const AsnPeerFingerprint = {
  name: 'AsnPeerFingerprint',
  components: { FpMark, AsnButton },
  props: {
    known: { type: Object, required: true },
    caps: { type: Object, default: () => ({}) },
    busy: { type: Boolean, default: false },
    texts: { type: Object, default: () => ({}) },
  },
  emits: ['confirm'],
  setup(props) {
    const { computed } = globalThis.Vue
    const canConfirm = computed(() => Boolean(props.caps && props.caps.biometric === true))
    const mark = computed(() => phoneFpMark(props.known))
    return { canConfirm, mark }
  },
  template: `<p class="m-dv-fprow" v-if="known.confirmed"><fp-mark kind="confirmed" :label="mark.label"></fp-mark><span>{{ mark.label }}</span><template v-if="known.fpShow"> <code class="m-dv-fp" :aria-label="texts.fpLabel">{{ known.fpShow }}</code></template></p>
    <p class="m-dv-fprow" v-else><fp-mark kind="unconfirmed" :label="mark.label"></fp-mark><span>{{ mark.label }}</span> <asn-button v-if="!known.confirmed && canConfirm" :disabled="busy" @click="$emit('confirm')">{{ texts.confirmButton }}</asn-button></p>`,
}

export const AsnForgetConfirm = {
  name: 'AsnForgetConfirm',
  components: { AsnDialog, AsnButton, AsnActions, AsnNote },
  props: {
    box: { type: Object, required: true },
    cancel: { type: String, default: '' },
    layout: { type: String, default: 'split' },
  },
  emits: ['yes', 'no'],
  template: `<asn-dialog :title="box.title" :layout="layout" show-title initial-focus=".forget-cancel" @close="$emit('no')">
      <asn-note class="keep-lines">{{ box.text }}</asn-note>
      <asn-actions class="partner-actions">
        <asn-button class="forget-cancel" @click="$emit('no')">{{ cancel }}</asn-button>
        <asn-button state="danger" @click="$emit('yes')">{{ box.yes }}</asn-button>
      </asn-actions>
    </asn-dialog>`,
}

export const AsnPeerVerify = {
  name: 'AsnPeerVerify',
  components: { AsnButton, AsnNote, AsnStatus, AsnDialog },
  props: {
    vp: { type: Object, required: true },
    title: { type: String, default: '' },
    body: { type: String, default: '' },
    texts: { type: Object, default: () => ({}) },
  },
  emits: ['choose', 'sheet-close'],
  template: `<asn-dialog v-if="vp.sheet && vp.cur && vp.ch" layout="stack" :title="title" :busy="vp.busy" @close="$emit('sheet-close')">
        <h2 class="m-ops-h">{{ title }}</h2>
        <asn-note class="m-peer-body">{{ body }}</asn-note>
        <asn-status kind="fail" v-if="vp.error" role="alert" :text="vp.error"></asn-status>
        <asn-button class="m-peer-opt m-btn-big" v-for="(o, i) in vp.ch.options" :key="i" :disabled="vp.busy" @click="$emit('choose', i)">{{ o }}</asn-button>
        <asn-button :disabled="vp.busy" @click="$emit('choose', -1)">{{ texts.noneOption }}</asn-button>
        <asn-button class="m-ops-cancel" :disabled="vp.busy" @click="$emit('sheet-close')">{{ texts.cancel }}</asn-button>
    </asn-dialog>`,
}
