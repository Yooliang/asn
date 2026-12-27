import { LOGOUT_CANCEL_LABEL, LOGOUT_DONE_TEXT, LOGOUT_NOTE, LOGOUT_ONLY_LABEL, LOGOUT_PHONE_NOTE, LOGOUT_STOP_AUTOSTART_NOTE, LOGOUT_STOP_DONE_TEXT, LOGOUT_STOP_LABEL, LOGOUT_STOP_NOTE, LOGOUT_WEB_NOTE, PROVIDERS, accountView, errorText } from './login.mjs'
import { authApi, autostartApi } from '../core/tauri.mjs'
import { isWeb } from '../../shells/current-shell.mjs'
import { COPY_LOGIN_URL, LOGIN_URL_HUB, NO_BROWSER_TEXT, createLoginUrl } from './login-url.mjs'
import { clearRosterCache } from './roster-cache.mjs'
import { checkName } from '../onboard/onboard.mjs'
import { accountDisplayName } from '../mobile/mobile.mjs'
import { UI_KIT } from '../core/ui-kit.mjs'
import { otherAccountAutoState } from '../settings/other-account-auto.mjs'
import { AsnOtherAccountAuto } from '../../parts/other-account-auto.mjs'
import { plainMessage } from '../notice/plain-errors.mjs'

export const LoginPanel = {
  components: { ...UI_KIT },
  props: { locked: { type: Boolean, default: isWeb } },
  emits: ['changed'],
  setup(props, { emit }) {
    const { ref, reactive, computed, inject, onMounted, onUnmounted } = globalThis.Vue
    const { st: manual, clear: dropUrl, press: copyUrl, off } = createLoginUrl({ reactive, hub: inject(LOGIN_URL_HUB, null) })
    onUnmounted(off)
    const status = ref(null), info = ref(null), busy = ref(false), msg = ref(''), waiting = ref(false)
    const nameText = ref(''), nameBusy = ref(false), nameMsg = ref('')
    const view = computed(() => accountView(status.value, info.value))
    const refresh = async () => {
      try {
        status.value = await authApi.status()
        info.value = null
        if (status.value?.signed_in) { const got = await authApi.accountInfo(); if (!props.locked) info.value = got; nameText.value = accountDisplayName(got?.owner_name, '') === '我' ? '' : accountDisplayName(got?.owner_name, '') }
      } catch (e) { msg.value = errorText(e) }
    }
    const run = async (fn, ok = '') => {
      if (busy.value) return
      busy.value = true; msg.value = ''; dropUrl()
      try { await fn(); if (ok) msg.value = ok } catch (e) { msg.value = errorText(e) } finally { busy.value = false; waiting.value = false; dropUrl() }
      await refresh()
      emit('changed', msg.value)
    }
    const login = key => run(async () => { waiting.value = true; clearRosterCache(); await authApi.login(key); waiting.value = false; const out = await authApi.bind({ reopen: true }); if (out?.restart_failed) throw new Error(out.restart_failed) })
    const saveName = async () => {
      if (nameBusy.value) return
      const c = checkName(nameText.value)
      if (!c.ok) { nameMsg.value = c.error; return }
      nameBusy.value = true; nameMsg.value = ''
      try { nameText.value = await authApi.setAccountName(c.name); nameMsg.value = '已儲存。' } catch (e) { nameMsg.value = errorText(e) } finally { nameBusy.value = false }
    }
    onMounted(refresh)
    return { nameText, nameBusy, nameMsg, saveName, PROVIDERS, view, busy, msg, waiting, manual, copyUrl, COPY_LOGIN_URL, NO_BROWSER_TEXT, login, cancel: () => authApi.cancel() }
  },
  template: `<section class="set-card login-set" aria-label="登入狀態">
      <header class="vendor-h"><b>登入狀態</b><small>Google／GitHub</small></header>
      <p class="login-state">{{ view.title }}</p>
      <small>{{ view.detail }}</small>
      <div class="av-btns" v-if="!view.signedIn">
        <asn-button v-for="p in PROVIDERS" :key="p.key" :disabled="busy" @click="login(p.key)">{{ p.label }}</asn-button>
        <asn-button v-if="manual.url" @click="copyUrl">{{ COPY_LOGIN_URL }}</asn-button>
        <asn-button v-if="waiting" @click="cancel">取消</asn-button>
      </div>
      <label class="login-name" v-if="view.signedIn">我的名字
        <span class="login-name-row"><input class="set-input" type="text" maxlength="40" v-model="nameText" :disabled="nameBusy" placeholder="例如：小明" aria-label="帳號名稱" @keydown.enter.prevent="saveName"><asn-button :disabled="nameBusy" @click="saveName">儲存</asn-button></span>
        <small>帳號的名字，所有設備共用。</small>
      </label>
      <small v-if="nameMsg" role="status">{{ nameMsg }}</small>
      <small v-if="waiting" role="status">{{ manual.url ? NO_BROWSER_TEXT : '請在瀏覽器完成登入，完成後回到這裡。' }}</small>
      <small v-if="manual.note" role="status">{{ manual.note }}</small>
      <small role="status">{{ msg }}</small>
    </section>`,
}

