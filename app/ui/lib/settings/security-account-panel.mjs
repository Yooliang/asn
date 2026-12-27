import { ACCOUNT_SECURITY_API, PHOTO_LOCATION_KEY, accountSecurityState, securityValue } from './account-security.mjs'
import { AsnSecurityAccount } from '../../parts/security-account.mjs'

export const SecurityAccountPanel = {
  name: 'SecurityAccountPanel',
  components: { AsnSecurityAccount },
  props: { api: { type: Object, default: () => ACCOUNT_SECURITY_API }, editable: { type: Boolean, default: true }, phoneRows: { type: Boolean, default: false } },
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
    return { shown, photo, values: st.values, busy: st.busy, msg: st.msg, msgKey: st.msgKey, editable: props.editable, phoneRows: computed(() => props.phoneRows), setPhoto: v => st.toggle(PHOTO_LOCATION_KEY, v), setKey: (key, v) => st.toggle(key, v) }
  },
  template: `<asn-security-account v-if="shown" :photo="photo" :values="values" :busy="busy" :msg="msg" :msg-key="msgKey" :editable="editable" :phone-rows="phoneRows" @photo="setPhoto" @set="setKey"></asn-security-account>`,
}
