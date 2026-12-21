import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnLoginShell } from './login-shell.mjs'
import { PROVIDERS, WEB_LOGIN_GOING, WEB_LOGIN_SUB, errorText } from '../lib/account/login.mjs'

export const AsnWebLoginGate = {
  name: 'AsnWebLoginGate',
  components: { AsnLoginShell, AsnButton, AsnNote, AsnStatus },
  props: {
    notice: { type: String, default: '' },
    failure: { type: String, default: '' },
    start: { type: Function, required: true },
  },
  setup(props) {
    const { ref } = globalThis.Vue
    const going = ref(false), error = ref('')
    const go = async key => {
      if (going.value) return
      going.value = true; error.value = ''
      try { await props.start(key) } catch (e) { error.value = errorText(e); going.value = false }
    }
    return { PROVIDERS, WEB_LOGIN_GOING, WEB_LOGIN_SUB, going, error, go }
  },
  template: `<asn-login-shell heading="歡迎使用 ASN">
    <p class="login-sub">{{ WEB_LOGIN_SUB }}</p>
    <asn-note v-if="notice" role="status">{{ notice }}</asn-note>
    <asn-button v-for="p in PROVIDERS" :key="p.key" class="login-btn" level="primary" :disabled="going" @click="go(p.key)">{{ p.label }}</asn-button>
    <asn-note v-if="going" role="status">{{ WEB_LOGIN_GOING }}</asn-note>
    <asn-status kind="fail" v-if="failure || error" role="alert" :text="failure || error"></asn-status>
  </asn-login-shell>`,
}
