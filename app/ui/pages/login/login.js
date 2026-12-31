import { blockContextMenu } from '../../lib/core/nomenu.mjs'
import { AsnButton, AsnNote, AsnStatus } from '../../lib/core/ui-kit.mjs'
import { AsnLoginShell } from '../../parts/login-shell.mjs'
import { AsnOtherAccountChoice } from '../../parts/other-account-choice.mjs'
import { LAST_USED_LABEL, bindNext, PROVIDERS, STILL_RUNNING_NOTE, canStart, errorText, isLocked, phaseText } from '../../lib/account/login.mjs'
import { createKeyringLock } from '../../lib/account/keyring-lock.mjs'
import { createLoginUrl } from '../../lib/account/login-url.mjs'
import { loginSubText, otherAccountText, setupLeftText } from '../../lib/account/login-text.mjs'
import { t } from '../../lib/i18n/t.mjs'
import { clearRosterCache } from '../../lib/account/roster-cache.mjs'
import { forgetAccountLocals } from '../../lib/settings/local-prefs.mjs'
import { RESIZE_DIRS, authApi, createWindowHub, ctl, mobileStateApi, resizeFrom, shellApi } from '../../lib/core/tauri.mjs'
import { installUiLog } from '../../lib/core/ui-log.mjs'
import { afterBind } from '../../lib/mobile/mobile.mjs'
import { androidBridge } from '../../shells/android-bridge.mjs'
import { watchInvite } from '../../lib/notice/notice-events.mjs'
import { INVITE_HELD_TEXT, createInviteHold } from '../../lib/rooms/invite-hold.mjs'
import { initShellFrame as initFrame, isPhone } from '../../shells/current-shell.mjs'
installUiLog({ source: 'login' })

const { createApp, ref, computed, reactive } = Vue
await initFrame()
const info = await shellApi.startupInfo()
document.title = `Agent Sync Network Messenger (${info.version})`

const app = createApp({
  setup() {
    const phase = ref('idle'), provider = ref(''), error = ref('')
    const urlHub = createWindowHub()
    const { st: manual, clear: dropUrl, press: copyUrl } = createLoginUrl({ reactive, hub: urlHub })
    const note = computed(() => (manual.url ? t('login.no_browser') : '') || phaseText(phase.value, provider.value, isPhone ? 'phone' : ''))
    const device = isPhone ? 'phone' : 'computer'
    const sub = computed(() => loginSubText(location.search, device))
    const unsetText = setupLeftText(device)
    const stillRunning = !isPhone && info.has_node === true
    const hereNote = info.partners_closed === true ? t('logout.closed_waiting') : STILL_RUNNING_NOTE
    const lastProvider = info.last_login?.provider || ''
    const lastAvatar = info.last_login?.avatar || ''
    const go = out => {
      const next = bindNext(out)
      if (next.action === 'choose') { phase.value = 'other'; return }
      if (next.action === 'restart-needed') { error.value = next.text; phase.value = 'restart'; return }
      if (next.action === 'wait' && isPhone) {
        const bridge = androidBridge(window), plan = afterBind(out, bridge)
        if (plan.action === 'relaunch') bridge.relaunch()
        else { error.value = plan.text; phase.value = 'restart' }
        return
      }
      if (next.action === 'enter' && !info.shot) location.replace('../list/list.html')
    }
    const finish = async () => {
      phase.value = 'setting'
      try {
        go(await authApi.bind())
      } catch (e) {
        const status = await authApi.status().catch(why => { console.info('[ASN] login status unknown', String(why?.message ?? why)); return null })
        error.value = errorText(e); phase.value = status?.signed_in === false ? 'error' : 'unset'
      }
    }
    const again = async () => { if (phase.value === 'unset') { error.value = ''; await finish() } }
    const heading = computed(() => (phase.value === 'other' ? otherAccountText(device).title : t('login.welcome')))
    const back = async () => { clearRosterCache(); await authApi.logout(false); location.reload() }
    const take = async () => { const out = await authApi.takeOver(); forgetAccountLocals(); go(out) }
    const lock = createKeyringLock({
      api: authApi,
      onLocked: () => { error.value = ''; phase.value = 'locked' },
      onOpen: async () => {
        error.value = ''
        if (!await resume()) phase.value = 'idle'
      },
    })
    const resume = async () => {
      if (await lock.check()) return true
      if (!info.needs_login || !(await authApi.status().catch(() => null))?.signed_in) return false
      await finish()
      return true
    }
    const unlock = async () => {
      error.value = ''; phase.value = 'unlocking'
      try { if (!await lock.unlock()) phase.value = 'locked' } catch (e) { error.value = errorText(e); if (phase.value === 'unlocking') phase.value = 'locked' }
    }
    const start = async key => {
      if (!canStart(phase.value)) return
      provider.value = key; error.value = ''; phase.value = 'waiting'
      dropUrl()
      try { clearRosterCache(); await authApi.login(key); dropUrl() } catch (e) { dropUrl(); error.value = errorText(e); phase.value = 'error'; await lock.check(); return }
      await finish()
    }
    const inviteHold = createInviteHold({ reactive, isMain: () => false, open: () => {}, takePending: () => mobileStateApi.invitePending(), log: m => console.info('[ASN]', m) })
    if (isPhone) {
      const inviteHub = createWindowHub()
      watchInvite(inviteHub, inviteHold.receive)
      void mobileStateApi.invitePeek().then(inviteHold.receive).catch(e => console.info('[ASN] 邀請碼只讀查詢失敗', String(e?.message ?? e)))
    }
    const inviteHeld = computed(() => inviteHold.st.held)
    return { INVITE_HELD_TEXT, inviteHeld, isPhone, device, sub, unsetText, hereNote, LAST_USED_LABEL, lastProvider, lastAvatar, PROVIDERS, RESIZE_DIRS, resizeFrom, ctl, phase, error, note, canStart, stillRunning, start, again, resume, isLocked, unlock, t, manual, copyUrl, heading, back, take, cancel: () => authApi.cancel(), quit: () => shellApi.quitApp() }
  },
})
app.component('asn-login-shell', AsnLoginShell)
app.component('asn-other-account-choice', AsnOtherAccountChoice)
app.component('asn-button', AsnButton)
app.component('asn-note', AsnNote)
app.component('asn-status', AsnStatus)
const vm = app.mount('#app')
const resumed = vm.resume()
blockContextMenu(document)

if (info.shot) {
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  for (let i = 0; i < 3; i++) await new Promise(r => requestAnimationFrame(r))
  await resumed   // 已登入的情境：等自動建立節點做完再截
  await sleep(700)
  await shellApi.showMain().catch(() => { /* 只有 --shot 截圖才走到這裡；顯示失敗就照樣截，出口已寫進 log */ })
  await sleep(500)
  await shellApi.captureUiReady('login-ready')
  await shellApi.takeShot('login')
  await shellApi.quitApp()
}
