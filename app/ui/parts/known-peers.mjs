// 「認得的電腦」的三塊共用畫面（#1763 C7b-2a，規格 U10）：電腦設定（lib/settings/settings-panel.mjs）與手機設定（m.html）原本各刻一份，現在用同一組元件。
//   AsnPeerBlocked＝被擋下（指紋對不上）的提示與「重新認這台」；AsnPeerFingerprint＝手機設備詳情的指紋列；AsnForgetConfirm＝電腦「忘記／重新接受」的確認框。
// 只負責畫與發事件：不碰 Tauri、不存任何東西，也不呼叫任何後端。忘記、重新接受、生物辨識、指紋確認的邏輯一行都沒動，仍在各殼：
//   電腦＝lib/device/known-peers.mjs 的 createForgetConfirm（ask／askReaccept／yes／no，yes 才送 act('known-forget', id)）；
//   手機＝m.js 的 reacceptAsk／reacceptNo／reacceptYes（reacceptYes 才呼叫 forgetKnown）、confirmKnown（仍用 lib/mobile/mobile-confirm.mjs，那個檔與 lib/notice/hold-press.mjs 這一張一行都沒動）。
// 電腦與手機的差異由版面（platform-attrs 的 layout）與平台能力（shells/caps-*.mjs 的 biometric／qrScan，布林）決定，不新增能力名稱：
//   split＝電腦（提示下面一顆危險鈕，按了開確認框）；stack＝手機（提示下面一顆危險鈕，按了就地換成確認）。
//   AsnPeerFingerprint 的「確認」鈕只在平台有本人確認的辦法（生物辨識或掃 QR）時才畫：手機（caps-android）兩個都是 true，所以畫面跟搬家前逐字相同；電腦（caps-desktop）兩個都是 false，
//   而電腦本來就沒有這一列（電腦的「連線安全」卡在 AsnDeviceDetail 裡只有指紋與第一次連線，沒有確認鈕），所以電腦不使用這個元件。
// 沿用原本的 class，沒有新增或刪除 CSS。
import { AsnButton, AsnActions } from '../lib/core/ui-kit.mjs'
import { AsnDialog } from '../lib/core/dialog.mjs'
import { FpMark, phoneFpMark } from '../lib/device/fp-mark.mjs'
import { useStack } from './layout.mjs'

export const PEER_BLOCKED_LAYOUTS = Object.freeze(['split', 'stack'])

export const AsnPeerBlocked = {
  name: 'AsnPeerBlocked',
  components: { AsnButton, AsnActions },
  props: {
    layout: { type: String, default: 'split' },       // split＝電腦、stack＝手機（填別的值一律當 split）
    notice: { type: String, default: '' },            // 提示文字（殼用 reacceptNotice 算好傳進來）
    reaccept: { type: String, default: '' },          // 「重新認這台」鈕的字
    busy: { type: Boolean, default: false },          // 處理中：重新認這台、確認鈕都不能按（電腦 st.known.busy、手機 kp.busy）
    confirming: { type: Boolean, default: false },    // 手機：原位確認正在顯示（reaccept === 這台）；電腦用對話框，不用這個
    confirmText: { type: String, default: '' },       // 手機：原位確認的問句
    cancel: { type: String, default: '' },            // 手機：原位確認的「取消」
    yes: { type: String, default: '' },               // 手機：原位確認的「確定重新認」
  },
  emits: ['ask', 'yes', 'no'],
  setup(props) {
    return { stack: useStack(props) }
  },
  template: `<div class="dv-block" role="alert" v-if="!stack">
      <p class="pair-warn">{{ notice }}</p>
      <asn-actions class="dv-card-act"><asn-button state="danger" class="dv-reaccept" :disabled="busy" @click="$emit('ask')">{{ reaccept }}</asn-button></asn-actions>
    </div>
    <div class="m-dv-block" role="alert" v-else>
      <p class="m-err">{{ notice }}</p>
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
      <section class="m-ops-panel" data-toast-anchor="sheet" role="dialog" aria-modal="true" :aria-label="title">
        <h2 class="m-ops-h">{{ title }}</h2>
        <p class="m-note m-peer-body">{{ texts.methodBody }}</p>
        <button type="button" class="m-btn m-btn-big m-fps-go" :disabled="vp.busy" @click="$emit('fp-start')">{{ texts.scanButton }}</button>
        <button type="button" class="m-btn" :disabled="vp.busy" @click="$emit('pick-instead')">{{ texts.scanFallback }}</button>
        <button type="button" class="m-btn m-ops-cancel" :disabled="vp.busy" @click="$emit('method-close')">{{ texts.cancel }}</button>
      </section>
    </div>
    <div class="m-ops" v-if="vp.method && vp.cur && !vp.sheet && fs.phase !== 'idle'">
      <section :class="['m-ops-panel', 'm-fps', 'm-fps-' + fs.phase]" data-toast-anchor="sheet" role="dialog" aria-modal="true" :aria-label="title">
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
      <section class="m-ops-panel" data-toast-anchor="sheet" role="dialog" aria-modal="true" :aria-label="title">
        <h2 class="m-ops-h">{{ title }}</h2>
        <p class="m-note m-peer-body">{{ body }}</p>
        <p class="m-err" v-if="vp.error" role="alert">{{ vp.error }}</p>
        <button type="button" class="m-btn m-btn-big m-peer-opt" v-for="(o, i) in vp.ch.options" :key="i" :disabled="vp.busy" @click="$emit('choose', i)">{{ o }}</button>
        <button type="button" class="m-btn" :disabled="vp.busy" @click="$emit('choose', -1)">{{ texts.noneOption }}</button>
        <button type="button" class="m-btn m-ops-cancel" :disabled="vp.busy" @click="$emit('sheet-close')">{{ texts.cancel }}</button>
      </section>
    </div>`,
}

export const AsnPeerForgotten = {
  name: 'AsnPeerForgotten',
  components: { AsnButton, AsnActions },
  props: {
    layout: { type: String, default: 'split' },
    note: { type: String, default: '' },
    restore: { type: String, default: '' },
    busy: { type: Boolean, default: false },
  },
  emits: ['restore'],
  setup(props) {
    return { stack: useStack(props) }
  },
  template: `<div class="set-card dv-forgotten" v-if="!stack">
      <small>{{ note }}</small>
      <asn-actions class="dv-card-act"><asn-button class="dv-restore-peer" :disabled="busy" @click="$emit('restore')">{{ restore }}</asn-button></asn-actions>
    </div>
    <div class="m-card" v-else>
      <small class="m-fine">{{ note }}</small>
      <asn-actions class="dv-card-act"><asn-button class="m-dv-restore-peer" :disabled="busy" @click="$emit('restore')">{{ restore }}</asn-button></asn-actions>
    </div>`,
}
