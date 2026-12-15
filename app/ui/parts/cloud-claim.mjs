import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnDialog } from '../lib/core/dialog.mjs'
import { CLAIM_TEXT, claimMismatch, claimTarget, claimTargetOf, typedOf } from '../lib/account/cloud-claim.mjs'
import { CHANNEL_TEXT, CHANNEL_NAME_MAX } from '../lib/account/cloud-channels.mjs'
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
    const joining = computed(() => st.value.stage === 'joining')
    const locked = computed(() => joining.value || (!st.value.bind && !st.value.vendor))
    const confirming = computed(() => !!st.value.req && (st.value.stage === 'confirm' || joining.value))
    const when = computed(() => { const m = props.flow.ageMin(); return m === null ? '' : CLAIM_TEXT.ago(m) })
    const target = computed(() => claimTargetOf(claimTarget(st.value.bind, st.value.req?.claimed)))
    const claimed = computed(() => claimTargetOf(st.value.req?.claimed))
    const mismatch = computed(() => claimMismatch(st.value.bind, st.value.vendor, st.value.req?.claimed))
    const intro = computed(() => st.value.page === 'intro')
    const product = computed(() => CLOUD_VENDOR_NAME[st.value.bind?.vendor ?? st.value.vendor] ?? '')
    return { st, setRef, onInput, onPaste, onKey, joining, locked, confirming, when, target, claimed, mismatch, intro, product, T: CLAIM_TEXT }
  },
  template: `<div class="cc-body">
    <div class="cc-main">
    <template v-if="intro">
      <p class="cc-lead">{{ T.introLead(product) }}</p>
      <p class="cc-paste">{{ T.paste }}</p>
      <asn-status v-if="st.copyFail" kind="fail" :text="st.copyFail"></asn-status>
      <asn-status v-if="!st.bind && !st.vendor && st.msg" kind="fail" :text="st.msg"></asn-status>
    </template>
    <template v-else-if="confirming">
      <p class="cc-lead">{{ T.confirmLead }}</p>
      <dl class="cc-req">
        <div class="cc-req-row"><dt>{{ T.rowName }}</dt><dd class="cc-req-name">{{ st.req.label || T.noName }}</dd></div>
        <div class="cc-req-row" v-if="claimed"><dt>{{ T.rowClaimed }}</dt><dd>{{ claimed }}</dd></div>
        <div class="cc-req-row" v-if="target"><dt>{{ T.rowTarget }}</dt><dd>{{ target }}</dd></div>
        <div class="cc-req-row" v-if="when"><dt>{{ T.rowTime }}</dt><dd>{{ when }}</dd></div>
      </dl>
      <asn-note>{{ T.nameNote }}</asn-note>
      <asn-note v-if="claimed">{{ T.claimedNote }}</asn-note>
      <asn-note v-if="claimed && !mismatch">{{ st.req.accountState === 'existing' ? T.claimedExisting : T.claimedNew }}</asn-note>
      <asn-note v-if="!claimed && !st.bind">{{ T.claimedNone }}</asn-note>
      <asn-status v-if="mismatch" kind="fail" :text="T.mismatch"></asn-status>
      <asn-status v-if="st.msg && !mismatch" kind="fail" :text="st.msg"></asn-status>
      <asn-status v-if="joining" kind="busy" :text="T.joining"></asn-status>
      <asn-note>{{ T.only }}</asn-note>
    </template>
    <template v-else>
      <p class="cc-lead" v-if="st.bind">{{ T.lead(st.bind.account) }}</p>
      <p class="cc-lead" v-else>{{ T.leadAdd }}</p>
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
    </div>
    <div class="cc-btns">
      <template v-if="intro">
        <asn-button class="cc-cancel" @click="flow.hide()">{{ T.cancel }}</asn-button>
        <asn-button class="cc-copy" @click="flow.copy()">{{ st.copied ? T.copied : T.copy }}</asn-button>
        <asn-button level="primary" class="cc-next" :disabled="!st.bind && !st.vendor" @click="flow.next()">{{ T.next }}</asn-button>
      </template>
      <template v-else>
        <asn-button class="cc-prev" :disabled="joining" @click="flow.prev()">{{ T.prev }}</asn-button>
        <asn-button class="cc-read" :disabled="confirming" @click="flow.paste()">{{ T.read }}</asn-button>
        <asn-button level="primary" class="cc-join" :disabled="st.stage !== 'confirm' || mismatch" @click="flow.join()">{{ T.finish }}</asn-button>
      </template>
    </div>
  </div>`,
}

