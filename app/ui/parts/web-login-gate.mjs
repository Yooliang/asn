import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnLoginShell } from './login-shell.mjs'
import { LOCK_NOTICE, LOCK_TITLE } from '../lib/web/web-login.mjs'
import { PROVIDERS, WEB_LOGIN_GOING, WEB_LOGIN_SUB, errorText } from '../lib/account/login.mjs'
import { COPIED_TEXT, COPY_FAILED_TEXT, copyOut } from '../lib/chat/copy-actions.mjs'
import { COPY_URL_LABEL, OPEN_OUTSIDE_LABEL } from '../lib/web/in-app-browser.mjs'

const LOGIN_LEAVE_MS = 10000

export const AsnWebLoginGate = {
  name: 'AsnWebLoginGate',
  components: { AsnLoginShell, AsnButton, AsnNote, AsnStatus },
  props: {
    notice: { type: String, default: '' },
    failure: { type: String, default: '' },
    start: { type: Function, required: true },
    inApp: { type: Object, default: null },
    leave: { type: Function, default: url => globalThis.location.assign(url) },
    copy: { type: Function, default: undefined },
  },
  setup(props) {
    const { onMounted, onUnmounted, ref, computed } = globalThis.Vue
    const going = ref(false), error = ref('')
    let waiting = null
    const free = () => { clearTimeout(waiting); going.value = false }
    const copied = ref(''), providers = computed(() => props.inApp?.providers ?? PROVIDERS)
    const go = async key => {
      if (going.value) return
      going.value = true; error.value = ''
      try { await props.start(key); waiting = setTimeout(free, LOGIN_LEAVE_MS) } catch (e) { error.value = errorText(e); free() }
    }
    const cameBack = e => { if (e.persisted) free() }
    const win = globalThis.window
    onMounted(() => win.addEventListener('pageshow', cameBack))
    onUnmounted(() => { free(); win.removeEventListener('pageshow', cameBack) })
    const copyUrl = () => copyOut(props.inApp.copyUrl, { tell: code => { copied.value = code }, copy: props.copy })
    return { locked: props.notice === LOCK_NOTICE, LOCK_TITLE, WEB_LOGIN_GOING, WEB_LOGIN_SUB, COPIED_TEXT, COPY_FAILED_TEXT, COPY_URL_LABEL, OPEN_OUTSIDE_LABEL, providers, going, error, copied, go, copyUrl }
  },
  template: `<asn-login-shell :heading="locked ? LOCK_TITLE : '歡迎使用 ASN'">
    <p v-if="!locked" class="login-sub">{{ WEB_LOGIN_SUB }}</p>
    <asn-note v-if="notice" role="status">{{ notice }}</asn-note>
    <template v-if="inApp">
      <asn-note class="login-in-app">{{ inApp.note }}</asn-note>
      <asn-button v-if="inApp.openUrl" class="login-btn login-outside" level="primary" @click="leave(inApp.openUrl)">{{ OPEN_OUTSIDE_LABEL }}</asn-button>
      <template v-else>
        <asn-note class="login-in-app-hint">{{ inApp.hint }}</asn-note>
        <p class="login-sub login-url">{{ inApp.copyUrl }}</p>
        <asn-button class="login-copy" @click="copyUrl">{{ copied === 'copy_done' ? COPIED_TEXT : COPY_URL_LABEL }}</asn-button>
        <asn-status kind="fail" v-if="copied === 'copy_failed'" role="alert" :text="COPY_FAILED_TEXT"></asn-status>
      </template>
    </template>
    <asn-button v-for="p in providers" :key="p.key" class="login-btn" level="primary" :disabled="going" @click="go(p.key)">{{ p.label }}</asn-button>
    <asn-note v-if="going" role="status">{{ WEB_LOGIN_GOING }}</asn-note>
    <asn-status kind="fail" v-if="failure || error" role="alert" :text="failure || error"></asn-status>
  </asn-login-shell>`,
}
