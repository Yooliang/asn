import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnDialog } from '../lib/core/dialog.mjs'
import { TEXT as SECRET_TEXT } from '../lib/notice/secret-ask.mjs'

export const AsnSecretSheet = {
  name: 'AsnSecretSheet',
  components: { AsnButton, AsnNote, AsnStatus, AsnDialog },
  props: { flow: { type: Object, required: true } },
  setup: () => ({ T: SECRET_TEXT }),
  template: `<asn-dialog v-if="flow.sec.cur" layout="stack" :title="T.title" :busy="flow.sec.busy" @close="flow.laterSecret()">
      <h2 class="m-ops-h">{{ T.title }}</h2>
      <p class="m-ops-lead">{{ flow.sec.cur.link ? T.linkLead : T.lead }}</p>
      <dl class="m-ops-rows">
        <dt>{{ T.deviceLabel }}</dt><dd>{{ flow.sec.cur.nodeName }}</dd>
        <dt v-if="flow.sec.cur.link">{{ T.linkLabel }}</dt><dd v-if="flow.sec.cur.link">{{ flow.sec.cur.linkHost }}</dd>
        <dt>{{ T.programLabel }}</dt><dd>{{ flow.sec.cur.program }}</dd>
        <dt>{{ T.purposeLabel }}</dt><dd>{{ flow.sec.cur.purpose }}</dd>
        <dt>{{ T.fpLabel }}</dt><dd>{{ flow.sec.cur.fingerprint }}</dd>
      </dl>
      <asn-note>{{ T.fpNote }}　{{ flow.secCountdown }}</asn-note>
      <asn-button v-if="flow.sec.cur.link" level="primary" class="m-secret-open" @click="flow.secOpenPage()">{{ T.openLink }}</asn-button>
      <asn-status kind="fail" v-if="flow.sec.openErr" :text="flow.sec.openErr"></asn-status>
      <label class="m-field">{{ flow.sec.cur.link ? T.codeLabel : T.inputLabel }}<input class="set-input m-ops-input" type="password" v-model="flow.sec.secret" autocomplete="off" autocapitalize="off" spellcheck="false" :disabled="flow.sec.busy" @keydown.enter.prevent="flow.answerSecret(false)"></label>
      <asn-status kind="fail" v-if="flow.sec.error" :text="flow.sec.error"></asn-status>
      <asn-status kind="ok" v-if="flow.sec.sent" :text="flow.sec.sent"></asn-status>
      <asn-button level="primary" class="m-secret-ok" :disabled="flow.sec.busy" @click="flow.answerSecret(false)">{{ T.ok }}</asn-button>
      <asn-button state="danger" class="m-secret-deny" :disabled="flow.sec.busy" @click="flow.answerSecret(true)">{{ T.deny }}</asn-button>
      <asn-button class="m-secret-later" :disabled="flow.sec.busy" @click="flow.laterSecret()">{{ T.later }}</asn-button>
  </asn-dialog>`,
}
