import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnDialog } from '../lib/core/dialog.mjs'
import { TEXT as TERMREQ_TEXT } from '../lib/term/term-ask.mjs'

export const AsnTermReqSheet = {
  name: 'AsnTermReqSheet',
  components: { AsnButton, AsnNote, AsnStatus, AsnDialog },
  props: { flow: { type: Object, required: true } },
  setup: () => ({ T: TERMREQ_TEXT }),
  template: `<asn-dialog v-if="flow.tq.cur" layout="stack" :title="flow.tq.cur.kind === 'answer' ? T.titleAnswer : T.titleSend" :busy="flow.tq.busy" @close="flow.laterTermReq()">
      <h2 class="m-ops-h">{{ flow.tq.cur.kind === 'answer' ? T.titleAnswer : T.titleSend }}</h2>
      <p class="m-ops-lead">{{ flow.tq.cur.kind === 'answer' ? T.leadAnswer : T.leadSend }}</p>
      <dl class="m-ops-rows">
        <dt>{{ T.deviceLabel }}</dt><dd>{{ flow.tq.cur.deviceName }}</dd>
        <dt>{{ T.termLabel }}</dt><dd>{{ flow.tq.cur.term }}</dd>
        <template v-if="flow.tq.cur.folder"><dt>{{ T.folderLabel }}</dt><dd>{{ flow.tq.cur.folder }}</dd></template>
        <dt>{{ flow.tq.cur.kind === 'answer' ? T.askLabel : T.previewLabel }}</dt><dd class="m-term-preview">{{ flow.tq.cur.preview }}</dd>
      </dl>
      <div class="m-term-opts" role="group" :aria-label="T.optionLabel" v-if="flow.tq.cur.kind === 'answer'">
        <asn-button v-for="o in flow.tq.cur.options" :key="o.n" class="m-term-opt" :class="{ on: flow.tq.choice === o.n }" :aria-pressed="flow.tq.choice === o.n" :disabled="flow.tq.busy" @click="flow.tq.choice = o.n">{{ o.label }}</asn-button>
      </div>
      <asn-note v-if="flow.tq.cur.kind === 'send'">{{ flow.tq.cur.enter ? T.enterYes : T.enterNo }}</asn-note>
      <asn-note>{{ T.note }}　{{ flow.tqCountdown }}</asn-note>
      <asn-status kind="fail" v-if="flow.tq.error" :text="flow.tq.error"></asn-status>
      <asn-status kind="ok" v-if="flow.tq.sent" :text="flow.tq.sent"></asn-status>
      <asn-button level="primary" class="m-term-ok" :disabled="flow.tq.busy || (flow.tq.cur.kind === 'answer' && flow.tq.choice === null)" @click="flow.decideTermReq('approve')">{{ T.ok }}</asn-button>
      <asn-button state="danger" class="m-term-deny" :disabled="flow.tq.busy" @click="flow.decideTermReq('deny')">{{ T.deny }}</asn-button>
      <asn-button class="m-term-later" :disabled="flow.tq.busy" @click="flow.laterTermReq()">{{ T.later }}</asn-button>
  </asn-dialog>`,
}
