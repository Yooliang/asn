import { AsnButton, AsnActions, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { useStack } from './layout.mjs'

export const ACCOUNT_ACTION_LAYOUTS = Object.freeze(['split', 'stack'])

export const AsnAccountAction = {
  name: 'AsnAccountAction',
  components: { AsnButton, AsnActions, AsnNote, AsnStatus },
  props: {
    layout: { type: String, default: 'split' },
    stage: { type: String, default: 'waiting' },
    ok: { type: Boolean, default: false },
    alertOnFail: { type: Boolean, default: false },
    title: { type: String, default: '' },
    body: { type: String, default: '' },
    need: { type: String, default: '' },
    yes: { type: String, default: '' },
    no: { type: String, default: '' },
    lead: { type: String, default: '' },
    text: { type: String, default: '' },
    note: { type: String, default: '' },
    close: { type: String, default: '' },
    open: { type: String, default: '' },
    error: { type: String, default: '' },
    code: { type: String, default: '' },
    left: { type: String, default: '' },
  },
  emits: ['yes', 'no', 'close', 'open'],
  setup(props) {
    const { computed } = globalThis.Vue
    const done = computed(() => props.stage === 'done')
    return { stack: useStack(props), done, fail: computed(() => props.alertOnFail && done.value && !props.ok) }
  },
  template: `<div class="dv-confirm dv-devconfirm" role="alertdialog" v-if="!stack && stage === 'confirm'">
      <b>{{ title }}</b>
      <p>{{ body }}</p>
      <small v-if="need">{{ need }}</small>
      <asn-actions class="dv-ibtns">
        <asn-button @click="$emit('no')">{{ no }}</asn-button>
        <asn-button level="primary" @click="$emit('yes')">{{ yes }}</asn-button>
      </asn-actions>
    </div>
    <div class="dv-prog dv-devconfirm" :role="fail ? 'alert' : 'status'" aria-live="polite" v-else-if="!stack">
      <p v-if="lead">{{ lead }}</p>
      <p>{{ text }}</p>
      <asn-note v-if="note">{{ note }}</asn-note>
      <span class="dv-ibtns" v-if="done"><asn-button @click="$emit('close')">{{ close }}</asn-button></span>
    </div>
    <div class="m-dv-setup" v-else>
      <div class="m-dv-confirm" role="alertdialog" :aria-label="title" v-if="stage === 'confirm'">
        <b>{{ title }}</b>
        <p>{{ body }}</p>
        <p class="m-fine" v-if="need">{{ need }}</p>
        <div class="m-dv-sbtns"><asn-button @click="$emit('no')">{{ no }}</asn-button><asn-button level="primary" @click="$emit('yes')">{{ yes }}</asn-button></div>
      </div>
      <div class="m-dv-login" role="region" :aria-label="title" v-else-if="stage === 'show'">
        <b>{{ title }}</b>
        <asn-button level="primary" class="m-btn-big" @click="$emit('open')">{{ open }}</asn-button>
        <asn-status kind="fail" v-if="error" :text="error"></asn-status>
        <p class="m-fine">{{ body }}</p>
        <p class="m-dv-code" translate="no">{{ code }}</p>
        <p class="m-fine" aria-live="polite">{{ left }}</p>
      </div>
      <div class="m-dv-prog" :class="{ fail }" :role="fail ? 'alert' : 'status'" :aria-live="fail ? 'assertive' : 'polite'" v-else>
        <p class="m-fine" v-if="lead">{{ lead }}</p>
        <b :class="{ ok: done && ok, bad: done && !ok }">{{ text }}</b>
        <p class="m-fine" v-if="note">{{ note }}</p>
        <div class="m-dv-sbtns" v-if="done"><asn-button @click="$emit('close')">{{ close }}</asn-button></div>
      </div>
    </div>`,
}
