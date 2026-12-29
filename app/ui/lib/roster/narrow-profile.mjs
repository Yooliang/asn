import { AsnProfilePanel } from '../../parts/profile-panel.mjs'
import { plainMessage } from '../notice/plain-errors.mjs'
import { accountDisplayName } from '../mobile/mobile.mjs'
import { MY_STATUS_OPTIONS } from '../partner/partner-status.mjs'
import { profileAccountText, profileFieldsState } from '../settings/profile-fields.mjs'
import { accountView } from '../account/login.mjs'
import { LoginPanel, LogoutPanel } from '../account/login-panel.mjs'
import { isWeb } from '../../shells/current-shell.mjs'
import { latestCall } from '../core/latest-call.mjs'

export const NarrowProfile = {
  name: 'NarrowProfile',
  components: { AsnProfilePanel, LoginPanel, LogoutPanel },
  props: {
    api: { type: Object, required: true },
    st: { type: Object, required: true },
    meAv: { type: String, default: '' },
    autostart: { type: Boolean, default: true },
    locked: { type: Boolean, default: isWeb },
    nowPlayingRow: { type: Boolean, default: false },
    nowPlaying: { type: Boolean, default: false },
  },
  emits: ['pick-avatar', 'remove-avatar', 'open-avatar-style', 'status', 'psm', 'now-playing'],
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
    const { nameDraft, nameErr, nameBusy, nameUnsaved, commitName } = profileFieldsState(ref, props.api, plainMessage, { accountName: () => myName.value, setAccountName: v => { ownerName.value = v; void readInfo.renew() } })
    watch(myName, (v, was) => { if (was === undefined || (!nameBusy.value && nameDraft.value === was)) nameDraft.value = v }, { immediate: true, flush: 'sync' })
    const accountText = computed(() => loadErr.value || (loaded.value ? profileAccountText(acct.value) : '讀取中…'))
    const readInfo = latestCall({
      fetch: () => props.api.accountInfo(),
      apply: i => {
        if (!acct.value.signed_in) return
        info.value = props.locked ? null : i
        infoErr.value = ''
        if (typeof i?.owner_name === 'string') ownerName.value = i.owner_name
      },
      fail: e => { infoErr.value = plainMessage(e); console.info('[ASN] 讀不到帳號資料', String(e?.message ?? e)) },
    })
    const refresh = latestCall({
      fetch: () => props.api.status(),
      apply: s => {
        acct.value = { signed_in: s?.signed_in === true, email: typeof s?.email === 'string' ? s.email : '' }
        loadErr.value = ''
        loaded.value = true
        if (acct.value.signed_in) void readInfo()
        else { ownerName.value = ''; info.value = null; infoErr.value = ''; loginNote.value = '' }
      },
      fail: e => { loadErr.value = plainMessage(e); console.info('[ASN] 讀不到登入狀態', String(e?.message ?? e)) },
    })
    const onLogin = note => { loginNote.value = note || ''; return refresh() }
    onMounted(refresh)
    return { acct, loadErr, loaded, accountNotes, infoErr, onLogin, myName, accountText, nameDraft, nameErr, nameBusy, nameUnsaved, commitName, refresh, STATUS_OPTIONS: MY_STATUS_OPTIONS }
  },
  template: `<asn-profile-panel :av-self="st.avSelf" :me-av="meAv" :status="st.status" :locked="locked" :now-playing-row="nowPlayingRow" :now-playing="nowPlaying" @now-playing="v => $emit('now-playing', v)" :av-busy="st.avBusy" :has-upload="st.hasUpload" :av-msg="st.avMsg" :name="myName" v-model:name-draft="nameDraft" :name-err="nameErr" :name-busy="nameBusy" :name-unsaved="nameUnsaved" :account-text="accountText" :account-notes="accountNotes" :account-error="infoErr":status-value="st.status" :status-options="STATUS_OPTIONS" :psm="st.psm ?? ''" @update:status-value="v => $emit('status', v)" @update:psm="v => $emit('psm', v)" @pick-avatar="e => $emit('pick-avatar', e)" @remove-avatar="$emit('remove-avatar')" @open-avatar-style="$emit('open-avatar-style')" @commit-name="commitName">
    <template #login><login-panel v-if="loaded && !acct.signed_in && !loadErr" :locked="locked" @changed="onLogin"></login-panel></template>
    <template #logout><div class="m-logout"><logout-panel :account="acct.signed_in" :autostart="autostart" :web="locked" :before-logout="st.releasePush" @changed="refresh"></logout-panel></div></template>
  </asn-profile-panel>`,
}