const AsnCloudChannelsBody = {
  name: 'AsnCloudChannelsBody',
  components: { AsnButton, AsnNote, AsnStatus },
  props: { flow: { type: Object, required: true } },
  setup(props) {
    const { computed } = globalThis.Vue
    const st = computed(() => props.flow.state)
    const onName = e => { props.flow.state.name = e.target.value }
    const onEnter = e => { if (e.isComposing) return; e.preventDefault(); props.flow.join() }
    return { st, onName, onEnter, CHANNEL_NAME_MAX, T: CHANNEL_TEXT }
  },
  template: `<div class="cch-body">
    <template v-if="st.stage === 'loading' || st.stage === 'list'">
      <p class="cc-lead">{{ T.lead(st.label) }}</p>
      <asn-status v-if="st.stage === 'loading'" kind="busy" :text="T.loading"></asn-status>
      <ul class="cch-list" v-else-if="st.rows.length">
        <li v-for="r in st.rows" :key="r.key" :class="['cch-row', 'is-' + r.state]" :data-channel="r.key">
          <span class="cch-name">{{ r.name }}</span>
          <span class="cch-state" v-if="r.note" :title="r.note">{{ r.note }}</span>
          <asn-button fixed class="cch-bring" v-if="r.state === 'open' || r.state === 'waiting'" :aria-label="T.bring + ' ' + r.name" @click="flow.choose(r.key)">{{ r.state === 'waiting' ? T.rebring : T.bring }}</asn-button>
        </li>
      </ul>
      <asn-note v-else-if="!st.msg">{{ T.empty }}</asn-note>
    </template>
    <template v-else-if="st.stage === 'naming' || st.stage === 'inviting'">
      <label class="cch-field">
        <span class="cch-label">{{ T.nameLabel }}</span>
        <input class="cch-input" type="text" :value="st.name" :maxlength="CHANNEL_NAME_MAX" :disabled="st.stage === 'inviting'" @input="onName" @keydown.enter="onEnter">
      </label>
      <asn-note>{{ T.nameHint }}</asn-note>
      <asn-status v-if="st.stage === 'inviting'" kind="busy" :text="T.inviting"></asn-status>
    </template>
    <template v-else-if="st.stage === 'code' && st.invite">
      <p class="cc-lead">{{ T.codeLead(st.invite.name, st.invite.channel) }}</p>
      <pre class="cch-paste">{{ st.invite.text }}</pre>
      <asn-status v-if="st.copied" kind="ok" :text="T.copied"></asn-status>
      <asn-note>{{ T.safety }}</asn-note>
    </template>
    <asn-status v-if="st.msg" kind="fail" :text="st.msg"></asn-status>
    <div class="cc-btns">
      <template v-if="st.stage === 'loading' || st.stage === 'list'">
        <asn-button :disabled="st.stage === 'loading'" @click="flow.load()">{{ T.refresh }}</asn-button>
        <asn-button level="primary" @click="flow.hide()">{{ T.close }}</asn-button>
      </template>
      <template v-else-if="st.stage === 'naming' || st.stage === 'inviting'">
        <asn-button :disabled="st.stage === 'inviting'" @click="flow.back()">{{ T.cancel }}</asn-button>
        <asn-button level="primary" class="cch-join" :disabled="st.stage === 'inviting'" @click="flow.join()">{{ T.confirm }}</asn-button>
      </template>
      <template v-else>
        <asn-button @click="flow.back()">{{ T.back }}</asn-button>
        <asn-button level="primary" class="cch-copy" @click="flow.copy()">{{ T.copy }}</asn-button>
      </template>
    </div>
  </div>`,
}

export const AsnCloudClaim = {
  name: 'AsnCloudClaim',
  components: { AsnDialog, AsnCloudClaimBody, AsnCloudChannelsBody },
  props: { flow: { type: Object, required: true }, layout: { type: String, default: 'split' } },
  setup(props) {
    const { computed } = globalThis.Vue
    return { stack: useStack(props), st: computed(() => props.flow.state), ps: computed(() => props.flow.partners?.state ?? { open: false }), T: CLAIM_TEXT, C: CHANNEL_TEXT }
  },
  template: `<template v-if="st.open">
    <asn-dialog v-if="!stack" class="cc-modal" :title="T.title" initial-focus=".cc-box" @close="flow.hide()"><asn-cloud-claim-body :flow="flow"></asn-cloud-claim-body></asn-dialog>
    <div v-else class="m-ops" @click.self="flow.hide()">
      <section class="m-ops-panel cc-sheet" data-toast-anchor="sheet" role="dialog" aria-modal="true" :aria-label="T.title">
        <div class="cc-grip" aria-hidden="true"></div>
        <h2 class="m-ops-h">{{ T.title }}</h2>
        <asn-cloud-claim-body :flow="flow"></asn-cloud-claim-body>
      </section>
    </div>
  </template>
  <template v-if="ps.open">
    <asn-dialog v-if="!stack" layout="split" :title="C.title" initial-focus=".cch-bring, .cch-input, .cch-copy" @close="flow.partners.hide()"><asn-cloud-channels-body :flow="flow.partners"></asn-cloud-channels-body></asn-dialog>
    <asn-dialog v-else layout="stack" class="cc-sheet" :title="C.title" initial-focus=".cch-bring, .cch-input, .cch-copy" @close="flow.partners.hide()">
      <div class="cc-grip" aria-hidden="true"></div>
      <h2 class="m-ops-h">{{ C.title }}</h2>
      <asn-cloud-channels-body :flow="flow.partners"></asn-cloud-channels-body>
    </asn-dialog>
  </template>`,
}