export const OtherAccountAutoPanel = {
  components: { AsnOtherAccountAuto },
  props: { locked: { type: Boolean, default: false } },
  setup() {
    const { ref, onMounted } = globalThis.Vue
    const shown = ref(false)
    const auto = otherAccountAutoState(ref, authApi, plainMessage)
    onMounted(async () => {
      try {
        if (!(await authApi.status())?.signed_in) return
        shown.value = true
        await auto.load()
      } catch (e) { shown.value = true; auto.msg.value = plainMessage(e) }
    })
    return { shown, on: auto.on, busy: auto.busy, msg: auto.msg, toggle: auto.toggle }
  },
  template: `<asn-other-account-auto v-if="shown" :locked="locked" :value="on" :busy="busy" :msg="msg" @toggle="toggle"></asn-other-account-auto>`,
}

export const LogoutPanel = {
  components: { ...UI_KIT },
  props: { autostart: { type: Boolean, default: true }, web: { type: Boolean, default: false }, beforeLogout: { type: Function, default: null }, account: { type: Boolean, default: false } },
  emits: ['changed'],
  setup(props, { emit }) {
    const { ref, computed, onMounted, watch, nextTick } = globalThis.Vue
    const signedIn = ref(false), busy = ref(false), msg = ref(''), asking = ref(false), autostartOn = ref(false), askEl = ref(null)
    const phone = computed(() => !props.autostart)
    const leaveNote = computed(() => (props.web ? LOGOUT_WEB_NOTE : LOGOUT_PHONE_NOTE))
    const refresh = async () => { try { signedIn.value = !!(await authApi.status())?.signed_in } catch (e) { msg.value = errorText(e) } }
    const ask = () => {
      if (busy.value) return
      asking.value = true; msg.value = ''
    }
    const cancel = () => { asking.value = false }
    watch(asking, on => { if (on) nextTick(() => askEl.value?.scrollIntoView?.({ block: 'nearest' })) })
    const logout = async stop => {
      if (busy.value) return
      busy.value = true; msg.value = ''; asking.value = false
      let restore
      try {
        restore = await props.beforeLogout?.()
        clearRosterCache()
        await authApi.logout(stop === true)
        if (!props.autostart) return location.reload()
        msg.value = stop === true ? LOGOUT_STOP_DONE_TEXT : LOGOUT_DONE_TEXT
      } catch (e) { restore?.(); msg.value = errorText(e) } finally { busy.value = false }
      await refresh()
      emit('changed')
    }
    const loadAutostart = async () => { if (!props.autostart) return; try { autostartOn.value = (await autostartApi.get()) === true } catch { autostartOn.value = false } }
    watch(() => props.account, on => { if (on) msg.value = ''; void refresh() })
    onMounted(() => { void refresh(); void loadAutostart() })
    return { signedIn, busy, msg, asking, autostartOn, askEl, phone, leaveNote, ask, cancel, logout, LOGOUT_NOTE, LOGOUT_ONLY_LABEL, LOGOUT_STOP_LABEL, LOGOUT_STOP_NOTE, LOGOUT_STOP_AUTOSTART_NOTE, LOGOUT_CANCEL_LABEL }
  },
  template: `<div class="logout-set" v-if="signedIn || msg">
      <div class="av-btns" v-if="signedIn && !asking"><asn-button state="danger" :disabled="busy" @click="ask">登出</asn-button></div>
      <asn-confirm v-if="signedIn && asking && phone" danger :text="leaveNote" yes="登出" :no="LOGOUT_CANCEL_LABEL" :busy="busy" @yes="logout(false)" @no="cancel"></asn-confirm>
      <div class="logout-ask" ref="askEl" v-if="signedIn && asking && !phone" role="alertdialog" aria-label="確認登出">
        <small>{{ LOGOUT_NOTE }}</small>
        <small>{{ LOGOUT_STOP_NOTE }}<template v-if="autostartOn"> {{ LOGOUT_STOP_AUTOSTART_NOTE }}</template></small>
        <asn-actions>
          <asn-button :disabled="busy" @click="cancel">{{ LOGOUT_CANCEL_LABEL }}</asn-button>
          <asn-button state="danger" :disabled="busy" @click="logout(false)">{{ LOGOUT_ONLY_LABEL }}</asn-button>
          <asn-button state="danger" :disabled="busy" @click="logout(true)">{{ LOGOUT_STOP_LABEL }}</asn-button>
        </asn-actions>
      </div>
      <small role="status">{{ msg }}</small>
    </div>`,
}
