import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnLoginShell } from './login-shell.mjs'
import { PROVIDERS, WEB_LOGIN_GOING, WEB_LOGIN_SUB, errorText } from '../lib/account/login.mjs'

const LOGIN_LEAVE_MS = 10000

export const AsnWebLoginGate = {
  name: 'AsnWebLoginGate',
  components: { AsnLoginShell, AsnButton, AsnNote, AsnStatus },
  props: {
    notice: { type: String, default: '' },
    failure: { type: String, default: '' },
    start: { type: Function, required: true },
  },
  setup(props) {
    const { onMounted, onUnmounted, ref } = globalThis.Vue
    const going = ref(false), error = ref('')
    let waiting = null
    const free = () => { clearTimeout(waiting); going.value = false }
    const go = async key => {
      if (going.value) return
      going.value = true; error.value = ''
      try { await props.start(key); waiting = setTimeout(free, LOGIN_LEAVE_MS) } catch (e) { error.value = errorText(e); free() }
    }
    const cameBack = e => { if (e.persisted) free() }
    const win = globalThis.window
    onMounted(() => win.addEventListener('pageshow', cameBack))
    onUnmounted(() => { free(); win.removeEventListener('pageshow', cameBack) })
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
