import { AsnDialog } from '../lib/core/dialog.mjs'
import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { ruleSegments } from '../lib/notice/perm-ask.mjs'

const KIT = Object.freeze({ AsnDialog, AsnActions, AsnButton, AsnNote, AsnStatus })

export const AsnTermPrompt = {
  name: 'AsnTermPrompt',
  components: KIT,
  props: {
    prompt: { type: Object, required: true },
    st: { type: Object, required: true },
    will: { type: String, default: '' },
  },
  emits: ['pick', 'dismiss', 'confirm'],
  setup: () => ({ ruleSegments }),
  template: `<asn-dialog layout="split" :backdrop-close="false" class="term-prompt" :title="prompt.pv.title" @close="$emit('dismiss')">
    <p class="partner-node">{{ prompt.row.title }}<template v-if="prompt.row.folder">・{{ prompt.row.folder }}</template></p>
    <pre class="term-prompt-text" v-if="prompt.pv.text"><template v-for="(g, i) in ruleSegments(prompt.pv.text)" :key="i"><hr class="term-prompt-rule" aria-hidden="true" v-if="g.rule"><template v-else>{{ g.text }}</template></template></pre>
    <div class="partner-models term-options" role="group" aria-label="選項" v-if="prompt.pv.options.length">
      <button v-for="o in prompt.pv.options" :key="o.n" type="button" class="pmodel term-opt" :class="{ on: st.selected === o.n }" :aria-pressed="st.selected === o.n" @click="$emit('pick', o.n)"><span class="pmodel-lb">{{ o.n }}. {{ o.label }}</span></button>
    </div>
    <asn-note v-else>這個提示看不出選項，請直接在終端視窗裡處理。</asn-note>
    <asn-note v-if="st.selected">{{ will }}</asn-note>
    <asn-status kind="ok" v-if="st.note" :text="st.note"></asn-status>
    <asn-status kind="fail" v-if="st.error" :text="st.error"></asn-status>
    <asn-actions>
      <asn-button @click="$emit('dismiss')">我自己在視窗裡處理</asn-button>
      <asn-button level="primary" :disabled="!st.selected || st.busy" @click="$emit('confirm')">{{ st.busy ? '送出中…' : '送出' }}</asn-button>
    </asn-actions>
  </asn-dialog>`,
}

export const AsnTermSendConfirm = {
  name: 'AsnTermSendConfirm',
  components: KIT,
  props: {
    view: { type: Object, required: true },
    st: { type: Object, required: true },
  },
  emits: ['back', 'phone', 'send'],
  template: `<asn-dialog layout="split" class="term-prompt" :title="view.title" @close="$emit('back')">
    <p class="partner-node">送到：{{ view.target }}</p>
    <pre class="term-prompt-text">{{ view.text }}</pre>
    <asn-note>{{ view.note }}</asn-note>
    <asn-actions>
      <asn-button @click="$emit('back')">取消</asn-button>
      <asn-button :disabled="st.busy || st.phone" @click="$emit('phone')">{{ st.phone ? '已傳到手機，等你確認' : '改用手機確認' }}</asn-button>
      <asn-button level="primary" :disabled="st.busy" @click="$emit('send')">{{ st.busy ? '送出中…' : '確認送出' }}</asn-button>
    </asn-actions>
  </asn-dialog>`,
}
