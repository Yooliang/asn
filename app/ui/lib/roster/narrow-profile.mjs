import { AsnProfilePanel } from '../../parts/profile-panel.mjs'
import { plainMessage } from '../notice/plain-errors.mjs'
import { accountDisplayName } from '../mobile/mobile.mjs'
import { MY_STATUS_OPTIONS } from '../partner/partner-status.mjs'
import { profileAccountText, profileFieldsState } from '../settings/profile-fields.mjs'
import { accountView } from '../account/login.mjs'
import { LoginPanel, LogoutPanel } from '../account/login-panel.mjs'
import { NARROW_PANEL_LAYOUT } from './narrow-settings.mjs'

export const NarrowProfile = {
  name: 'NarrowProfile',
  components: { AsnProfilePanel, LoginPanel, LogoutPanel },
  props: {
    api: { type: Object, required: true },
    st: { type: Object, required: true },
    meAv: { type: String, default: '' },
    autostart: { type: Boolean, default: true },
  },
  emits: ['pick-avatar', 'remove-avatar', 'open-avatar-style', 'status', 'psm'],
  setup(props) {
    const { ref, computed, watch, onMounted } = globalThis.Vue
    const acct = ref({ signed_in: false, email: '' })
    const ownerName = ref('')
    const loadErr = ref('')
    const loaded = ref(false)
    const info = ref(null)
    const infoErr = ref('')
    const loginNote = ref('')
    const accountNotes = computed(() => (acct.value.signed_in ? [info.value ? accountView(acct.value, info.value).detail : '', loginNote.value].filter(Boolean) : []))
    const myName = computed(() => accountDisplayName(ownerName.value, acct.value.email))
    const { nameDraft, nameErr, commitName, wakeDraft, wakeErr, commitWake, loadWake } = profileFieldsState(ref, props.api, plainMessage, { accountName: () => myName.value, setAccountName: v => { ownerName.value = v } })
    watch(myName, v => { nameDraft.value = v }, { immediate: true })
    const accountText = computed(() => loadErr.value || (loaded.value ? profileAccountText(acct.value) : '讀取中…'))
    const refresh = async () => {
      try {
        const s = await props.api.status()
        acct.value = { signed_in: s?.signed_in === true, email: typeof s?.email === 'string' ? s.email : '' }
        loadErr.value = ''
        loaded.value = true
      } catch (e) {
        loadErr.value = plainMessage(e)
        console.info('[ASN] 讀不到登入狀態', String(e?.message ?? e))
        return
      }
      if (!acct.value.signed_in) { ownerName.value = ''; info.value = null; infoErr.value = ''; loginNote.value = ''; return }
      void props.api.accountInfo().then(i => {
        if (!acct.value.signed_in) return
        info.value = i
        infoErr.value = ''
        if (typeof i?.owner_name === 'string') ownerName.value = i.owner_name
      }).catch(e => { infoErr.value = plainMessage(e); console.info('[ASN] 讀不到帳號資料', String(e?.message ?? e)) })
      void loadWake()
    }
    const onLogin = note => { loginNote.value = note || ''; return refresh() }
    onMounted(refresh)
    return { acct, loadErr, loaded, accountNotes, infoErr, onLogin, myName, accountText, nameDraft, nameErr, commitName, wakeDraft, wakeErr, commitWake, refresh, STATUS_OPTIONS: MY_STATUS_OPTIONS, LAYOUT: NARROW_PANEL_LAYOUT }
  },
  template: `<asn-profile-panel :layout="LAYOUT" :av-self="st.avSelf" :me-av="meAv" :status="st.status" :av-busy="st.avBusy" :has-upload="st.hasUpload" :av-msg="st.avMsg" :name="myName" v-model:name-draft="nameDraft" :name-err="nameErr" v-model:wake-draft="wakeDraft" :wake-err="wakeErr" :signed-in="acct.signed_in" :account-text="accountText" :account-notes="accountNotes" :account-error="infoErr":status-value="st.status" :status-options="STATUS_OPTIONS" :psm="st.psm ?? ''" @update:status-value="v => $emit('status', v)" @update:psm="v => $emit('psm', v)" @pick-avatar="e => $emit('pick-avatar', e)" @remove-avatar="$emit('remove-avatar')" @open-avatar-style="$emit('open-avatar-style')" @commit-name="commitName" @commit-wake="commitWake">
    <template #login><login-panel v-if="loaded && !acct.signed_in && !loadErr" @changed="onLogin"></login-panel></template>
    <template #logout><div class="m-logout" data-toast-anchor="foot"><logout-panel :autostart="autostart" :before-logout="st.releasePush" @changed="refresh"></logout-panel></div></template>
  </asn-profile-panel>`,
}
