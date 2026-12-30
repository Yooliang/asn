import { startCloudPoll } from '../account/cloud-invite.mjs'
import { ACCOUNT_SECURITY_API, ACCOUNT_SECURITY_POLL_MS, PHOTO_LOCATION_KEY, accountSecurityState, securityValue } from './account-security.mjs'
import { phonePhotoLocation } from '../photo/phone-photo-location.mjs'
import { AsnSecurityAccount } from '../../parts/security-account.mjs'

export const SecurityAccountPanel = {
  name: 'SecurityAccountPanel',
  components: { AsnSecurityAccount },
  props: { api: { type: Object, default: () => ACCOUNT_SECURITY_API }, editable: { type: Boolean, default: true }, phoneRows: { type: Boolean, default: false }, screen: { type: Object, default: null }, phone: { type: Object, default: () => phonePhotoLocation() } },
  setup(props) {
    const { ref, computed, watch, onMounted, onBeforeUnmount } = globalThis.Vue
    const shown = ref(false)
    const st = accountSecurityState(ref, { api: props.api, editable: props.editable })
    const photo = computed(() => securityValue(st.values.value, PHOTO_LOCATION_KEY))
    const phone = props.phone
    const phoneState = ref(phone ? phone.state() : '')
    const sync = ask => { if (phone && photo.value !== null) phoneState.value = phone.keep(photo.value === true, ask) }
    watch(photo, () => sync(false))
    const offs = phone ? [phone.onEvent(e => { if (e?.t === 'perm') phoneState.value = phone.state() }), phone.onForeground(fg => { if (fg) phoneState.value = phone.state() })] : []
    let stopPoll = null, gone = false
    onBeforeUnmount(() => { gone = true; stopPoll?.(); offs.forEach(off => off()) })
    onMounted(async () => {
      try {
        if (!(await props.api.status())?.signed_in) return
      } catch (e) { console.info('[ASN] sign-in status unreadable, reading account security anyway', String(e?.message ?? e)) }
      shown.value = true
      await st.load()
      if (!gone) stopPoll = startCloudPoll({ load: st.reload, screen: props.screen, ms: ACCOUNT_SECURITY_POLL_MS })
    })
    const setPhoto = async v => { await st.toggle(PHOTO_LOCATION_KEY, v); sync(v === true) }
    const fixPhone = () => { if (phoneState.value === 'denied') phone.openSettings(); else sync(true) }
    return { shown, photo, phoneState, values: st.values, busy: st.busy, msg: st.msg, msgKey: st.msgKey, editable: props.editable, phoneRows: computed(() => props.phoneRows), setPhoto, fixPhone, setKey: (key, v) => st.toggle(key, v) }
  },
  template: `<asn-security-account v-if="shown" :photo="photo" :phone-photo="phoneState" :values="values" :busy="busy" :msg="msg" :msg-key="msgKey" :editable="editable" :phone-rows="phoneRows" @photo="setPhoto" @phone-photo="fixPhone" @set="setKey"></asn-security-account>`,
}
