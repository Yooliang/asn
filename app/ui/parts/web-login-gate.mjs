import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnLoginShell } from './login-shell.mjs'
import { PROVIDERS, WEB_LOGIN_GOING, WEB_LOGIN_SUB, errorText } from '../lib/account/login.mjs'
import { OUTSIDE_ACTION, OUTSIDE_COPIED, OUTSIDE_COPY, inAppCopyHint } from '../lib/web/in-app-browser.mjs'
import { COPY_FAILED_TEXT, copyOut } from '../lib/chat/copy-actions.mjs'

export const AsnWebLoginGate = {
  name: 'AsnWebLoginGate',
  components: { AsnLoginShell, AsnButton, AsnNote, AsnStatus },
  props: {
    notice: { type: String, default: '' },
    failure: { type: String, default: '' },
    start: { type: Function, required: true },
    outside: { type: Object, default: null },
  },
  setup(props) {
    const { ref } = globalThis.Vue
    const going = ref(false), error = ref('')
    const go = async key => {
      if (going.value) return
      going.value = true; error.value = ''
      try { await props.start(key) } catch (e) { error.value = errorText(e); going.value = false }
    }
    const providers = props.outside ? PROVIDERS.filter(p => p.key !== 'google') : PROVIDERS
    const copied = ref('')
    const copy = () => copyOut(props.outside.url, { tell: key => { copied.value = key === 'copy_done' ? OUTSIDE_COPIED : COPY_FAILED_TEXT } })
    return { providers, WEB_LOGIN_GOING, WEB_LOGIN_SUB, OUTSIDE_ACTION, OUTSIDE_COPY, inAppCopyHint, going, error, go, copied, copy }
  },
  template: `<asn-login-shell heading="歡迎使用 ASN">
    <p class="login-sub">{{ WEB_LOGIN_SUB }}</p>
    <asn-note v-if="notice" role="status">{{ notice }}</asn-note>
    <template v-if="outside">
      <asn-note class="login-outside" role="status">{{ outside.text }}{{ outside.open ? '' : inAppCopyHint }}</asn-note>
      <asn-button v-if="outside.open" class="login-btn" level="primary" @click="outside.open()">{{ OUTSIDE_ACTION }}</asn-button>
      <template v-else>
        <p class="login-sub login-url">{{ outside.url }}</p>
        <asn-button class="login-btn" level="primary" @click="copy">{{ OUTSIDE_COPY }}</asn-button>
        <asn-note v-if="copied" role="status">{{ copied }}</asn-note>
      </template>
    </template>
    <asn-button v-for="p in providers" :key="p.key" class="login-btn" :level="outside ? 'secondary' : 'primary'" :disabled="going" @click="go(p.key)">{{ p.label }}</asn-button>
    <asn-note v-if="going" role="status">{{ WEB_LOGIN_GOING }}</asn-note>
    <asn-status kind="fail" v-if="failure || error" role="alert" :text="failure || error"></asn-status>
  </asn-login-shell>`,
}
