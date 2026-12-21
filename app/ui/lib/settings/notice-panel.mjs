import { AsnNoticeSettings } from '../../parts/notice-settings.mjs'
import { isWeb } from '../../shells/current-shell.mjs'
import { NOTICE_API, noticePrefsState } from './notice-prefs.mjs'

export const NoticePrefsPanel = {
  components: { AsnNoticeSettings },
  props: { layout: { type: String, default: 'split' }, locked: { type: Boolean, default: isWeb } },
  setup(props) {
    const { ref, inject, onMounted } = globalThis.Vue
    const api = inject(NOTICE_API)
    const signedIn = ref(null)
    const prefs = noticePrefsState(ref, api)
    const open = async () => {
      if (props.locked) return
      try { signedIn.value = !!(await api.status())?.signed_in } catch (e) { signedIn.value = null; prefs.msg.value = prefs.say(e); return }
      if (signedIn.value) await prefs.load()
    }
    onMounted(open)
    return { signedIn, locked: props.locked, levels: prefs.levels, busy: prefs.busy, failed: prefs.failed, msg: prefs.msg, pick: prefs.pick, open }
  },
  template: `<asn-notice-settings :layout="layout" :signed-in="signedIn" :locked="locked" :levels="levels" :busy="busy" :failed="failed" :msg="msg" @pick="pick" @retry="open"></asn-notice-settings>`,
}
