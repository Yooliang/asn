import { ACCOUNT_SECURITY_API, PHOTO_LOCATION_KEY, accountSecurityState, securityValue } from './account-security.mjs'
import { AsnSecurityAccount } from '../../parts/security-account.mjs'

export const SecurityAccountPanel = {
  name: 'SecurityAccountPanel',
  components: { AsnSecurityAccount },
  props: { api: { type: Object, default: () => ACCOUNT_SECURITY_API }, editable: { type: Boolean, default: true } },
  setup(props) {
    const { ref, computed, onMounted } = globalThis.Vue
    const shown = ref(false)
    const st = accountSecurityState(ref, { api: props.api, editable: props.editable })
    const photo = computed(() => securityValue(st.values.value, PHOTO_LOCATION_KEY))
    onMounted(async () => {
      try {
        if (!(await props.api.status())?.signed_in) return
      } catch (e) { console.info('[ASN] sign-in status unreadable, reading account security anyway', String(e?.message ?? e)) }
      shown.value = true
      await st.load()
    })
    return { shown, photo, busy: st.busy, msg: st.msg, editable: props.editable, setPhoto: v => st.toggle(PHOTO_LOCATION_KEY, v) }
  },
  template: `<asn-security-account v-if="shown" :photo="photo" :busy="busy" :msg="msg" :editable="editable" @photo="setPhoto"></asn-security-account>`,
}
