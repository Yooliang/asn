import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { LOGIN_CODE_TEXT } from '../lib/notice/login-code-ask.mjs'

export const AsnLoginCode = {
  name: 'AsnLoginCode',
  components: { AsnButton, AsnNote, AsnStatus },
  props: {
    ask: { type: Object, required: true },
    acts: { type: Object, required: true },
  },
  setup: () => ({ T: LOGIN_CODE_TEXT }),
  data: () => ({ code: '' }),
  watch: { 'ask.cur.login.url'() { this.code = '' } },
  computed: {
    pasted() { return this.code.trim() },
    form() { return !this.ask.result && !this.ask.waiting },
  },
  methods: {
    send() {
      const code = this.pasted
      if (!code || this.ask.busy || !this.ask.armed) return
      this.code = ''
      this.acts.sendCode(code)
    },
  },
  template: `<div class="asn-logincode">
      <template v-if="form">
        <asn-note>{{ T.lead }}</asn-note>
        <asn-button class="asn-logincode-open" :disabled="ask.busy" @click="acts.openLogin()">{{ T.openLink }}</asn-button>
        <asn-note>{{ T.hostLabel }}：{{ ask.cur.login.host }}</asn-note>
        <label class="asn-logincode-field"><span>{{ T.codeLabel }}</span><input class="set-input asn-logincode-input" type="password" v-model="code" name="asn-login-code" :placeholder="T.placeholder" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" :disabled="ask.busy" @keydown.enter.prevent="send"></label>
        <asn-note>{{ pasted ? T.masked(pasted.length) : T.needCode }}</asn-note>
        <asn-button level="primary" class="asn-logincode-send" :disabled="ask.busy || !ask.armed || !pasted" @click="send">{{ T.send }}</asn-button>
      </template>
      <asn-status kind="fail" v-if="ask.error" role="alert" :text="ask.error"></asn-status>
      <asn-status :kind="ask.result.ok ? 'ok' : 'fail'" v-if="ask.result" :text="ask.result.text"></asn-status>
      <asn-status kind="busy" v-else-if="ask.waiting" :text="T.waiting"></asn-status>
    </div>`,
}
