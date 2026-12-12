import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnDialog } from '../lib/core/dialog.mjs'
import { CLAIM_TEXT, claimTargetOf, typedOf } from '../lib/account/cloud-claim.mjs'
import { CLOUD_VENDOR_NAME } from '../lib/account/account-roster.mjs'
import { useStack } from './layout.mjs'

export const CLOUD_CLAIM_LAYOUTS = Object.freeze(['split', 'stack'])

const AsnCloudClaimBody = {
  name: 'AsnCloudClaimBody',
  components: { AsnButton, AsnNote, AsnStatus },
  props: { flow: { type: Object, required: true } },
  setup(props) {
    const { computed, ref, watch, nextTick, onMounted } = globalThis.Vue
    const st = computed(() => props.flow.state)
    const boxes = ref([])
    const focusBox = i => nextTick(() => { const el = boxes.value[i]; if (el && document.activeElement !== el) el.focus(); el?.select?.() })
    watch(() => st.value.focus, i => focusBox(i))
    watch(() => st.value.page, page => { if (page === 'code') focusBox(st.value.focus) })
    onMounted(() => focusBox(st.value.focus))
    const setRef = i => el => { if (el) boxes.value[i] = el }
    const onInput = (i, e) => { const old = st.value.boxes[i] || '', v = typedOf(old, e.target.value); e.target.value = old; props.flow.input(i, v); nextTick(() => { e.target.value = st.value.boxes[i] || '' }) }
    const onPaste = (i, e) => { e.preventDefault(); props.flow.input(i, e.clipboardData?.getData('text') ?? '') }
    const onKey = (i, e) => {
      if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); props.flow.back(i) }
      else if (e.key === 'ArrowLeft' && i > 0) { e.preventDefault(); focusBox(i - 1) }
      else if (e.key === 'ArrowRight' && i < st.value.boxes.length - 1) { e.preventDefault(); focusBox(i + 1) }
      else if (e.key === 'Enter') { e.preventDefault(); props.flow.pair() }
    }
    const locked = computed(() => st.value.stage === 'joining' || st.value.stage === 'done' || !st.value.bind)
    const confirming = computed(() => !!st.value.req && (st.value.stage === 'confirm' || st.value.stage === 'joining'))
    const when = computed(() => { const m = props.flow.ageMin(); return m === null ? '' : CLAIM_TEXT.ago(m) })
    const target = computed(() => claimTargetOf(st.value.bind))
    const intro = computed(() => st.value.page === 'intro' && st.value.stage !== 'done')
    const product = computed(() => CLOUD_VENDOR_NAME[st.value.bind?.vendor] ?? '')
    return { st, setRef, onInput, onPaste, onKey, locked, confirming, when, target, intro, product, T: CLAIM_TEXT }
  },
  template: `<div class="cc-body">
    <template v-if="intro">
      <p class="cc-lead">{{ T.introLead(product) }}</p>
      <p class="cc-paste">{{ T.paste }}</p>
      <asn-button class="cc-copy" @click="flow.copy()">{{ st.copied ? T.copied : T.copy }}</asn-button>
      <asn-status v-if="st.copyFail" kind="fail" :text="st.copyFail"></asn-status>
      <asn-status v-if="!st.bind && st.msg" kind="fail" :text="st.msg"></asn-status>
    </template>
    <template v-else-if="confirming">
      <p class="cc-lead">{{ T.confirmLead }}</p>
      <dl class="cc-req">
        <div class="cc-req-row"><dt>{{ T.rowName }}</dt><dd class="cc-req-name">{{ st.req.label || T.noName }}</dd></div>
        <div class="cc-req-row"><dt>{{ T.rowTarget }}</dt><dd>{{ target }}</dd></div>
        <div class="cc-req-row" v-if="when"><dt>{{ T.rowTime }}</dt><dd>{{ when }}</dd></div>
      </dl>
      <asn-note>{{ T.nameNote }}</asn-note>
      <asn-status v-if="st.stage === 'joining'" kind="busy" :text="T.joining"></asn-status>
      <asn-note>{{ T.only }}</asn-note>
    </template>
    <template v-else-if="st.stage !== 'done'">
      <p class="cc-lead" v-if="st.bind">{{ T.lead(st.bind.account) }}</p>
      <div class="cc-boxes" role="group" :aria-label="T.boxes">
        <template v-for="(c, i) in st.boxes" :key="i">
          <span class="cc-dash" v-if="i === 4" aria-hidden="true">-</span>
          <input :ref="setRef(i)" class="cc-box" type="text" inputmode="text" maxlength="9" :value="c" :aria-label="T.box(i)" :disabled="locked" :autocomplete="i === 0 ? 'one-time-code' : 'off'" autocapitalize="characters" autocorrect="off" spellcheck="false"
            @input="onInput(i, $event)" @paste="onPaste(i, $event)" @keydown="onKey(i, $event)" @focus="$event.target.select()">
        </template>
      </div>
      <asn-status v-if="st.stage === 'checking' || st.stage === 'joining'" kind="busy" :text="st.stage === 'joining' ? T.joining : T.checking"></asn-status>
      <asn-status v-if="st.msg" kind="fail" :text="st.msg"></asn-status>
      <asn-note>{{ T.safety }}</asn-note>
    </template>
    <asn-status v-else kind="ok" :text="st.done"></asn-status>
    <div class="cc-btns">
      <asn-button v-if="st.stage !== 'done'" :disabled="st.stage === 'joining'" @click="flow.hide()">{{ T.cancel }}</asn-button>
      <asn-button v-if="intro" level="primary" class="cc-next" :disabled="!st.bind" @click="flow.next()">{{ T.next }}</asn-button>
      <asn-button v-else-if="st.stage !== 'done'" class="cc-prev" :disabled="st.stage === 'joining'" @click="flow.prev()">{{ T.prev }}</asn-button>
      <asn-button v-if="confirming && !intro" level="primary" class="cc-join" :disabled="st.stage === 'joining'" @click="flow.join()">{{ T.join }}</asn-button>
      <asn-button v-if="st.stage === 'done'" level="primary" @click="flow.hide()">{{ T.close }}</asn-button>
    </div>
  </div>`,
}

export const AsnCloudClaim = {
  name: 'AsnCloudClaim',
  components: { AsnDialog, AsnCloudClaimBody },
  props: { flow: { type: Object, required: true }, layout: { type: String, default: 'split' } },
  setup(props) {
    const { computed } = globalThis.Vue
    return { stack: useStack(props), st: computed(() => props.flow.state), T: CLAIM_TEXT }
  },
  template: `<template v-if="st.open">
    <asn-dialog v-if="!stack" :title="T.title" initial-focus=".cc-box" @close="flow.hide()"><asn-cloud-claim-body :flow="flow"></asn-cloud-claim-body></asn-dialog>
    <div v-else class="m-ops" @click.self="flow.hide()">
      <section class="m-ops-panel cc-sheet" data-toast-anchor="sheet" role="dialog" aria-modal="true" :aria-label="T.title">
        <div class="cc-grip" aria-hidden="true"></div>
        <h2 class="m-ops-h">{{ T.title }}</h2>
        <asn-cloud-claim-body :flow="flow"></asn-cloud-claim-body>
      </section>
    </div>
  </template>`,
}
