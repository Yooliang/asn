import { AsnButton, AsnActions, AsnStatus } from '../lib/core/ui-kit.mjs'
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
        <div class="m-dv-sbtns"><button type="button" class="m-btn" @click="$emit('no')">{{ cancel }}</button><button type="button" class="m-btn m-dv-danger" :disabled="busy" @click="$emit('yes')">{{ yes }}</button></div>
      </div>
      <button type="button" class="m-btn m-dv-danger" v-else :disabled="busy" @click="$emit('ask')">{{ reaccept }}</button>
    </div>`,
}

export const AsnPeerFingerprint = {
  name: 'AsnPeerFingerprint',
  components: { FpMark },
  props: {
    known: { type: Object, required: true },          // 這台認得的紀錄（手機 curKnown：confirmed、要顯示的指紋、node…；第一次見到寫在詳情的平台區，#2983）
    caps: { type: Object, default: () => ({}) },      // 平台能力表（只看 biometric、qrScan，布林）
    busy: { type: Boolean, default: false },          // 處理中：確認鈕不能按（手機 kp.busy || vp.busy）
    texts: { type: Object, default: () => ({}) },     // 字（手機的 KNOWN_TEXT：fpLabel、confirmButton）
  },
  emits: ['confirm'],
  setup(props) {
    const { computed } = globalThis.Vue
    const canConfirm = computed(() => Boolean(props.caps && (props.caps.biometric === true || props.caps.qrScan === true)))   // 有生物辨識或掃 QR 才有辦法本人確認指紋
    const mark = computed(() => phoneFpMark(props.known))
    return { canConfirm, mark }
  },
  template: `<p class="m-dv-fprow" v-if="known.confirmed"><fp-mark kind="confirmed" :label="mark.label"></fp-mark><span>{{ mark.label }}</span><template v-if="known.fpShow"> <code class="m-dv-fp" :aria-label="texts.fpLabel">{{ known.fpShow }}</code></template></p>
    <p class="m-dv-fprow" v-else><fp-mark kind="unconfirmed" :label="mark.label"></fp-mark><span>{{ mark.label }}</span> <button class="m-btn" type="button" v-if="!known.confirmed && canConfirm" :disabled="busy" @click="$emit('confirm')">{{ texts.confirmButton }}</button></p>`,
}

export const AsnForgetConfirm = {
  name: 'AsnForgetConfirm',
  components: { AsnDialog, AsnButton, AsnActions },
  props: {
    box: { type: Object, required: true },            // 要問的內容 { title, text, yes }（lib/device/known-peers.mjs 的 createForgetConfirm 算出來的）
    cancel: { type: String, default: '' },            // 「取消」鈕的字
  },
  emits: ['yes', 'no'],
  template: `<asn-dialog :title="box.title" initial-focus=".forget-cancel" @close="$emit('no')">
      <p class="launch-notice-body">{{ box.text }}</p>
      <asn-actions class="partner-actions">
        <asn-button class="forget-cancel" @click="$emit('no')">{{ cancel }}</asn-button>
        <asn-button state="danger" @click="$emit('yes')">{{ box.yes }}</asn-button>
      </asn-actions>
    </asn-dialog>`,
}

export const AsnPeerVerify = {
  name: 'AsnPeerVerify',
  props: {
    vp: { type: Object, required: true },
    fs: { type: Object, required: true },
    title: { type: String, default: '' },
    body: { type: String, default: '' },
    texts: { type: Object, default: () => ({}) },
    showTexts: { type: Object, default: () => ({}) },
  },
  emits: ['method-close', 'fp-start', 'pick-instead', 'fp-end', 'fp-scan', 'fp-retry', 'choose', 'sheet-close'],
  template: `<div class="m-ops" v-if="vp.method && vp.cur && !vp.sheet && fs.phase === 'idle'" @click.self="$emit('method-close')">
      <section class="m-ops-panel" role="dialog" aria-modal="true" :aria-label="title">
        <h2 class="m-ops-h">{{ title }}</h2>
        <p class="m-note m-peer-body">{{ texts.methodBody }}</p>
        <button type="button" class="m-btn m-btn-big m-fps-go" :disabled="vp.busy" @click="$emit('fp-start')">{{ texts.scanButton }}</button>
        <button type="button" class="m-btn" :disabled="vp.busy" @click="$emit('pick-instead')">{{ texts.scanFallback }}</button>
        <button type="button" class="m-btn m-ops-cancel" :disabled="vp.busy" @click="$emit('method-close')">{{ texts.cancel }}</button>
      </section>
    </div>
    <div class="m-ops" v-if="vp.method && vp.cur && !vp.sheet && fs.phase !== 'idle'">
      <section :class="['m-ops-panel', 'm-fps', 'm-fps-' + fs.phase]" role="dialog" aria-modal="true" :aria-label="title">
        <h2 class="m-ops-h">{{ title }}</h2>
        <template v-if="fs.phase === 'wait'">
          <span class="m-fps-spin" aria-hidden="true"></span>
          <p class="m-note m-peer-body m-fps-msg" role="status">{{ showTexts.wait }}</p>
          <p class="m-fps-sub" v-if="fs.note" role="status">{{ fs.note }}</p>
          <p class="m-fps-sub">{{ showTexts.waitNote }}</p>
          <button type="button" class="m-btn m-ops-cancel" @click="$emit('fp-end')">{{ showTexts.cancel }}</button>
        </template>
        <template v-else-if="fs.phase === 'shown'">
          <p class="m-note m-peer-body m-fps-msg" role="status">{{ showTexts.shown }}</p>
          <div class="m-fps-row">
            <button type="button" class="m-btn m-btn-big m-fps-scan" :disabled="vp.busy" @click="$emit('fp-scan')">{{ texts.scanButton }}</button>
            <button type="button" class="m-btn m-ops-cancel" :disabled="vp.busy" @click="$emit('fp-end')">{{ showTexts.cancel }}</button>
          </div>
        </template>
        <template v-else-if="fs.phase === 'noreply'">
          <p class="m-note m-peer-body m-fps-msg" role="alert"><b>{{ showTexts.noReplyHead }}</b><br>{{ showTexts.noReplyBody }}</p>
          <div class="m-fps-row">
            <button type="button" class="m-btn m-btn-big m-fps-retry" @click="$emit('fp-retry')">{{ showTexts.retry }}</button>
            <button type="button" class="m-btn m-ops-cancel" @click="$emit('fp-end')">{{ showTexts.cancel }}</button>
          </div>
        </template>
        <template v-else>
          <p class="m-note m-peer-body m-fps-msg" role="alert">{{ fs.phase === 'pc_cancelled' ? showTexts.pcCancelled : showTexts.old }}</p>
          <button type="button" class="m-btn m-ops-cancel" @click="$emit('fp-end')">{{ showTexts.ok }}</button>
        </template>
      </section>
    </div>
    <div class="m-ops" v-if="vp.sheet && vp.cur && vp.ch" @click.self="$emit('sheet-close')">
      <section class="m-ops-panel" role="dialog" aria-modal="true" :aria-label="title">
        <h2 class="m-ops-h">{{ title }}</h2>
        <p class="m-note m-peer-body">{{ body }}</p>
        <p class="m-err" v-if="vp.error" role="alert">{{ vp.error }}</p>
        <button type="button" class="m-btn m-btn-big m-peer-opt" v-for="(o, i) in vp.ch.options" :key="i" :disabled="vp.busy" @click="$emit('choose', i)">{{ o }}</button>
        <button type="button" class="m-btn" :disabled="vp.busy" @click="$emit('choose', -1)">{{ texts.noneOption }}</button>
        <button type="button" class="m-btn m-ops-cancel" :disabled="vp.busy" @click="$emit('sheet-close')">{{ texts.cancel }}</button>
      </section>
    </div>`,
}
